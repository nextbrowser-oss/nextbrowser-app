const test = require('node:test');
const assert = require('node:assert/strict');
const { createViewport, inputCommand, connectViewport } = require('./headless-viewport.cjs');

function fixture(order = ['a', 'b'], visible, vanishAt, startPage, kind) {
  const events = [], calls = [];
  const tabs = ['a', 'b'].map(targetId => ({ targetId, type: 'page', url: 'about:blank' }));
  const viewport = createViewport({
    startPage, pageOrder: async () => order,
    emit: event => events.push(event),
    send: async (method, params, session) => {
      calls.push({ method, params, session });
      if (method === vanishAt && (params.targetId === 'b' || session === 's-b')) {
        tabs.splice(1, 1);
        throw Error('Target closed');
      }
      if (method === 'Target.getTargets') return { targetInfos: tabs };
      if (method === 'Page.getNavigationHistory' && Array.isArray(kind?.entries)) return kind;
      if (method === 'Page.getNavigationHistory') return { entries: kind === 'history'
        ? [{ url: 'https://example.org/' }, { url: 'about:blank' }]
        : [{ url: kind === 'changed' ? 'https://example.org/' : tabs.find(t => `s-${t.targetId}` === session)?.url }] };
      if (method === 'Page.navigate' && kind === 'failure') return { errorText: 'net::ERR_FAILED' };
      if (method === 'Target.attachToTarget') return { sessionId: `s-${params.targetId}` };
      if (method === 'Runtime.evaluate' && params.expression === 'document.visibilityState' && visible) {
        return { result: { value: visible(session) ? 'visible' : 'hidden' } };
      }
      if (method === 'Page.startScreencast' && visible) {
        viewport.event({ method: 'Page.screencastVisibilityChanged', sessionId: session, params: { visible: visible(session) } });
      }
      return {};
    },
  });
  const frame = (sessionId, data, width = 350) => viewport.event({ method: 'Page.screencastFrame', sessionId,
    params: { data, sessionId: 13, metadata: { deviceWidth: width, deviceHeight: 425 } } });
  return { viewport, events, calls, frame, tabs };
}

const resize = { operation: 'resize', width: 350, height: 425 };
test('the first panel size starts a stream; a slow decoder gets only the newest pending frame', async () => {
  const { viewport, events, calls, frame } = fixture();
  await viewport.command(resize);
  const sizes = () => calls.filter(c => c.method === 'Emulation.setDeviceMetricsOverride');
  assert.deepEqual(sizes()[0].params, { width: 350, height: 425, mobile: false, deviceScaleFactor: 0 });
  await viewport.command(resize);
  assert.equal(sizes().length, 1);
  frame('s-a', 'one'); frame('s-a', 'two'); frame('s-a', 'three');
  const frames = () => events.filter(e => e.type === 'frame');
  assert.deepEqual(frames().map(f => f.data), ['one']);
  await viewport.command({ operation: 'ack', sequence: frames()[0].sequence });
  assert.deepEqual(frames().map(f => f.data), ['one', 'three']);
  await viewport.command({ ...resize, width: 719 });
  frame('s-a', 'bad-size'); frame('s-a', 'new-size', 719);
  await viewport.command({ operation: 'ack', sequence: frames()[1].sequence });
  assert.equal(frames().at(-1).data, 'new-size');
  assert.equal(calls.filter(c => c.method === 'Page.screencastFrameAck').length, 5);
});

test('initial attachment and reattachment follow browser activation order, not Target.getTargets', async () => {
  const order = ['unknown', 'b', 'a'];
  const { viewport, events, calls } = fixture(order);
  await viewport.command(resize);
  const selected = () => events.at(-1).tabs.find(t => t.active).target_id;
  assert.equal(selected(), 'b');
  order.reverse();
  viewport.event({ method: 'Target.detachedFromTarget', params: { sessionId: 's-b' } });
  await viewport.command(resize); // Drain the serialized refresh.
  assert.equal(selected(), 'a');
  assert.deepEqual(calls.filter(c => c.method === 'Target.attachToTarget').map(c => c.params.targetId), ['b', 'a']);
  assert.ok(!calls.some(c => c.method === 'Target.activateTarget'));
});

