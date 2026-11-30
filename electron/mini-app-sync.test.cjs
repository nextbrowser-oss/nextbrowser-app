const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { createRecordSync, syncNamespace } = require('./mini-apps/sync.cjs');
const { parsePackage } = require('./mini-apps/store.cjs');
const { requestSync } = require('./mini-apps/sync-transport.cjs');

test('offline clients retain both conflicting versions and replay a lost acknowledgment', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'record-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = new Map();
  let drop = false;
  async function provider(_, method, w) {
    if (method === 'GET')
      return { status: 200, value: { records: [...remote.values()] } };
    const r = remote.get(w.id);
    if (r?.last === w.operationId)
      return { status: 200, value: { version: r.version } };
    if ((r?.version ?? 0) !== w.baseVersion) return { status: 409 };
    remote.set(w.id, {
      id: w.id,
      version: w.baseVersion + 1,
      value: w.value,
      last: w.operationId,
    });
    if (drop) {
      drop = false;
      throw Error('connection interrupted');
    }
    return { status: 200, value: { version: w.baseVersion + 1 } };
  }
  const ctx = {
    owner: 'account/one',
    space: 'notebook',
    provider: 'nextbrowser',
  };
  const device = (name) => {
    const fn = createRecordSync(join(root, name), provider);
    return (action, args = {}) => fn(ctx, { action, ...args }, () => true);
  };
  const a = device('a'),
    b = device('b'),
    id = randomUUID();
  const write = (version, value, localEdit = null) => ({
    id,
    version,
    value,
    localEdit,
  });
  await a('put', write(0, 'first'));
  drop = true;
  await assert.rejects(a('sync'), /connection interrupted/);
  const queued = await a('get', { id });
  await a('put', write(queued.version, 'second draft', queued.localEdit));
  const recovered = await device('a')('sync');
  assert.equal(recovered.pending, 1);
  await device('a')('sync');
  await b('sync');
  assert.equal((await b('get', { id })).version, 2);
  await a('put', write(2, 'from A'));
  await b('put', write(2, 'from B'));
  await a('sync');
  await b('sync');
  const conflict = await b('get', { id });
  assert.equal(conflict.value, 'from B');
  assert.equal(conflict.remoteValue, 'from A');
  await assert.rejects(b('resolve', write(1, 'bad')), /stale/);
  await b('resolve', write(conflict.version, 'combined', conflict.localEdit));
  await b('sync');
  await a('sync');
  assert.equal((await a('get', { id })).value, 'combined');
  await a('put', write(4, null));
  await a('sync');
  await b('sync');
  assert.equal((await b('get', { id })).value, null);
});
test('installation identity isolates imports and retains verified publication identity', () => {
  const pkg = {
    apiVersion: 3,
    id: 'notes',
    name: 'Notes',
    description: 'Notes',
    version: '1.0.0',
    permissions: ['sync'],
    tools: ['get_note'],
    syncProvider: 'nextbrowser',
    html: 'one',
  };
  const parse = (p) => parsePackage(JSON.stringify(p));
  assert.equal(parse(pkg).apiVersion, 3);
  assert.throws(() => parse({ ...pkg, permissions: [] }));
  assert.throws(() => parse({ ...pkg, syncProvider: 'https://example.org' }));
  assert.throws(() => parse({ ...pkg, apiVersion: 2 }));
  const changed = { ...pkg, html: 'two' };
  assert.notEqual(syncNamespace({ pkg }), syncNamespace({ pkg: changed }));
  assert.equal(
    syncNamespace({ pkg, sourcePublication: 'verified' }),
    syncNamespace({ pkg: changed, sourcePublication: 'verified' }),
  );
});
test('refuses insecure transports and invalidated sessions before sending a credential', async () => {
  const ctx = {
    provider: 'nextbrowser',
    owner: 'account/test',
    space: 'a'.repeat(64),
  };
  for (const baseURL of [
    'http://example.org',
    'https://user@example.org',
    'https://example.org/unexpected',
  ]) {
    await assert.rejects(
      requestSync(
        ctx,
        'GET',
        undefined,
        () => true,
        async () => ({ baseURL, apiKey: 'test' }),
      ),
      /unavailable/,
    );
  }
  await assert.rejects(
    requestSync(
      ctx,
      'GET',
      undefined,
      () => false,
      async () => ({ baseURL: 'https://example.org', apiKey: 'test' }),
    ),
    /unavailable/,
  );
});

test('named collections can reuse an ID and sync independently on two devices', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sync-collections-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ctx = { owner: 'account/one', space: 'app', provider: 'nextbrowser' };
  const id = randomUUID();
  const server = new Map();
  function device(name) {
    const sync = createRecordSync(
      join(root, name),
      async ({ collection }, method, w) => {
        if (method === 'PUT') {
          server.set(collection, { id: w.id, value: w.value, version: 1 });
          return { status: 200, value: { version: 1 } };
        }
        return {
          status: 200,
          value: {
            records: server.has(collection) ? [server.get(collection)] : [],
          },
        };
      },
    );
    return (action, collection, args = {}) =>
      sync(ctx, { action, collection, ...args }, () => true);
  }
  const a = device('a'),
    b = device('b');
  for (const collection of ['tasks', 'people'])
    await a('put', collection, {
      id,
      value: { collection },
      version: 0,
      localEdit: null,
    });
  await a('sync', 'people');
  assert.equal((await a('get', 'tasks', { id })).status, 'pending');
  assert.equal(await b('get', 'people', { id }), null);
  await a('sync', 'tasks');
  for (const collection of ['tasks', 'people']) {
    await b('sync', collection);
    assert.deepEqual((await b('get', collection, { id })).value, {
      collection,
    });
  }
  await assert.rejects(b('list', '../another'), /Invalid collection/);
});

test('a provider retry interval pauses other collections while local edits remain available', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sync-backoff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let networkCalls = 0;
  const action = createRecordSync(root, async () => {
    networkCalls++;
    return { status: 429, retryAfter: 3 };
  });
  const ctx = { owner: 'account/one', space: 'tasks', provider: 'nextbrowser' };
  for (const collection of ['a', 'b']) {
    await assert.rejects(
      action(ctx, { action: 'sync', collection }, () => true),
      (e) => e.status === 429 && e.retryAfter > 0,
    );
  }
  assert.equal(networkCalls, 1);
  const local = await action(
    ctx,
    {
      action: 'put',
      id: randomUUID(),
      version: 0,
      localEdit: null,
      value: { draft: true },
    },
    () => true,
  );
  assert.equal(local.status, 'pending');
});
