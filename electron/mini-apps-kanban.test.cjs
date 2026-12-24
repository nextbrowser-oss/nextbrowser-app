const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: flush } = require('node:timers/promises');
const { JSDOM } = require('jsdom');
const { createHost } = require('./mini-apps/host.cjs');
const { createStore } = require('./mini-apps/store.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-live-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const partitions = new Map();
  const session = { fromPartition(partition) {
    return {
      setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {},
      webRequest: { onBeforeRequest() {} }, protocol: { handle(_, handler) { partitions.set(partition, handler); } },
    };
  } };
  const host = createHost({ root, session, libraryChanged() {} });
  async function open(owner, id = 1) {
    const window = { webContents: { id, send() {} }, isDestroyed: () => false };
    const command = (name, args) => host.command(name, { owner, workspaceId: 'local', ...args }, window);
    await command('mini_apps_context');
    const { partition, src } = await command('mini_apps_open', { id: 'kanban' });
    const fetch = (url, init) => partitions.get(partition)(new Request(new URL(url, src), init));
    return { fetch, command, home: args => command('mini_apps_todo', args) };
  }
  return { open, store: createStore(root) };
}

// Run the served module, substituting only the browser's dialog, WebMCP and
// EventSource APIs. All reads, invalidations and writes go through the host.
async function board(t, fetch) {
  const html = await (await fetch('/index.html')).text();
  const { window } = new JSDOM(html, { url: 'https://mini-app.invalid/', runScripts: 'outside-only' });
  const { document } = window;
  const tools = new Map(), events = [];
  let reader;
  t.after(async () => { await reader?.cancel(); window.close(); });
  window.fetch = fetch;
  window.EventSource = class {
    constructor(url) {
      fetch(url, { headers: { Accept: 'text/event-stream' } }).then(async response => {
        assert.equal(response.headers.get('content-type'), 'text/event-stream');
        reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          const frame = new TextDecoder().decode(value);
          assert.equal(frame, 'data:\n\n');
          events.push(frame);
          this.onmessage({ data: '' });
        }
      });
    }
  };
  document.modelContext = { registerTool(tool) { tools.set(tool.name, tool.execute); } };
  const editor = document.querySelector('#editor');
  editor.showModal = () => { editor.open = true; };
  editor.close = () => { editor.open = false; };
  await window.eval(`(async () => {${document.querySelector('script').textContent}})()`);
  await flush();
  return { document, events, tool: (name, args = {}) => tools.get(name)(args) };
}

test('home add and check update every open board and its existing WebMCP tools', async t => {
  const { open } = fixture(t);
  const { fetch, home } = await open('account/one');
  // A shell may reuse a partition, while another window has its own.
  const views = [await board(t, fetch), await board(t, fetch), await board(t, (await open('account/one', 2)).fetch)];
  const { generation } = await home({ action: 'list' });
  const { cards: [{ id }] } = await home({ action: 'add', generation, revision: 0, title: 'Review' });
  await flush();
  for (const view of views) {
    assert.equal(view.document.querySelector('.lane strong')?.textContent, 'Review');
    const { value } = await view.tool('list_tasks');
    assert.equal(value.revision, 1);
    assert.equal(value.tasks[0].id, id);
  }
  await home({ action: 'move', generation, revision: 1, cardId: id, stage: 'Done' });
  await flush();
  for (const view of views) {
    assert.equal(view.document.querySelector('.lane:last-child strong')?.textContent, 'Review');
    const { value } = await view.tool('get_task', { id });
    assert.equal(value.revision, 2);
    assert.equal(value.card.stage, 'Done');
    assert.equal((await view.tool('delete_task', { id, revision: 1, confirm: true })).ok, false);
  }
});

test('the invalidation stream is scoped to the official installation and closes on revocation', async t => {
  const { open, store } = fixture(t);
  const { fetch, home, command } = await open('account/live');
  const watch = send => send('/state', { headers: { Accept: 'text/event-stream' } });
  const { generation, pkg } = store.read('account/live', 'kanban');
  store.install('account/copy', JSON.stringify({ ...pkg, name: 'Namesake' }));
  const copy = await open('account/copy', 2);
  assert.equal((await watch(copy.fetch)).status, 403);
  await assert.rejects(copy.home({ action: 'list' }));
  const other = await board(t, (await open('account/other', 3)).fetch);
  const reader = (await watch(fetch)).body.getReader();
  t.after(() => reader.cancel());
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data:\n\n');
  await home({ action: 'add', generation, revision: 0, title: 'Private' });
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data:\n\n');
  assert.ok((await home({ action: 'add', generation, revision: 0, title: 'Stale' })).conflict);
  await flush();
  assert.equal(other.events.length, 1);
  await command('mini_apps_context', { owner: 'account/switched' });
  assert.equal((await watch(fetch)).status, 410);
  const ended = reader.read().then(({ done }) => done);
  assert.equal(await Promise.race([ended, flush()]), true);
});