test('a newly created hidden page can rank first; startup visibility overrides it without reattach loops', async () => {
  let foreground = 's-a';
  const { viewport, calls, tabs, events } = fixture(['b', 'a'], id => id === foreground);
  await viewport.command(resize);
  assert.equal(events.at(-1).tabs.find(t => t.active).target_id, 'a');
  const before = calls.length;
  for (const targetInfo of tabs) viewport.event({ method: 'Target.targetInfoChanged', params: { targetInfo } });
  await viewport.command(resize);
  assert.deepEqual(calls.slice(before).map(c => c.method), ['Target.getTargets']);
  // The last-activity order need not change when that background tab is selected.
  foreground = 's-b';
  viewport.event({ method: 'Page.screencastVisibilityChanged', sessionId: 's-a', params: { visible: false } });
  await viewport.command(resize);
  assert.equal(events.at(-1).tabs.find(t => t.active).target_id, 'b');
  assert.ok(!calls.some(c => c.method === 'Target.activateTarget'));
});

test('poll detects a silent switch to the same previously hidden leader without restarting a visible stream', async () => {
  let foreground = 's-a';
  const { viewport, calls, events } = fixture(['b', 'a'], id => id === foreground);
  await viewport.command(resize);
  await viewport.command(resize); // Drain the initial hidden signal.
  const selected = () => events.at(-1).tabs.find(t => t.active).target_id;
  assert.equal(selected(), 'a');
  const before = calls.length;
  viewport.poll();
  await viewport.command(resize);
  assert.ok(!calls.slice(before).some(c => c.method === 'Target.attachToTarget'));
  foreground = 's-b';
  viewport.poll();
  await viewport.command(resize);
  assert.equal(selected(), 'b');
  assert.ok(!calls.some(c => c.method === 'Target.activateTarget'));
});

test('without discovery, late hidden signals cannot ping-pong attachments or send input into a hidden page', async () => {
  const { viewport, calls, events, frame } = fixture([]);
  await viewport.command(resize);
  frame('s-a', 'old');
  const { sequence } = events.at(-1);
  await viewport.command({ operation: 'ack', sequence });
  const hide = sessionId => viewport.event({ method: 'Page.screencastVisibilityChanged', sessionId, params: { visible: false } });
  hide('s-a');
  await viewport.command({ operation: 'input', targetId: 'a', sequence, input: { type: 'text', payload: { text: 'old' } } });
  await viewport.command(resize);
  hide('s-b');
  await viewport.command(resize);
  assert.deepEqual(calls.filter(c => c.method === 'Target.attachToTarget').map(c => c.params.targetId), ['a', 'b']);
  assert.ok(!calls.some(c => c.method === 'Input.insertText'));
});

test('external activation moves the stream without activating anything or following background creation', async () => {
  const order = ['a', 'b'];
  const { viewport, events, calls, tabs, frame } = fixture(order);
  await viewport.command(resize);
  const hidden = sessionId => viewport.event({ method: 'Page.screencastVisibilityChanged', sessionId, params: { visible: false } });
  order.reverse();
  hidden('s-a');
  await viewport.command(resize);
  assert.equal(events.at(-1).tabs.find(t => t.active).target_id, 'b');
  frame('s-a', 'stale'); frame('s-b', 'new');
  assert.deepEqual(events.filter(e => e.type === 'frame').map(e => e.data), ['new']);

  const background = { type: 'page', targetId: 'c', url: 'about:blank' };
  tabs.push(background);
  order.push('c');
  viewport.event({ method: 'Target.targetCreated', params: { targetInfo: background } });
  await viewport.command(resize);
  assert.equal(events.at(-1).tabs.find(t => t.active).target_id, 'b');
  assert.equal(events.at(-1).tabs.length, 3);
  order.reverse();
  hidden('s-a'); // A late event from the previous session cannot move the stream.
  await viewport.command(resize);
  assert.equal(events.at(-1).tabs.find(t => t.active).target_id, 'b');
  viewport.event({ method: 'Target.targetInfoChanged', params: { targetInfo: background } });
  await viewport.command(resize);
  assert.equal(events.at(-1).tabs.find(t => t.active).target_id, 'c');
  assert.ok(!calls.some(c => c.method === 'Target.activateTarget'));
});

