const test = require('node:test');
const assert = require('node:assert/strict');
const { createHeadlessLive } = require('./headless-live.cjs');

function lab(overrides = {}) {
  const scope = { owner: 'account/a', workspaceId: 'w', profiles: [{ name: 'work', runtime: 'clawbrowser' }] };
  const sender = { send() {}, isDestroyed: () => false };
  const session = { name: 'work', endpoint: 'http://127.0.0.1:9222', source: 'state_file' };
  const status = { session, status: 'running', pid: '200' };
  const snapshot = { finalized: true, status: 'pass', checks: [{ pass: true }] };
  const operations = [];
  const open = { operation: 'open', profile: 'work', workspaceId: 'w' };
  const host = createHeadlessLive({
    scopeFor: (who, id) => who === sender && id === 'w' ? scope : undefined,
    execute: async args => {
      assert.deepEqual(args.slice(0, 4), ['--runtime', 'clawbrowser', '--profile', 'work']);
      const op = args[4];
      operations.push(op);
      const data = op === 'status' ? status : { session, verify: snapshot };
      return { code: 0, stdout: JSON.stringify({ ok: true, data }) };
    },
    headless: async pid => pid === 200,
    connect: async ({ endpoint, pid }) => {
      assert.equal(endpoint, session.endpoint);
      assert.equal(pid, 200);
      operations.push('connect');
      return { close: () => operations.push('close'), command: args => operations.push(args.operation) };
    },
    ...overrides,
  });
  return { host, open, sender, scope, session, status, snapshot, operations };
}

test('only the verified Clawbrowser session for the active workspace can open', async () => {
  const { host, sender, open, scope, operations } = lab();
  for (const profile of [undefined, 'wrong', '--cdp', '__default']) {
    await assert.rejects(host.invoke(sender, { ...open, profile }));
  }
  scope.profiles[0].runtime = 'camoufox';
  await assert.rejects(host.invoke(sender, open));
  assert.deepEqual(operations, []);
  scope.profiles[0].runtime = 'clawbrowser';
  const { id } = await host.invoke(sender, open);
  assert.ok(id);
  assert.deepEqual(operations, ['status', 'verify', 'connect']);
  await assert.rejects(host.invoke({}, { id, operation: 'resize' }));
  scope.profiles = [];
  host.revalidate(sender);
  await assert.rejects(host.invoke(sender, { id, operation: 'input' }));
  assert.equal(operations.at(-1), 'close');
});

test('incomplete verification or a nonlocal endpoint cannot establish a stream', async () => {
  for (const verify of [{ finalized: false }, { status: 'fail' }, { checks: [] }, { checks: [{ pass: false }] }]) {
    const { host, sender, open, snapshot, operations } = lab();
    Object.assign(snapshot, verify);
    await assert.rejects(host.invoke(sender, open));
    assert.ok(!operations.includes('connect'));
  }
  for (const endpoint of ['http://localhost:9222', 'http://127.0.0.1:9222/path', 'http://example.org:9222']) {
    const { host, sender, open, session, operations } = lab();
    session.endpoint = endpoint;
    await assert.rejects(host.invoke(sender, open));
    assert.ok(!operations.includes('connect'));
  }
});

test('headed sessions require an explicit restart; stale closes do not detach another viewer', async () => {
  const other = lab({ headless: async () => false });
  assert.deepEqual(await other.host.invoke(other.sender, other.open), { restart: true });
  assert.deepEqual(other.operations, ['status']);
  const { host, sender, open, operations } = lab();
  const first = await host.invoke(sender, open);
  const second = await host.invoke(sender, open);
  await host.invoke(sender, { ...first, operation: 'close' });
  await host.invoke(sender, { ...second, operation: 'resize' });
  assert.equal(operations.at(-1), 'resize');
  host.reset(sender);
});

test('new tabs resolve home only for the attached account and verified process', async () => {
  let home;
  const url = `http://127.0.0.1:4404/start/${'a'.repeat(32)}/`;
  const { host, sender, open, scope, session } = lab({
    connect: async options => { home = options.startPage; return { close() {} }; },
    resolveStartPage: async (who, target) => {
      assert.equal(who, sender);
      assert.deepEqual(target, { runtime: 'clawbrowser', workspaceId: 'w', profile: 'work' });
      return url;
    },
  });
  await host.invoke(sender, open);
  assert.equal(await home(), url);
  session.endpoint = 'http://127.0.0.1:9430';
  await assert.rejects(home());
  scope.owner = 'account/other';
  await assert.rejects(home());
  host.reset(sender);
});

