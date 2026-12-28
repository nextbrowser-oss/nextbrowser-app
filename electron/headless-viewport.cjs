// Browser-level CDP connection with a single flattened page attachment. All
// socket traffic stays in main. Only pixels and tab metadata go to Desktop.
function check(value) {
  if (!value) throw Error('Invalid Live operation');
}

const virtualKeys = new Map(Object.entries({
  Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Escape: 27, ' ': 32,
  PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39,
  ArrowDown: 40, Delete: 46, Meta: 91,
}));
function inputCommand({ type, payload: p }, size) {
  if (type === 'text') {
    check(typeof p.text === 'string' && p.text.length <= 65536);
    return ['Input.insertText', { text: p.text }];
  }
  if (type === 'key') {
    check(['keydown', 'keyup'].includes(p.event) && typeof p.key === 'string' && p.key.length <= 64 &&
      typeof p.code === 'string' && p.code.length <= 64);
    const down = p.event === 'keydown';
    const modifiers = (p.altKey ? 1 : 0) | (p.ctrlKey ? 2 : 0) | (p.metaKey ? 4 : 0) | (p.shiftKey ? 8 : 0);
    const vk = virtualKeys.get(p.key) ?? (/^Key[A-Z]$|^Digit[0-9]$/.test(p.code) ? p.code.charCodeAt(p.code.length - 1) : 0);
    const text = down && !(modifiers & 7) ? (p.key === 'Enter' ? '\r' : p.key === ' ' ? ' ' : '') : '';
    return ['Input.dispatchKeyEvent', { type: down ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp',
      key: p.key, code: p.code, modifiers, windowsVirtualKeyCode: vk, autoRepeat: !!p.repeat, text }];
  }
  check((type === 'mouse' || type === 'wheel') && Number.isFinite(p.x) && Number.isFinite(p.y) &&
    p.x >= 0 && p.x < size.width && p.y >= 0 && p.y < size.height);
  const point = { x: p.x, y: p.y, modifiers: p.modifiers & 15 };
  if (type === 'wheel') {
    check(Number.isFinite(p.deltaX) && Number.isFinite(p.deltaY));
    return ['Input.dispatchMouseEvent', { ...point, type: 'mouseWheel', deltaX: p.deltaX, deltaY: p.deltaY }];
  }
  check(['mouseMoved', 'mousePressed', 'mouseReleased'].includes(p.event) && ['none', 'left', 'middle', 'right'].includes(p.button));
  return ['Input.dispatchMouseEvent', { ...point, type: p.event, button: p.button, buttons: p.buttons & 7,
    clickCount: [1, 2, 3].includes(p.clickCount) ? p.clickCount : 0 }];
}

function browserPlaceholder(url) {
  return /^(about:blank|chrome:\/\/(newtab|new-tab-page)\/?|clawbrowser:\/\/(newtab|verify)\/?)$/i.test(url);
}

function desktopHome(url) {
  return /^http:\/\/127\.0\.0\.1:\d+\/start\/[a-f0-9]{32}\/?$/.test(url);
}

