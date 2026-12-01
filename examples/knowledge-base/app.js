const el = (id) => document.getElementById(id);
let selected = null;
let dirty = false;
let busy = false;
let rows = [];
let nextSyncTimer;
let retryDelay = 30000;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const report = (text) => {
  el('status').textContent = text;
};
async function data(action, args = {}) {
  const res = await fetch('/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...args }),
  });
  if (!res.ok)
    throw Error(
      'Could not complete the action. Reopen the note or check the sync connection.',
    );
  return res.json();
}
function note(value) {
  return (
    value &&
    typeof value.title === 'string' &&
    Array.isArray(value.blocks) &&
    value.blocks.every(
      (b) => typeof b?.content === 'string' && b.type === 'paragraph',
    )
  );
}
function draw(record) {
  selected = record;
  const value = record?.value;
  el('editor').disabled = busy || !note(value);
  el('title').value = value?.title ?? '';
  el('body').value = note(value)
    ? value.blocks.map((b) => b.content).join('\n')
    : '';
  el('conflict').hidden = record?.status !== 'conflict';
  el('remote').textContent =
    record?.status === 'conflict'
      ? JSON.stringify(record.remoteValue, null, 2)
      : '';
  dirty = false;
  report(record?.status ?? 'Choose a note or create one.');
}
function renderTree() {
  const tree = el('tree');
  tree.replaceChildren();
  const seen = new Set();
  function add(r, list) {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    const li = document.createElement('li'),
      button = document.createElement('button');
    button.textContent = r.value.title;
    button.onclick = () => ui('open_node', { id: r.id });
    li.append(button);
    list.append(li);
    const children = rows.filter((n) => n.value.parentId === r.id);
    if (children.length) {
      const ul = document.createElement('ul');
      li.append(ul);
      children.forEach((n) => add(n, ul));
    }
  }
  rows.filter((r) => !r.value.parentId).forEach((r) => add(r, tree));
  rows.forEach((r) => add(r, tree));
}
async function refresh() {
  const next = [];
  for (let offset = 0; offset < 128; offset += 32) {
    const ids = await data('list', { offset });
    for (const { id } of ids) {
      const r = await data('get', { id });
      if (note(r?.value)) next.push(r);
    }
    if (ids.length < 32) break;
  }
  rows = next;
  renderTree();
  if (!dirty) draw(rows.find((r) => r.id === selected?.id) ?? null);
}
function valueFor(input, prior) {
  if (
    typeof input.title !== 'string' ||
    !input.title.trim() ||
    input.title.length > 120 ||
    typeof input.text !== 'string' ||
    input.text.length > 3800
  )
    throw Error(
      'Enter a title (1–120 characters) and up to 3800 characters of text.',
    );
  const lines = input.text.split('\n');
  if (lines.length > 64) throw Error('Use up to 64 paragraphs per note.');
  return {
    parentId: prior?.parentId ?? null,
    title: input.title.trim(),
    blocks: lines.map((content, i) => ({
      id: prior?.blocks[i]?.id ?? crypto.randomUUID(),
      type: 'paragraph',
      content,
    })),
  };
}
async function run(name, input, manual = false) {
  if (busy) throw Error('Another action is in progress.');
  busy = true;
  el('editor').disabled = true;
  try {
    if (
      dirty &&
      !(manual && ['edit_node', 'resolve_node'].includes(name)) &&
      name !== 'list_nodes'
    )
      throw Error('Save the open draft first.');
    if (name === 'sync_nodes') {
      const result = await data('sync');
      await refresh();
      return result;
    }
    if (name === 'list_nodes') {
      await refresh();
      const offset = input.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw Error('Invalid offset.');
      return rows
        .slice(offset, offset + 16)
        .map(({ id, value, status }) => ({
          id,
          parentId: value.parentId,
          title: value.title,
          status,
        }));
    }
    if (name === 'create_node') {
      const value = valueFor(input, null);
      if (input.parentId != null) {
        if (
          !uuid.test(input.parentId) ||
          !note((await data('get', { id: input.parentId }))?.value)
        )
          throw Error('Unknown parent.');
        value.parentId = input.parentId;
      }
      const r = await data('put', {
        id: crypto.randomUUID(),
        version: 0,
        localEdit: null,
        value,
      });
      draw(r);
      await refresh();
      scheduleSync(500);
      return {
        id: r.id,
        version: r.version,
        localEdit: r.localEdit,
        status: r.status,
      };
    }
    if (!uuid.test(input.id)) throw Error('Expected a node ID.');
    const record = await data('get', { id: input.id });
    if (!note(record?.value)) throw Error('Unknown or unsupported note.');
    if (name === 'open_node') {
      const offset = input.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw Error('Invalid text offset.');
      draw(record);
      const page = (v) => {
        if (!note(v)) return null;
        const text = v.blocks.map((b) => b.content).join('\n');
        return {
          title: v.title,
          parentId: v.parentId,
          text: text.slice(offset, offset + 320),
          nextOffset: offset + 320 < text.length ? offset + 320 : null,
        };
      };
      return {
        id: record.id,
        version: record.version,
        localEdit: record.localEdit,
        status: record.status,
        value: page(record.value),
        remoteValue: page(record.remoteValue),
      };
    }
    if (!['edit_node', 'resolve_node'].includes(name))
      throw Error('Unknown action.');
    if (
      input.version !== record.version ||
      input.localEdit !== record.localEdit
    )
      throw Error('The note changed. Open it again before saving.');
    const r = await data(name === 'resolve_node' ? 'resolve' : 'put', {
      id: input.id,
      version: input.version,
      localEdit: input.localEdit,
      value: valueFor(input, record.value),
    });
    draw(r);
    await refresh();
    scheduleSync(500);
    return {
      id: r.id,
      version: r.version,
      localEdit: r.localEdit,
      status: r.status,
    };
  } finally {
    busy = false;
    el('editor').disabled = !note(selected?.value);
  }
}
const props = {
  id: { type: 'string' },
  parentId: { type: ['string', 'null'] },
  title: { type: 'string', maxLength: 120 },
  text: { type: 'string', maxLength: 3800 },
  offset: { type: 'integer', minimum: 0 },
  version: { type: 'integer', minimum: 0 },
  localEdit: { type: ['string', 'null'] },
};
for (const [name, description, keys, required] of [
  [
    'list_nodes',
    'List up to sixteen note IDs, titles and parent IDs. Use offset for the next page.',
    ['offset'],
    [],
  ],
  [
    'open_node',
    'Open a note and read its version, local edit token and a page of text. Continue with nextOffset.',
    ['id', 'offset'],
    ['id'],
  ],
  [
    'create_node',
    'Create a root note or a child of an existing note. Separate paragraphs with newlines.',
    ['parentId', 'title', 'text'],
    ['title', 'text'],
  ],
  ...['edit_node', 'resolve_node'].map((n) => [
    n,
    n === 'edit_node'
      ? 'Save the title and paragraphs using the version and token from open_node.'
      : 'Resolve the displayed conflict using the reviewed title and paragraphs.',
    ['id', 'version', 'localEdit', 'title', 'text'],
    ['id', 'version', 'localEdit', 'title', 'text'],
  ]),
  [
    'sync_nodes',
    'Push pending notes and pull changes from the provider.',
    [],
    [],
  ],
]) {
  document.modelContext.registerTool({
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(keys.map((k) => [k, props[k]])),
      required,
      additionalProperties: false,
    },
    execute: async (input) => {
      try {
        if (
          !input ||
          Object.keys(input).some((k) => !keys.includes(k)) ||
          required.some((k) => !Object.hasOwn(input, k))
        )
          throw Error('Invalid arguments.');
        return { ok: true, value: await run(name, input) };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },
  });
}
async function ui(name, args = {}) {
  try {
    const result = await run(name, args, true);
    if (name === 'sync_nodes')
      report(
        result.conflicts
          ? 'Review conflicting notes.'
          : result.pending
            ? 'Local changes are queued.'
            : 'Synced.',
      );
  } catch (e) {
    report(e.message);
  }
}
el('root').onclick = () => ui('create_node', { title: 'Untitled', text: '' });
el('child').onclick = () =>
  ui('create_node', { title: 'Untitled', text: '', parentId: selected.id });
el('sync').onclick = () => ui('sync_nodes');
for (const [id, name] of [
  ['save', 'edit_node'],
  ['resolve', 'resolve_node'],
])
  el(id).onclick = () =>
    ui(name, {
      id: selected.id,
      version: selected.version,
      localEdit: selected.localEdit,
      title: el('title').value,
      text: el('body').value,
    });
el('editor').oninput = () => {
  dirty = true;
  report('Unsaved draft');
};
function scheduleSync(ms) {
  clearTimeout(nextSyncTimer);
  nextSyncTimer = setTimeout(async () => {
    if (!busy && !dirty) {
      try {
        const result = await run('sync_nodes', {});
        retryDelay = result.pending ? 1000 : 30000;
      } catch {
        retryDelay = Math.min(120000, retryDelay * 2);
        report('Offline or connection unavailable. Local changes stay queued.');
      }
    }
    scheduleSync(retryDelay);
  }, ms);
}
refresh()
  .then(() => scheduleSync(100))
  .catch(() => report('Sign in and open the installed app to load notes.'));
window.addEventListener('online', () => ui('sync_nodes'));