test('silent switches use bounded loopback discovery and only the PID-verified socket until close', async t => {
  const endpoint = 'http://127.0.0.1:9345';
  const ws = 'ws://127.0.0.1:9345/devtools/browser/test';
  const requests = [], sockets = [], events = [];
  let first = 'b';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(String(url));
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    if (String(url) === `${endpoint}/json/version`) return Response.json({ webSocketDebuggerUrl: ws });
    assert.equal(String(url), `${endpoint}/json/list`);
    if (!first) throw Error('transient discovery timeout');
    return Response.json([{ type: 'page', id: 'other', webSocketDebuggerUrl: 'ws://other.invalid' },
      { type: 'page', id: first, title: 'not from the socket' }]);
  });
  const originalSocket = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = originalSocket; });
  globalThis.WebSocket = class {
    constructor(url) { sockets.push(url); queueMicrotask(() => this.onopen()); }
    send(message) {
      const { id, method, params } = JSON.parse(message);
      let result = {};
      if (method === 'SystemInfo.getProcessInfo') result = { processInfo: [{ type: 'browser', id: 42 }] };
      if (method === 'Target.getTargets') result = { targetInfos: ['a', 'b'].map(targetId =>
        ({ targetId, type: 'page', title: targetId, url: 'about:blank' })) };
      if (method === 'Target.attachToTarget') result = { sessionId: `s-${params.targetId}` };
      this.onmessage({ data: JSON.stringify({ id, result }) });
    }
    close() {}
  };
  t.mock.timers.enable({ apis: ['setInterval'] });
  const options = { endpoint, pid: 42, current: () => true, emit: e => events.push(e) };
  await assert.rejects(connectViewport({ ...options, endpoint: 'http://other.invalid:9345' }));
  assert.deepEqual(requests, []);
  const stream = await connectViewport(options);
  t.after(stream.close);
  await stream.command(resize);
  const title = () => events.at(-1).tabs.find(tab => tab.active).title;
  assert.equal(title(), 'b');
  first = null;
  t.mock.timers.tick(5000);
  await stream.command(resize);
  assert.equal(title(), 'b');
  assert.equal(requests.length, 3); // Version, initial list, one coalesced poll.
  first = 'a';
  t.mock.timers.tick(5000);
  await stream.command(resize);
  assert.equal(title(), 'a');
  assert.deepEqual(sockets, [ws]);
  const count = requests.length;
  stream.close();
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, count);
});

test('the plus button opens the desktop-issued home in a new target, not an empty document', async () => {
  const url = `http://127.0.0.1:4404/start/${'a'.repeat(32)}/`;
  const tabs = [{ type: 'page', targetId: 'original', url: 'https://example.org/' }];
  const viewport = createViewport({ emit() {}, startPage: async () => url,
    send: async (method, params) => {
      if (method === 'Target.getTargets') return { targetInfos: tabs };
      if (method === 'Target.attachToTarget') return { sessionId: 'session-' + params.targetId };
      if (method === 'Target.createTarget') {
        tabs.push({ type: 'page', targetId: 'new', url: params.url });
        return { targetId: 'new' };
      }
      return {};
    },
  });
  await viewport.command(resize);
  await viewport.command({ operation: 'action', action: 'new', url: 'https://ignored.invalid' });
  assert.deepEqual(tabs.map(t => t.url), ['https://example.org/', url]);
});