function validPage(t) {
  return t.type === 'page' && !t.subtype && (/^https?:\/\//i.test(t.url) || browserPlaceholder(t.url));
}

function startupPlaceholder(url) {
  return browserPlaceholder(url) || desktopHome(url);
}

function createViewport({ send, emit, startPage, pageOrder = async () => [], current = () => true, fail = () => {} }) {
  let active, session, size, pendingSize, sequence = 0, waiting, latest, displayed;
  let visible, lastLeader, attaching, closingActive;
  const hidden = new Set();
  let tabs = [], serial = Promise.resolve(), scheduled = false, polling = false;
  function queue(task) {
    const result = serial.then(() => { check(current()); return task(); });
    serial = result.catch(() => {});
    return result;
  }
  const page = (method, params = {}) => { check(session); return send(method, params, session); };
  function publish(frame) {
    if (waiting) { latest = frame; return; }
    waiting = { sequence: ++sequence, targetId: active, size };
    emit({ type: 'frame', sequence, targetId: active, ...size, data: frame });
  }
  const applySize = id => send('Emulation.setDeviceMetricsOverride', { ...size, mobile: false, deviceScaleFactor: 0 }, id);
  const detach = sessionId => send('Target.detachFromTarget', { sessionId }).catch(() => {});
  async function attach(next, keepVisible = false) {
    // Keep the old stream and acknowledged frame until the candidate has a
    // working screencast. Its first visibility/frame can precede the CDP reply.
    const { sessionId } = await send('Target.attachToTarget', { targetId: next, flatten: true });
    check(current() && sessionId);
    const candidate = { sessionId };
    attaching = candidate;
    try {
      await send('Page.enable', {}, sessionId);
      await applySize(sessionId);
      await send('Page.startScreencast', { format: 'jpeg', quality: 88, everyNthFrame: 1 }, sessionId);
      check(current() && !candidate.detached);
    } catch (error) {
      if (current() && !candidate.detached) await detach(sessionId);
      throw error;
    } finally { attaching = undefined; }
    if (candidate.visible === false && keepVisible && session && visible !== false) {
      hidden.add(next);
      return detach(sessionId);
    }
    const previous = session;
    session = sessionId;
    displayed = latest = undefined;
    active = next;
    visible = candidate.visible;
    if (visible === false) hidden.add(next);
    else if (candidate.frame) publish(candidate.frame);
    if (previous) await detach(previous);
  }
  function publishTabs() {
    check(current());
    emit({ type: 'tabs', tabs: tabs.map(t => ({ target_id: t.targetId, title: t.title, url: t.url,
      active: t.targetId === active, can_close: tabs.length > 1 })) });
  }
  async function readTabs(preferred) {
    // During a navigation CDP can briefly return an existing page with url: ''.
    // Don't mistake that for a closed tab or create an extra about:blank.
    for (let attempt = 0; ; attempt++) {
      const { targetInfos } = await send('Target.getTargets', {});
      check(current());
      const pages = targetInfos.filter(validPage);
      const pending = targetInfos.some(t => t.type === 'page' && !t.subtype && t.url === '' &&
        (!pages.length || t.targetId === active || t.targetId === preferred));
      if (!pending || attempt === 4) {
        if (pending && !pages.length) throw Error('Live page is still loading');
        tabs = pages;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 16 * 3 ** attempt));
      check(current());
    }
    if (!tabs.length) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      tabs = [{ targetId, url: 'about:blank', title: '' }];
    }
    return new Set(tabs.map(t => t.targetId));
  }
  async function followAvailable(ids, ranking, retries = 3) {
    // /json/list is a ranking hint only. Every ID must come from the checked socket.
    const order = ids.size > 1 ? (ranking ?? await pageOrder()).filter(id => ids.has(id)) : [];
    check(current());
    // A fresh background tab can rank ahead of the visible one. Remember hidden
    // IDs so late visibility and our own attachment events don't restart the scan.
    if (!session || !ids.has(active) || (order.length && order[0] !== lastLeader)) hidden.clear();
    if (order.length) lastLeader = order[0];
    else if (ids.has(active)) order.push(active);
    for (const id of new Set([...order, ...ids])) {
      if (hidden.has(id)) continue;
      if (id !== active || !session) {
        try { await attach(id, ids.has(active)); }
        catch (error) {
          check(current());
          if (!retries) throw error;
          const fresh = await readTabs();
          if (fresh.has(id)) throw error;
          if (session && fresh.has(active) && visible !== false) return fresh;
          // Rebuild the entire candidate list, including a newly created fallback.
          return followAvailable(fresh, undefined, retries - 1);
        }
      }
      if (id === active && visible !== false) break;
    }
    return ids;
  }
  async function refresh(preferred, ranking) {
    const previous = active;
    let ids = await readTabs(preferred);
    if (ids.has(preferred)) {
      try {
        await send('Target.activateTarget', { targetId: preferred });
        check(current());
        hidden.clear();
        if (active !== preferred || !session) await attach(preferred);
        lastLeader = preferred;
      } catch (error) {
        check(current());
        ids = await readTabs();
        if (ids.has(preferred)) throw error;
      }
    }
    // A vanished selection isn't a request to switch to the next ranked tab.
    if (preferred === undefined || !session || !ids.has(active)) ids = await followAvailable(ids, ranking);
    check(session && ids.has(active));
    // Visibility can switch before the closed tab disappears from discovery.
    // Ranking changes alone must never trigger navigation in a background tab.
    const closed = closingActive && !ids.has(closingActive);
    if (closed || preferred) closingActive = undefined;
    if (active !== preferred && (closed || (previous && !ids.has(previous)))) await restoreHome();
    publishTabs();
  }
  // Coalesce discovery and visibility bursts. Creating a target is not
  // necessarily an activation (e.g. opening a link in the background).
  function scheduleRefresh() {
    if (scheduled || !size || !current()) return;
    scheduled = true;
    queue(() => {
      scheduled = false;
      return refresh();
    }).catch(fail);
  }
  // Some activations change neither discovery order nor screencast visibility events.
  function poll() {
    if (polling || scheduled || tabs.length < 2 || !current()) return;
    polling = true;
    queue(async () => {
      const order = await pageOrder();
      if (!current() || scheduled) return;
      const first = order.find(id => tabs.some(t => t.targetId === id));
      if (!first) return;
      if (first === lastLeader) {
        if (first === active || !hidden.has(first)) return;
        // Only the timer may retry a rejected leader. Keep a still-visible
        // stream attached rather than restarting it on every ambiguous poll.
        if (session && visible !== false) {
          const state = await page('Runtime.evaluate', { expression: 'document.visibilityState',
            throwOnSideEffect: true, silent: true, timeout: 250 }).catch(() => undefined);
          if (!current() || scheduled || state?.result?.value === 'visible') return;
        }
        hidden.delete(first);
      }
      await refresh(undefined, order);
    }).catch(fail).finally(() => { polling = false; });
  }
  function event({ method, params, sessionId }) {
    if (!current()) return;
    if (method === 'Target.targetCreated' && validPage(params.targetInfo) && !tabs.some(t => t.targetId === params.targetInfo.targetId)) {
      scheduleRefresh();
    } else if (method === 'Page.screencastVisibilityChanged' && attaching && sessionId === attaching.sessionId) {
      attaching.visible = params.visible;
    } else if (method === 'Page.screencastVisibilityChanged' && session && sessionId === session) {
      if (params.visible === false) {
        if (visible) hidden.clear();
        hidden.add(active);
        scheduleRefresh();
      } else hidden.delete(active);
      visible = params.visible;
    } else if (method === 'Target.targetDestroyed' || (method === 'Target.targetInfoChanged' && params.targetInfo.type === 'page')) {
      scheduleRefresh();
    } else if (method === 'Target.detachedFromTarget' && attaching && params.sessionId === attaching.sessionId) {
      attaching.detached = true;
    } else if (method === 'Target.detachedFromTarget' && params.sessionId === session) {
      session = displayed = latest = undefined;
      scheduleRefresh();
    } else if (method === 'Page.screencastFrame' && sessionId && (sessionId === session || sessionId === attaching?.sessionId)) {
      void send('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId).catch(() => {});
      const meta = params.metadata;
      if (meta.deviceWidth !== size.width || meta.deviceHeight !== size.height || !params.data) return;
      if (sessionId === session) publish(params.data);
      else attaching.frame = params.data;
    }
  }
  async function restoreHome(initial = false) {
    const tab = tabs.find(t => t.targetId === active);
    if (!startPage || !tab || tab.openerId || tab.openerFrameId || !session || visible === false) return;
    if (tab.url === 'about:blank') {
      if (tab.title && tab.title !== 'about:blank') return;
    } else if (!initial || !startupPlaceholder(tab.url)) return;

    const attached = session, original = tab.url;
    const pristine = async () => {
      const { entries, currentIndex = 0 } = await page('Page.getNavigationHistory');
      check(current());
      // A verified fresh profile already contains new-tab-page → verify. Only
      // ignore that bootstrap history, never a user site or a forward entry.
      return session === attached && visible !== false && currentIndex === entries.length - 1 &&
        entries[currentIndex]?.url === original && entries.every(e => startupPlaceholder(e.url));
    };
    if (!await pristine()) return;
    // Match Live's startup preference for an existing site. Never do this on
    // an explicit selection, and never open a new tab to replace a placeholder.
    if (initial) {
      const site = tabs.find(t => !t.openerId && !t.openerFrameId && !startupPlaceholder(t.url));
      if (site) {
        await refresh(site.targetId);
        if (session !== attached || visible === false) return;
      }
    }
    const home = await startPage();
    check(current());
    // Consent may have taken a while. Do not overwrite intervening navigation.
    if (home === original || session !== attached || visible === false || !await pristine()) return;
    const result = await page('Page.navigate', { url: home });
    check(!result.errorText && !result.isDownload);
  }
  async function action({ action, targetId, url }) {
    if (action === 'new') {
      const home = await startPage();
      check(current());
      const created = await send('Target.createTarget', { url: home });
      return refresh(created.targetId);
    }
    const known = tabs.some(t => t.targetId === targetId);
    if (action === 'select') {
      if (!known) return publishTabs();
      await refresh(targetId);
      if (active === targetId) await restoreHome();
      return;
    }
    check(known);
    if (action === 'close') {
      check(tabs.length > 1);
      const result = await send('Target.closeTarget', { targetId });
      if (targetId === active && result.success !== false) closingActive = targetId;
      return;
    }
    check(targetId === active);
    if (action === 'navigate') {
      const address = new URL(url);
      check(['http:', 'https:'].includes(address.protocol) && !address.username && !address.password);
      await page('Page.navigate', { url: address.href });
    } else if (action === 'reload') await page('Page.reload');
    else {
      check(action === 'back' || action === 'forward');
      const { currentIndex, entries } = await page('Page.getNavigationHistory');
      // Keep Back from exposing a bootstrap screen. Don't clear browser history.
      if (action === 'back' && desktopHome(entries[currentIndex]?.url) &&
          entries.slice(0, currentIndex).every(e => startupPlaceholder(e.url))) return;
      const entry = entries[currentIndex + (action === 'back' ? -1 : 1)];
      if (entry) await page('Page.navigateToHistoryEntry', { entryId: entry.id });
    }
  }
  async function command(args) {
    check(current());
    if (args.operation === 'ack') {
      if (waiting && waiting.sequence === args.sequence) {
        displayed = waiting;
        waiting = undefined;
        const frame = latest;
        latest = undefined;
        if (frame) publish(frame);
      }
      return;
    }
    if (args.operation === 'input') {
      if (!session || visible === false || displayed?.size !== size || displayed?.targetId !== active ||
          args.targetId !== active || args.sequence !== displayed?.sequence) return;
      const [method, params] = inputCommand(args.input, size);
      await page(method, params);
      return;
    }
    if (args.operation === 'resize') {
      const { width, height } = args;
      check([width, height].every(v => Number.isInteger(v) && v > 0 && v <= 8192) && width * height <= 16777216);
      pendingSize = { width, height };
      return queue(async () => {
        if (!pendingSize) return;
        const next = pendingSize;
        pendingSize = undefined;
        if (size?.width === next.width && size.height === next.height) return;
        const first = !size;
        size = next;
        if (!first) {
          check(session);
          displayed = latest = undefined;
          return applySize(session);
        }
        await refresh();
        await send('Target.setDiscoverTargets', { discover: true, filter: [{ type: 'page' }] });
        if (args.skipInitialHome !== true) await restoreHome(true);
      });
    }
    check(args.operation === 'action');
    return queue(() => action(args));
  }
  return { command, event, poll };
}

