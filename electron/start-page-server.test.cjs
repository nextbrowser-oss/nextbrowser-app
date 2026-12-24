const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createStartPageServer } = require('./start-page-server.cjs');

async function pinFixture(t, requestDesktop = async () => ({})) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nextbrowser-start-test-'));
  const server = createStartPageServer({ distDir: dir, storageDir: dir, requestDesktop });
  t.after(async () => { await server.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const changes = [];
  const scope = { sender: { isDestroyed: () => false, send: event => changes.push(event) }, workspaceId: 'one', runtime: 'clawbrowser', profile: 'first' };
  const first = await server.open(scope);
  const origin = new URL(first).origin;
  const write = (url, body, headers = {}) => fetch(url, { method: 'PUT', headers: { Origin: origin, 'X-Nextbrowser-Start': '1', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { dir, server, scope, first, origin, write, changes };
}

const docs = { id: 'docs', name: 'Docs', url: 'https://example.org/docs' };
const news = { id: 'news', name: 'News', url: 'https://example.org/news' };

test('stale browser and Desktop saves return current pins for explicit retry without replacing the winner', async t => {
  const { server, scope, changes, first, write } = await pinFixture(t);
  const base = await (await fetch(first + 'state')).json();
  const winner = await server.desktopPins(scope, [docs], base.pinsRevision);
  const stale = await write(first + 'pins', { pins: [news], expectedRevision: base.pinsRevision });
  assert.equal(stale.status, 409);
  const latest = await stale.json();
  assert.deepEqual(latest, { ...winner, conflict: true });
  assert.deepEqual(await server.desktopPins(scope), winner);
  assert.deepEqual(changes, ['start-page:pins-changed']);

  const retry = await write(first + 'pins', { pins: [...latest.pins, news], expectedRevision: latest.pinsRevision });
  assert.equal(retry.status, 200);
  const saved = await retry.json();
  const conflict = await server.desktopPins(scope, [], winner.pinsRevision);
  assert.deepEqual(conflict, { ...saved, conflict: true });
  assert.deepEqual((await server.desktopPins(scope)).pins, [docs, news]);
  assert.equal(changes.length, 2);
  await server.desktopPins(scope, conflict.pins.filter(pin => pin.id !== docs.id), conflict.pinsRevision);
  assert.deepEqual((await (await fetch(first + 'state')).json()).pins, [news]);
});

test('concurrent browser and Desktop writes from one revision have exactly one winner', async t => {
  // Start the second write while the first is authorizing, before either can touch disk.
  let desktopWrite;
  const { server, scope, first, write, changes } = await pinFixture(t, async (_, action) => {
    if (action.type === 'authorize') desktopWrite = server.desktopPins({ ...scope }, [news], base.pinsRevision);
  });
  const base = await server.desktopPins(scope);
  const response = await write(first + 'pins', { pins: [docs], expectedRevision: base.pinsRevision });
  const browser = await response.json();
  const desktop = await desktopWrite;
  assert.equal(response.status, browser.conflict ? 409 : 200);
  assert.equal([browser, desktop].filter(result => result.conflict).length, 1);
  const winner = browser.conflict ? desktop : browser;
  assert.deepEqual(winner.pins, browser.conflict ? [news] : [docs]);
  assert.deepEqual(browser.conflict ? browser : desktop, { ...winner, conflict: true });
  assert.deepEqual(await server.desktopPins(scope), winner);
  assert.deepEqual(changes, ['start-page:pins-changed']);
});

test('start page scopes persisted shortcuts and blocks foreign origins, host spoofing and unsafe URLs', async t => {
  let allowed = true;
  const { dir, server, scope: desktop, first, origin, write } = await pinFixture(t, async scope => {
    if (!allowed) throw new Error('Profile removed.'); return { profile: scope.profile };
  });
  await fs.writeFile(path.join(dir, 'start.html'), '<html><head></head><body>Start</body></html>');
  const second = await server.open({ ...desktop, profile: 'second' });
  assert.match(await (await fetch(first)).text(), /<base href="\/">/);
  const navigation = await new Promise((resolve, reject) => http.get(first, { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject));
  assert.equal(navigation, 200, 'an existing browser tab can navigate to its start page');
  const pin = { id: 'one', name: 'Docs', url: 'https://example.com/docs' };
  const empty = await server.desktopPins(desktop);
  assert.deepEqual(empty.pins, []);
  assert.equal((await write(first + 'pins', { pins: [pin], expectedRevision: empty.pinsRevision })).status, 200);
  assert.deepEqual((await (await fetch(first + 'state')).json()).pins, [pin]);
  const saved = await server.desktopPins(desktop);
  assert.deepEqual(saved.pins, [pin]);
  const extra = { ...pin, id: 'two', name: 'News' };
  const updated = await server.desktopPins(desktop, [extra, pin], saved.pinsRevision);
  assert.deepEqual((await (await fetch(first + 'state')).json()).pins, [extra, pin]);
  for (const change of [{ profile: 'second' }, { workspaceId: 'two' }, { runtime: 'camoufox' }]) {
    assert.deepEqual((await server.desktopPins({ ...desktop, ...change })).pins, []);
  }
  await assert.rejects(server.desktopPins(desktop, [{ ...pin, url: 'file:///private' }], updated.pinsRevision), /HTTP or HTTPS/);
  await assert.rejects(server.desktopPins(desktop, [{ ...pin, name: 'x'.repeat(65536) }], updated.pinsRevision));
  await assert.rejects(server.desktopPins(desktop, [{ ...pin, url: ' '.repeat(65536) + pin.url }], updated.pinsRevision));
  await assert.rejects(server.desktopPins(desktop, Array(25).fill(pin), updated.pinsRevision), /24/);
  assert.deepEqual(await server.desktopPins(desktop), updated);
  await server.desktopPins(desktop, [pin], updated.pinsRevision);
  assert.deepEqual((await (await fetch(second + 'state')).json()).pins, []);
  assert.equal((await fetch(first + 'state', { headers: { Origin: 'https://evil.example' } })).status, 403);
  const spoofedHost = await new Promise((resolve, reject) => http.get(first, { headers: { Host: 'evil.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject));
  assert.equal(spoofedHost, 403);
  const change = { pins: [], expectedRevision: saved.pinsRevision };
  assert.equal((await write(first + 'pins', change, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await write(first + 'pins', change, { 'X-Nextbrowser-Start': '' })).status, 403);
  assert.equal((await write(first + 'pins', { ...change, pins: [{ ...pin, url: 'javascript:alert(1)' }] })).status, 400);
  assert.equal((await write(first + 'pins', { ...change, pins: [{ ...pin, url: 'https://user:secret@example.com' }] })).status, 400);
  assert.equal((await write(first + 'pins', [])).status, 400);
  assert.equal((await write(first + 'pins', { pins: [] })).status, 400);
  assert.equal((await write(first + 'pins', { ...change, padding: 'x'.repeat(65536) })).status, 400);
  await assert.rejects(server.desktopPins(desktop, []), /revision/i);
  assert.equal((await fetch(origin + '/start/' + '0'.repeat(32) + '/state')).status, 404);
  assert.equal((await fetch(origin + '/index.html')).status, 404);
  assert.equal((await fetch(origin + '/assets/%2e%2e%2fstart.html')).status, 404);
  const freshScope = await server.open({ sender: { isDestroyed: () => false }, workspaceId: 'one', runtime: 'clawbrowser', profile: 'first' });
  assert.deepEqual((await (await fetch(freshScope + 'state')).json()).pins, [pin]);
  allowed = false;
  await assert.rejects(server.desktopPins(desktop));
  await assert.rejects(server.desktopPins(desktop, [], saved.pinsRevision), /Profile removed/);
  assert.equal((await write(first + 'pins', change)).status, 400);
  assert.equal((await fetch(first + 'state')).status, 400);
});