const homeURL = `http://127.0.0.1:4404/start/${'b'.repeat(32)}/`;
for (const url of ['about:blank', 'clawbrowser://verify/', `http://127.0.0.1:4321/start/${'c'.repeat(32)}/`]) {
  test(`initial resize replaces a pristine placeholder on its own attachment: ${url}`, async () => {
    const { viewport, tabs, calls } = fixture(['b', 'a'], undefined, undefined, async () => homeURL);
    if (url !== 'about:blank') tabs.shift(); // Also cover two blanks left by the old viewer.
    tabs.at(-1).url = url;
    await viewport.command({ ...resize, url: 'http://ignored.invalid/' });
    await viewport.command({ ...resize, width: 640 });
    assert.deepEqual(calls.filter(c => c.method === 'Page.navigate').map(c => [c.session, c.params.url]), [['s-b', homeURL]]);
    assert.ok(!calls.some(c => ['Target.activateTarget', 'Target.createTarget'].includes(c.method)));
  });
}

test('first launch accepts the real Clawbrowser bootstrap history but never replaces a site or a forward entry', async () => {
  const initial = 'chrome://new-tab-page/';
  const verified = 'clawbrowser://verify/';
  const oldHome = `http://127.0.0.1:4071/start/${'e'.repeat(32)}/`;
  for (const [urls, currentIndex, shouldOpen] of [
    [[initial, verified], 1, true],
    [[initial, verified, 'about:blank'], 2, true],
    [['about:blank', oldHome], 1, true],
    [[initial, verified, oldHome], 2, true],
    [['https://example.org/', verified], 1, false],
    [[initial, verified, 'https://example.org/'], 1, false],
    [['chrome://settings/', verified], 1, false],
  ]) {
    const history = { currentIndex, entries: urls.map(url => ({ url })) };
    const { viewport, tabs, calls } = fixture(['a'], undefined, undefined, async () => homeURL, history);
    tabs.splice(1);
    tabs[0].url = urls[currentIndex];
    await viewport.command(resize);
    assert.deepEqual(calls.filter(c => c.method === 'Page.navigate').map(c => c.params.url), shouldOpen ? [homeURL] : [], urls.join(' '));
    assert.ok(!calls.some(c => c.method === 'Target.createTarget' || c.method === 'Page.resetNavigationHistory'));
  }
});

test('Back on home does not reveal a bootstrap blank or verification screen and keeps real history', async () => {
  for (const previous of ['about:blank', 'clawbrowser://verify/', 'https://example.org/']) {
    const history = { currentIndex: 1, entries: [{ id: 1, url: previous }, { id: 2, url: homeURL }] };
    const { viewport, tabs, calls } = fixture(['a'], undefined, undefined, async () => homeURL, history);
    tabs[0].url = homeURL;
    await viewport.command({ ...resize, skipInitialHome: true });
    await viewport.command({ operation: 'action', action: 'back', targetId: 'a' });
    const visits = calls.filter(c => c.method === 'Page.navigateToHistoryEntry').map(c => c.params.entryId);
    assert.deepEqual(visits, previous.startsWith('https:') ? [1] : [], previous);
  }
});

test('startup restores an existing site instead of filling a blank; a shortcut owns its own launch', async () => {
  for (const mode of ['restore', 'pinned', 'site', 'history', 'popup', 'changed']) {
    const { viewport, calls, tabs, events } = fixture(['a', 'b'], undefined, undefined, async () => assert.fail('unexpected home'), mode);
    if (mode === 'restore' || mode === 'pinned') tabs[1].url = 'https://existing.example/';
    if (mode === 'site') tabs[0].url = 'https://active.example/';
    if (mode === 'popup') tabs[0].openerId = 'b';
    await viewport.command({ ...resize, skipInitialHome: mode === 'pinned' });
    assert.equal(events.at(-1).tabs.find(t => t.active).target_id, mode === 'restore' ? 'b' : 'a', mode);
    assert.deepEqual(calls.filter(c => c.method === 'Target.activateTarget').map(c => c.params.targetId), mode === 'restore' ? ['b'] : [], mode);
    assert.ok(!calls.some(c => c.method === 'Page.navigate'), mode);
  }
});