async function connectViewport({ endpoint, pid, emit, current, startPage }) {
  check(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(endpoint) && current());
  const response = await fetch(new URL('/json/version', endpoint), { redirect: 'error', signal: AbortSignal.timeout(4000) });
  check(response.ok);
  const url = new URL((await response.json()).webSocketDebuggerUrl);
  check(url.protocol === 'ws:' && !url.username && !url.password && url.host === new URL(endpoint).host &&
    /^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(url.pathname) && current());
  const socket = new WebSocket(url.href);
  const pending = new Map();
  let sequence = 0, closed = false, viewport, pollTimer;
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(pollTimer);
    for (const { timer, reject } of pending.values()) {
      clearTimeout(timer);
      reject(Error('Live disconnected'));
    }
    pending.clear();
    socket.close();
  }
  function fail() {
    if (closed) return;
    close();
    if (current()) emit({ type: 'error' });
  }
  function send(method, params, sessionId) {
    return new Promise((resolve, reject) => {
      check(!closed && current() && pending.size < 512);
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('Live command timed out'));
      }, 8000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  socket.onmessage = ({ data }) => {
    if (closed) return;
    if (!current()) return close();
    try {
      const msg = JSON.parse(data);
      if (msg.method) return viewport?.event(msg);
      const request = pending.get(msg.id);
      if (!request) return;
      pending.delete(msg.id);
      clearTimeout(request.timer);
      if (msg.error) request.reject(Error('Live command failed'));
      else request.resolve(msg.result);
    } catch { fail(); }
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Live connection timed out')), 5000);
      socket.onopen = () => { clearTimeout(timer); resolve(); };
      socket.onerror = socket.onclose = () => { clearTimeout(timer); reject(Error('Cannot connect Live')); };
    });
    socket.onerror = socket.onclose = fail;
    // Detect a replacement browser even when the OS reused its listening port.
    const { processInfo } = await send('SystemInfo.getProcessInfo', {});
    check(processInfo.some(p => p.type === 'browser' && p.id === pid));
    async function pageOrder() {
      // Discovery is a hint. A transient failure must not tear down a healthy
      // stream or replace the browser connection.
      try {
        const list = await fetch(new URL('/json/list', endpoint), { redirect: 'error', signal: AbortSignal.timeout(1000) });
        check(list.ok);
        return (await list.json()).filter(t => t?.type === 'page').map(t => t.id);
      } catch { return []; }
    }
    viewport = createViewport({ send, emit, startPage, pageOrder, current: () => !closed && current(), fail });
    pollTimer = setInterval(() => current() ? viewport.poll() : close(), 1500);
    pollTimer.unref?.();
    return { command: viewport.command, close };
  } catch (error) { close(); throw error; }
}

module.exports = { createViewport, inputCommand, connectViewport };