test('checking a task during an edit preserves the draft and cannot be undone by a stale submit', async t => {
  const { fetch, home } = await fixture(t).open('account/edit');
  const { generation } = await home({ action: 'list' });
  const { cards: [{ id }] } = await home({ action: 'add', generation, revision: 0, title: 'Original' });
  const { document, tool } = await board(t, fetch);
  document.querySelector('.actions button').click();
  const notes = document.querySelector('#notes');
  notes.value = 'Unfinished notes';
  notes.focus();
  await home({ action: 'move', generation, revision: 1, cardId: id, stage: 'Done' });
  await flush();
  assert.equal(document.activeElement, notes);
  assert.equal(document.querySelector('.lane:last-child strong').textContent, 'Original');
  assert.equal((await tool('get_task', { id })).value.card.stage, 'Done');
  assert.equal((await tool('move_task', { id, stage: 'To do' })).ok, false);
  document.querySelector('#task-form').requestSubmit();
  await flush();
  const saved = await home({ action: 'list' });
  assert.equal(saved.revision, 2);
  assert.equal(saved.cards[0].stage, 'Done');
  assert.ok(document.querySelector('#editor').open);
  assert.equal(notes.value, 'Unfinished notes');
  assert.match(document.querySelector('#editor').textContent, /changed/);
  document.querySelector('#cancel').click();
  document.querySelector('.actions button').click();
  assert.equal(document.querySelector('#stage').value, 'Done');
  assert.equal(notes.value, '');
  notes.value = 'Safe to save';
  await home({ action: 'add', generation, revision: 2, title: 'Unrelated' });
  await flush();
  document.querySelector('#task-form').requestSubmit();
  await flush();
  assert.equal((await tool('get_task', { id })).value.card.notes, 'Safe to save');
  assert.deepEqual((await home({ action: 'list' })).cards.map(card => card.title), ['Original', 'Unrelated']);
});

test('a home write racing a draft save keeps the form open on 409 and allows a safe retry', async t => {
  const { fetch, home } = await fixture(t).open('account/race');
  const { generation } = await home({ action: 'list' });
  let race = true;
  const { document, tool } = await board(t, async (url, init) => {
    if (race && init?.method === 'PUT') {
      race = false;
      await home({ action: 'add', generation, revision: 0, title: 'Home' });
    }
    return fetch(url, init);
  });
  document.querySelector('#add').click();
  document.querySelector('#task-title').value = 'Draft';
  const submit = () => document.querySelector('#task-form').requestSubmit();
  submit();
  await flush();
  assert.ok(document.querySelector('#editor').open);
  assert.match(document.querySelector('#editor').textContent, /changed/);
  assert.equal(document.querySelector('#task-title').value, 'Draft');
  assert.equal((await tool('list_tasks')).value.total, 1);
  submit();
  await flush();
  assert.equal(document.querySelector('#editor').open, false);
  assert.deepEqual((await home({ action: 'list' })).cards.map(card => card.title), ['Home', 'Draft']);
});

for (const delayed of ['GET', 'PUT']) {
  test(`a late ${delayed} response cannot roll back a newer widget update`, async t => {
    const { fetch, home } = await fixture(t).open('account/late');
    const { generation } = await home({ action: 'list' });
    let pause = false, release;
    const { document, tool } = await board(t, async (url, init) => {
      const response = await fetch(url, init);
      if (pause && (init?.method ?? 'GET') === delayed) {
        pause = false;
        await new Promise(resolve => { release = resolve; });
      }
      return response;
    });
    pause = true;
    const first = delayed === 'GET' ? home({ action: 'add', generation, revision: 0, title: 'First' })
      : tool('create_task', { title: 'First' });
    await flush();
    await home({ action: 'add', generation, revision: 1, title: 'Second' });
    await flush();
    release();
    const result = await first;
    await flush();
    assert.equal((await tool('list_tasks')).value.revision, 2);
    assert.equal(document.querySelector('#counts').textContent, '2 tasks');
    if (delayed === 'PUT') assert.equal(result.value.revision, 1);
  });
}