test('a navigation failure rejects startup rather than leaving an empty viewer', async () => {
  const { viewport } = fixture(['a'], undefined, undefined, async () => homeURL, 'failure');
  await assert.rejects(viewport.command(resize));
});

test('a selected empty tab opens home; a popup or previously navigated tab is left alone', async () => {
  const url = `http://127.0.0.1:4404/start/${'b'.repeat(32)}/`;
  for (const kind of ['empty', 'popup', 'website', 'history', 'changed']) {
    const home = async () => url;
    const { viewport, tabs, calls } = fixture(['a', 'b'], undefined, undefined, home, kind);
    tabs[0].url = 'https://original.example/';
    if (kind === 'popup') tabs[1].openerId = 'a';
    if (kind === 'website') tabs[1].url = 'https://example.com/';
    await viewport.command(resize);
    await viewport.command({ operation: 'action', action: 'select', targetId: 'b' });
    const navigated = calls.filter(c => c.method === 'Page.navigate');
    assert.deepEqual(navigated.map(c => [c.session, c.params.url]), kind === 'empty' ? [['s-b', url]] : [], kind);
  }
});

test('losing the active home repairs only the visible, genuinely empty fallback once', async () => {
  for (const kind of ['empty', 'popup', 'history', 'changed', 'document', 'site']) {
    const { viewport, tabs, calls } = fixture(['a', 'b'], undefined, undefined, async () => homeURL, kind);
    tabs[0].url = homeURL;
    if (kind === 'popup') tabs[1].openerId = 'a';
    if (kind === 'document') tabs[1].title = 'Report';
    if (kind === 'site') tabs[1].url = 'https://example.org/';
    await viewport.command({ ...resize, skipInitialHome: true });
    await viewport.command({ operation: 'action', action: 'close', targetId: 'a' });
    tabs.shift();
    viewport.event({ method: 'Target.detachedFromTarget', params: { sessionId: 's-a' } });
    await viewport.command(resize);
    viewport.event({ method: 'Target.targetDestroyed', params: { targetId: 'a' } });
    await viewport.command(resize);
    const navigated = calls.filter(c => c.method === 'Page.navigate');
    assert.deepEqual(navigated.map(c => [c.session, c.params.url]), kind === 'empty' ? [['s-b', homeURL]] : [], kind);
    assert.ok(!calls.some(c => c.method === 'Target.activateTarget'));
  }
});

test('a navigating survivor with a temporarily empty URL must not spawn another tab after close', async () => {
  const a = { type: 'page', targetId: 'a', url: homeURL };
  const b = { type: 'page', targetId: 'b', url: 'about:blank' };
  let pages = [a, b], navigating = false;
  const calls = [], events = [], failures = [];
  const viewport = createViewport({
    startPage: async () => homeURL, emit: e => events.push(e), fail: e => failures.push(e),
    send: async (method, params, session) => {
      calls.push([method, session]);
      if (method === 'Target.getTargets') {
        if (navigating) {
          navigating = false;
          pages = [{ ...b, url: homeURL }];
          return { targetInfos: [{ ...b, url: '' }] };
        }
        return { targetInfos: pages };
      }
      if (method === 'Target.attachToTarget') return { sessionId: `s-${params.targetId}` };
      if (method === 'Target.closeTarget') { pages = [b]; return { success: true }; }
      if (method === 'Page.getNavigationHistory') return { entries: [{ url: 'about:blank' }] };
      if (method === 'Page.navigate') navigating = true;
      if (method === 'Target.createTarget') return { targetId: 'unexpected' };
      return {};
    },
  });
  await viewport.command({ ...resize, skipInitialHome: true });
  await viewport.command({ operation: 'action', action: 'close', targetId: 'a' });
  viewport.event({ method: 'Target.detachedFromTarget', params: { sessionId: 's-a' } });
  await viewport.command(resize);
  viewport.event({ method: 'Target.targetDestroyed', params: { targetId: 'a' } });
  await viewport.command(resize);
  assert.deepEqual(calls.filter(([m]) => m === 'Target.createTarget' || m === 'Page.navigate'), [['Page.navigate', 's-b']]);
  assert.deepEqual(failures, []);
  assert.deepEqual(events.at(-1).tabs.map(t => [t.target_id, t.url, t.active]), [['b', homeURL, true]]);
});

