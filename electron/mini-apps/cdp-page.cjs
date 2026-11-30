// One browser tab that the app opens and drives in a running local profile.
// Only loopback CDP endpoints are accepted. Runtime.enable is never sent:
// sites read it as automation, and evaluate works without it.
function localEndpoint(value) {
  const url = new URL(value);
  if (!['http:', 'ws:'].includes(url.protocol) || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password) {
    throw Error('A local browser connection is required.');
  }
  return url;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function openTab(endpoint, url, { fetch: fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, callMs = 30_000 } = {}) {
  const base = localEndpoint(endpoint);
  const version = await fetchImpl(new URL('/json/version', base), { signal: AbortSignal.timeout(5000) }).then(r => r.json());
  const socketURL = localEndpoint(version.webSocketDebuggerUrl);
  if (socketURL.protocol !== 'ws:' || socketURL.port !== base.port) throw Error('Invalid browser connection.');
  const socket = new WebSocketImpl(socketURL.href);
  const pending = new Map();
  const listeners = new Set();
  let sequence = 0;
  let closed = false;
  const fail = () => {
    closed = true;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(Error('The browser closed the connection.')); }
    pending.clear();
  };
  socket.addEventListener('close', fail);
  socket.addEventListener('error', fail);
  socket.addEventListener('message', event => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    const waiting = message.id && pending.get(message.id);
    if (waiting) {
      pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error) waiting.reject(Error(message.error.message)); else waiting.resolve(message.result);
    } else if (message.method) for (const listener of listeners) listener(message);
  });
  const send = (method, params = {}, sessionId, waitMs = callMs) => new Promise((resolve, reject) => {
    if (closed || socket.readyState !== 1) return reject(Error('The browser closed the connection.'));
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`The browser did not answer ${method}.`)); }, waitMs);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('The browser did not accept the connection.')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(Error('The browser refused the connection.')); }, { once: true });
  });
  let targetId;
  let sessionId;
  try {
    ({ targetId } = await send('Target.createTarget', { url: 'about:blank' }));
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  } catch (error) { socket.close(); throw error; }
  const call = (method, params, waitMs) => send(method, params, sessionId, waitMs);
  const crashed = new Set();
  listeners.add(message => {
    if (message.method === 'Target.targetDestroyed' && message.params.targetId === targetId) crashed.add('closed');
    if (message.method === 'Target.detachedFromTarget' && message.params.sessionId === sessionId) crashed.add('closed');
  });
  await send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
  await call('Page.enable');
  await call('Page.bringToFront').catch(() => {});
  if (url) await call('Page.navigate', { url });

  async function evaluate(expression, { byValue = true, waitMs } = {}) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: byValue, awaitPromise: true, userGesture: true }, waitMs);
    if (result.exceptionDetails) {
      const text = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw Error(String(text ?? 'The page script failed.').split('\n')[0]);
    }
    return byValue ? result.result.value : result.result;
  }
  // Polls a page expression until it returns something truthy; the page may
  // navigate in between, so a failed evaluation counts as "not yet".
  async function waitFor(expression, { timeoutMs = 30_000, everyMs = 400, label = 'the page' } = {}) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      if (crashed.size) throw Error('The tab was closed.');
      const value = await evaluate(`(() => { const v = (${expression}); return v instanceof Node ? true : v; })()`, { waitMs: 5000 }).catch(() => undefined);
      if (value) return value;
      if (Date.now() > until) throw Error(`Timed out waiting for ${label}.`);
      await sleep(everyMs);
    }
  }
  async function element(expression) {
    const handle = await evaluate(`(() => { const el = (${expression}); return el instanceof Element ? el : null; })()`, { byValue: false });
    if (!handle?.objectId) throw Error('The page element is missing.');
    return handle.objectId;
  }
  async function setFiles(expression, files) {
    const objectId = await element(expression);
    await call('DOM.setFileInputFiles', { files, objectId });
  }
  // A trusted click at the element's centre, after scrolling it into view.
  async function click(expression) {
    const box = await evaluate(`(() => { const el = (${expression}); if (!(el instanceof Element)) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect();
      return r.width && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
    if (!box) throw Error('The page element to click is missing.');
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }
  async function key(name) {
    const keys = { Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
      Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 } };
    const k = keys[name];
    await call('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...k });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', ...k, text: undefined });
  }
  // Replaces the text of an input or rich editor: focus, select all, then
  // insert line by line so editors that keep paragraphs get real Enter keys.
  async function type(expression, text, { multiline = true } = {}) {
    await click(expression);
    await evaluate(`(() => { const el = (${expression}); el.focus(); return true; })()`);
    const mac = await evaluate('navigator.platform.startsWith("Mac")').catch(() => false);
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: mac ? 4 : 2, commands: ['selectAll'] });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: mac ? 4 : 2 });
    await key('Backspace');
    const lines = multiline ? String(text).split('\n') : [String(text).replace(/\s*\n\s*/g, ' ')];
    for (let i = 0; i < lines.length; i++) {
      if (i) await key('Enter');
      if (lines[i]) await call('Input.insertText', { text: lines[i] });
    }
  }
  return {
    targetId,
    call,
    evaluate,
    waitFor,
    setFiles,
    click,
    type,
    key,
    navigate: url => call('Page.navigate', { url }),
    on(method, listener) { listeners.add(message => { if (message.method === method && message.sessionId === sessionId) listener(message.params); }); },
    url: () => evaluate('location.href').catch(() => ''),
    front: () => call('Page.bringToFront').catch(() => {}),
    get closed() { return closed || crashed.size > 0; },
    async close() { await send('Target.closeTarget', { targetId }).catch(() => {}); socket.close(); },
    detach() { socket.close(); },
  };
}

module.exports = { openTab, localEndpoint, sleep };