test('initial home uses the verified socket and refuses a replacement during authorization', async t => {
  const url = `http://127.0.0.1:4404/start/${'a'.repeat(32)}/`;
  const endpoint = 'http://127.0.0.1:9222';
  const ws = 'ws://127.0.0.1:9222/devtools/browser/live';
  const sockets = [], navigations = [];
  let browserPid;
  t.mock.method(globalThis, 'fetch', async address => {
    assert.equal(String(address), `${endpoint}/json/version`);
    return Response.json({ webSocketDebuggerUrl: ws });
  });
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    constructor(address) { assert.equal(address, ws); sockets.push(this); queueMicrotask(() => this.onopen()); }
    send(data) {
      const { id, method, params, sessionId } = JSON.parse(data);
      let result = {};
      if (method === 'SystemInfo.getProcessInfo') result = { processInfo: [{ type: 'browser', id: browserPid }] };
      if (method === 'Target.getTargets') result = { targetInfos: [{ targetId: 'a', type: 'page', url: 'about:blank' }] };
      if (method === 'Target.attachToTarget') result = { sessionId: 'checked' };
      if (method === 'Page.getNavigationHistory') result = { entries: [{ url: 'about:blank' }] };
      if (method === 'Page.navigate') navigations.push([sockets.indexOf(this), sessionId, params.url]);
      this.onmessage({ data: JSON.stringify({ id, result }) });
    }
    close() {}
  };
  for (const change of ['none', 'socket', 'pid', 'endpoint', 'profile', 'owner', 'denied']) {
    browserPid = change === 'socket' ? 999 : 200;
    const { host, sender, open, scope, status, session, operations } = lab({
      connect: undefined,
      resolveStartPage: async (who, target, checkedEndpoint, checkedPid) => {
        assert.equal(who, sender);
        assert.deepEqual(target, { runtime: 'clawbrowser', profile: 'work', workspaceId: 'w' });
        assert.equal(checkedEndpoint, endpoint);
        assert.equal(checkedPid, 200);
        if (change === 'pid') status.pid = '999';
        if (change === 'endpoint') session.endpoint = 'http://127.0.0.1:9444';
        if (change === 'profile') session.name = 'different';
        if (change === 'owner') scope.owner = 'account/other';
        if (change === 'denied') throw Error('Sign in first');
        return url;
      },
    });
    const hints = { url: 'https://ignored.invalid/', pid: 999, endpoint: 'http://127.0.0.1:9444' };
    const firstResize = async () => {
      const { id } = await host.invoke(sender, { ...open, ...hints });
      await host.invoke(sender, { operation: 'resize', id, width: 640, height: 360, ...hints, profile: 'different' });
    };
    if (change === 'none') await firstResize();
    else await assert.rejects(firstResize(), change);
    assert.deepEqual(navigations, [[0, 'checked', url]], change);
    assert.ok(operations.every(op => op === 'status' || op === 'verify'));
    host.reset(sender);
  }
});

test('the auxiliary home transport checks the process before intercepting and cannot reuse an unchecked connection', async t => {
  const transports = require('./start-page-transport.cjs').createStartPageTransports();
  const endpoint = 'http://127.0.0.1:9222';
  const home = `http://127.0.0.1:4404/start/${'a'.repeat(32)}/`;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/live' }));
  const original = globalThis.WebSocket;
  t.after(() => { transports.close(); globalThis.WebSocket = original; });
  globalThis.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event('open'))); }
    send(data) {
      const { method, id } = JSON.parse(data);
      calls.push(method);
      const result = method === 'SystemInfo.getProcessInfo' ? { processInfo: [{ type: 'browser', id: 200 }] } : {};
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) }));
    }
    close() { this.dispatchEvent(new Event('close')); }
  };
  await transports.ensure(endpoint, home); // Existing native connection.
  await assert.rejects(transports.ensure(endpoint, home, 999));
  await transports.ensure(endpoint, home, 200);
  await transports.ensure(endpoint, home, 200);
  assert.deepEqual(calls, ['Target.setAutoAttach', 'SystemInfo.getProcessInfo', 'SystemInfo.getProcessInfo', 'Target.setAutoAttach']);
});

test('changing accounts during verification invalidates a pending open', async () => {
  let resolve;
  const gate = new Promise(done => { resolve = done; });
  const { host, sender, open, scope, operations } = lab({ headless: () => gate });
  const pending = host.invoke(sender, open);
  await new Promise(done => setImmediate(done));
  scope.owner = 'account/other';
  resolve(true);
  await assert.rejects(pending);
  assert.deepEqual(operations, ['status']);
});