test('a close can expose the fallback before discovery drops the old active ID', async () => {
  const order = ['a', 'b'];
  const { viewport, tabs, calls } = fixture(order, undefined, undefined, async () => homeURL);
  tabs[0].url = 'https://active.example/';
  await viewport.command(resize);
  await viewport.command({ operation: 'action', action: 'close', targetId: 'a' });
  order.reverse();
  viewport.event({ method: 'Page.screencastVisibilityChanged', sessionId: 's-a', params: { visible: false } });
  await viewport.command(resize);
  assert.ok(!calls.some(c => c.method === 'Page.navigate'));
  tabs.shift();
  viewport.event({ method: 'Target.targetDestroyed', params: { targetId: 'a' } });
  await viewport.command(resize);
  assert.deepEqual(calls.filter(c => c.method === 'Page.navigate').map(c => [c.session, c.params.url]), [['s-b', homeURL]]);
});

test('startup still fills the foreground blank if the site chosen for restore vanishes', async () => {
  const { viewport, calls, tabs } = fixture(['a', 'b'], undefined, 'Target.activateTarget', async () => homeURL);
  tabs[1].url = 'https://closing.example/';
  await viewport.command(resize);
  assert.deepEqual(calls.filter(c => c.method === 'Page.navigate').map(c => [c.session, c.params.url]), [['s-a', homeURL]]);
});

test('background creation and ranking changes never fill a blank while the previous target still exists', async () => {
  const order = ['a'];
  const { viewport, calls, tabs, events } = fixture(order, session => session === 's-a', undefined, async () => homeURL);
  const background = tabs.pop();
  tabs[0].url = 'https://existing.example/';
  await viewport.command(resize);
  tabs.push(background);
  order.unshift('b');
  viewport.event({ method: 'Target.targetCreated', params: { targetInfo: background } });
  await viewport.command(resize);
  assert.equal(events.at(-1).tabs.find(t => t.active).target_id, 'a');
  assert.ok(!calls.some(c => c.method === 'Target.detachFromTarget' && c.params.sessionId === 's-a'));
  assert.ok(!calls.some(c => c.method === 'Page.navigate' || c.method === 'Target.activateTarget'));
});

test('a frame arriving before the screencast reply is acknowledged and published on the new attachment', async () => {
  const events = [], acks = [];
  const viewport = createViewport({
    emit: e => events.push(e),
    send: async (method, params, sessionId) => {
      if (method === 'Target.getTargets') return { targetInfos: [{ type: 'page', targetId: 'a', url: 'https://example.org/' }] };
      if (method === 'Target.attachToTarget') return { sessionId: 's-a' };
      if (method === 'Page.startScreencast') viewport.event({ method: 'Page.screencastFrame', sessionId,
        params: { sessionId: 15, data: 'first', metadata: { deviceWidth: 350, deviceHeight: 425 } } });
      if (method === 'Page.screencastFrameAck') acks.push([sessionId, params.sessionId]);
      return {};
    },
  });
  await viewport.command(resize);
  assert.deepEqual(acks, [['s-a', 15]]);
  assert.deepEqual(events.filter(e => e.type === 'frame').map(e => [e.targetId, e.data]), [['a', 'first']]);
});

test('navigation or visibility changes while resolving home prevent replacing the tab', async () => {
  for (const change of ['url', 'hidden']) {
    const { viewport, tabs, calls } = fixture(['a'], undefined, undefined, async () => {
      if (change === 'url') tabs[0].url = 'https://example.org/';
      else viewport.event({ method: 'Page.screencastVisibilityChanged', sessionId: 's-a', params: { visible: false } });
      return homeURL;
    });
    await viewport.command(resize);
    assert.ok(!calls.some(c => c.method === 'Page.navigate'), change);
  }
});

for (const [trigger, step] of [['poll', 'Target.attachToTarget'], ['discovery', 'Target.attachToTarget'],
  ['discovery', 'Page.enable'], ['poll', 'Page.startScreencast']]) {
  test(`a tab closing during automatic ${trigger} at ${step} keeps the previous frame usable`, async () => {
    const order = ['a', 'b'];
    const { viewport, events, calls, frame } = fixture(order, undefined, step);
    await viewport.command(resize);
    frame('s-a', 'static');
    const { sequence } = events.at(-1);
    await viewport.command({ operation: 'ack', sequence });
    order.reverse();
    if (trigger === 'poll') viewport.poll();
    else viewport.event({ method: 'Target.targetInfoChanged', params: { targetInfo: { type: 'page' } } });
    await viewport.command(resize);
    assert.deepEqual(events.at(-1).tabs?.map(t => [t.target_id, t.active]), [['a', true]]);
    assert.ok(!calls.some(c => c.method === 'Target.detachFromTarget' && c.params.sessionId === 's-a'));
    assert.equal(calls.filter(c => c.method === 'Target.attachToTarget' && c.params.targetId === 'a').length, 1);
    await viewport.command({ operation: 'input', targetId: 'a', sequence, input: { type: 'text', payload: { text: 'ok' } } });
    assert.equal(calls.at(-1).method, 'Input.insertText');
    assert.equal(calls.at(-1).session, 's-a');
  });
}

function replacingTargets(replacement) {
  const attempts = [], events = [], failures = [], navigations = [];
  let target = 'old';
  const viewport = createViewport({
    emit: event => events.push(event), fail: error => failures.push(error), startPage: async () => homeURL,
    send: async (method, params, session) => {
      if (method === 'Target.getTargets') return { targetInfos: !target ? [] : [
        { type: 'page', targetId: target, url: target === 'old' ? 'https://original.example/' : 'about:blank' },
      ] };
      if (method === 'Target.createTarget') return { targetId: target = 'created' };
      if (method === 'Target.attachToTarget') {
        attempts.push(params.targetId);
        if (attempts.length > 12) throw Error('unbounded recovery');
        if (target.startsWith('gone')) {
          target = target === 'gone-1' ? 'gone-2' : replacement === 'churn' ? `gone-${attempts.length + 1}` : replacement;
          throw Error('Target closed');
        }
        return { sessionId: `s-${target}` };
      }
      if (method === 'Page.getNavigationHistory') return { entries: [{ url: 'about:blank' }] };
      if (method === 'Page.navigate') navigations.push([session, params.url]);
      return {};
    },
  });
  const replace = () => { target = 'gone-1'; viewport.event({ method: 'Target.targetDestroyed', params: { targetId: 'old' } }); };
  return { viewport, replace, attempts, events, failures, navigations };
}

for (const trigger of ['startup', 'discovery']) {
  test(`${trigger} follows fresh IDs and a new fallback after the only candidate disappears`, async () => {
    for (const replacement of ['replacement', null]) {
      const { viewport, replace, attempts, events, failures, navigations } = replacingTargets(replacement);
      if (trigger === 'discovery') await viewport.command(resize);
      replace();
      await viewport.command(resize);
      const expected = replacement || 'created';
      assert.deepEqual(attempts.slice(-3), ['gone-1', 'gone-2', expected]);
      assert.deepEqual(navigations, [[`s-${expected}`, homeURL]]);
      assert.deepEqual(failures, []);
      assert.ok(events.every(e => e.tabs.some(t => t.active)));
      assert.equal(events.at(-1).tabs.find(t => t.active).target_id, expected);
    }
  });
  test(`${trigger} fails boundedly on target churn instead of publishing an inactive tab`, async () => {
    const { viewport, replace, attempts, events, failures } = replacingTargets('churn');
    if (trigger === 'discovery') await viewport.command(resize);
    replace();
    if (trigger === 'startup') await assert.rejects(viewport.command(resize));
    else {
      await viewport.command(resize);
      assert.equal(failures.length, 1);
    }
    assert.ok(attempts.length > 1 && attempts.length < 12);
    assert.ok(events.every(e => e.tabs.some(t => t.active)));
  });
}

test('selecting a vanished tab preserves the static page instead of following another ranked tab', async () => {
  const order = ['a', 'b', 'c'];
  const { viewport, events, calls, frame, tabs } = fixture(order);
  tabs.push({ targetId: 'c', type: 'page', url: 'about:blank' });
  await viewport.command(resize);
  frame('s-a', 'static');
  const { sequence } = events.at(-1);
  await viewport.command({ operation: 'ack', sequence });
  tabs.splice(1, 1);
  order.reverse();
  const select = { operation: 'action', action: 'select', targetId: 'b' };
  await viewport.command(select);
  assert.deepEqual(events.at(-1).tabs.map(t => [t.target_id, t.active]), [['a', true], ['c', false]]);
  await viewport.command(select); // Already absent from the cached snapshot too.
  assert.ok(!calls.some(c => c.method === 'Target.activateTarget' || c.method === 'Target.detachFromTarget'));
  await viewport.command({ operation: 'input', targetId: 'a', sequence, input: { type: 'text', payload: { text: 'ok' } } });
  assert.equal(calls.at(-1).method, 'Input.insertText');
  assert.equal(calls.at(-1).session, 's-a');
});

for (const step of ['Target.activateTarget', 'Target.attachToTarget']) {
  test(`a tab closing during ${step} leaves the current viewer attached`, async () => {
    const { viewport, events, calls } = fixture(['a', 'b'], undefined, step);
    await viewport.command(resize);
    await viewport.command({ operation: 'action', action: 'select', targetId: 'b' });
    assert.deepEqual(events.at(-1).tabs.map(t => [t.target_id, t.active]), [['a', true]]);
    assert.ok(!calls.some(c => c.method === 'Target.detachFromTarget'));
  });
}

test('tab switches exclude late frames and input from the old attachment', async () => {
  const { viewport, events, calls, frame } = fixture();
  await viewport.command(resize);
  frame('s-a', 'old');
  const first = events.at(-1);
  await viewport.command({ operation: 'ack', sequence: first.sequence });
  await viewport.command({ operation: 'action', action: 'select', targetId: 'b' });
  assert.deepEqual(calls.filter(c => c.method === 'Target.activateTarget').map(c => c.params.targetId), ['b']);
  frame('s-a', 'stale'); frame('s-b', 'new');
  const next = events.at(-1);
  assert.equal(next.targetId, 'b');
  assert.ok(!events.some(e => e.data === 'stale'));
  const input = { type: 'text', payload: { text: 'тест' } };
  await viewport.command({ operation: 'input', targetId: 'a', sequence: first.sequence, input });
  await viewport.command({ operation: 'ack', sequence: next.sequence });
  await viewport.command({ operation: 'input', targetId: 'b', sequence: next.sequence, input });
  assert.deepEqual(calls.filter(c => c.method === 'Input.insertText').map(c => c.session), ['s-b']);
  for (const url of ['javascript:alert(1)', 'file:///test', 'https://user@example.org']) {
    await assert.rejects(viewport.command({ operation: 'action', action: 'navigate', targetId: 'b', url }));
  }
  await assert.rejects(viewport.command({ operation: 'action', action: 'close', targetId: 'unknown' }));
  await assert.rejects(viewport.command({ ...resize, width: Infinity }));
});

test('input mapping whitelists commands, bounds coordinates and supports keyboard shortcuts', () => {
  assert.throws(() => inputCommand({ type: 'Runtime.evaluate', payload: {} }, resize));
  assert.throws(() => inputCommand({ type: 'mouse', payload: { x: -1, y: 0, event: 'mousePressed' } }, resize));
  const [method, params] = inputCommand({ type: 'key', payload: { event: 'keydown', key: 'a', code: 'KeyA', ctrlKey: true } }, resize);
  assert.equal(method, 'Input.dispatchKeyEvent');
  assert.equal(params.modifiers, 2);
  assert.equal(params.windowsVirtualKeyCode, 65);
});
