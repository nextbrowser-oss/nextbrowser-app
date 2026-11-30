const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const validRevision = (n) => Number.isSafeInteger(n) && n >= 0;
function validValue(value) {
  return (
    value !== undefined && Buffer.byteLength(JSON.stringify(value)) <= 16384
  );
}

function syncNamespace(record) {
  // File imports have no verified publisher. Pin the entire package so a
  // different import with the same display ID cannot read the previous space.
  return hash(
    JSON.stringify([
      record.pkg.id,
      record.sourcePublication || hash(JSON.stringify(record.pkg)),
    ]),
  );
}

function cacheKey(context) {
  return hash(JSON.stringify([context.owner, context.space, context.provider]));
}
function clearSyncCache(root, context) {
  const file = path.join(root, cacheKey(context) + '.sqlite');
  for (const suffix of ['', '-journal', '-wal', '-shm'])
    fs.rmSync(file + suffix, { force: true });
}
function createRecordSync(root, request) {
  const running = new Map();
  const paused = new Map();
  function database(key, run) {
    const { DatabaseSync } = require('node:sqlite');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(root, key + '.sqlite'));
    try {
      if (db.prepare('PRAGMA user_version').get().user_version === 0) {
        db.exec('BEGIN IMMEDIATE');
        try {
          if (db.prepare('PRAGMA user_version').get().user_version === 0) {
            const legacy = db
              .prepare(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='records'",
              )
              .get();
            if (legacy) db.exec('ALTER TABLE records RENAME TO legacy_records');
            db.exec(
              'CREATE TABLE records(collection TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL, draft TEXT, op TEXT, next_value TEXT, next_op TEXT, conflict INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(collection,id))',
            );
            if (legacy)
              db.exec(
                "INSERT INTO records SELECT 'documents',id,version,value,draft,op,next_value,next_op,conflict FROM legacy_records; DROP TABLE legacy_records",
              );
            db.exec('PRAGMA user_version=1');
          }
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      }
      return run(db);
    } finally {
      db.close();
    }
  }
  function lookup(db, collection, id) {
    return db
      .prepare('SELECT * FROM records WHERE collection=? AND id=?')
      .get(collection, id);
  }
  function view(row) {
    return {
      id: row.id,
      version: row.version,
      localEdit: row.next_op ?? row.op,
      status: row.conflict ? 'conflict' : row.op ? 'pending' : 'synced',
      value: JSON.parse(row.next_value ?? row.draft ?? row.value),
      ...(row.conflict ? { remoteValue: JSON.parse(row.value) } : {}),
    };
  }
  async function cycle(key, context, active) {
    const { collection } = context;
    const remote = async (method, body) => {
      if (!active()) throw Error('Session changed.');
      const previous = paused.get(key);
      if (previous && previous.until > Date.now())
        throw Object.assign(Error('Sync paused'), {
          status: previous.status,
          retryAfter: Math.ceil((previous.until - Date.now()) / 1000),
        });
      const reply = await request(context, method, body, active);
      if (reply.status === 429 || reply.status === 503) {
        const retryAfter = Math.min(
          300,
          Math.max(1, Math.ceil(Number(reply.retryAfter) || 2)),
        );
        const entry = {
          until: Date.now() + 1000 * retryAfter,
          status: reply.status,
        };
        paused.set(key, entry);
        setTimeout(() => {
          if (paused.get(key) === entry) paused.delete(key);
        }, 1000 * retryAfter).unref();
        throw Object.assign(Error('Sync paused'), {
          status: reply.status,
          retryAfter,
        });
      }
      return reply;
    };
    const pending = database(key, (db) =>
      db
        .prepare(
          'SELECT * FROM records WHERE collection=? AND op IS NOT NULL AND conflict=0',
        )
        .all(collection),
    );
    for (const row of pending) {
      const reply = await remote('PUT', {
        id: row.id,
        baseVersion: row.version,
        operationId: row.op,
        value: JSON.parse(row.draft),
      });
      if (!active()) throw Error('Session changed.');
      if (reply.status === 409) continue;
      if (reply.status !== 200 || reply.value?.version !== row.version + 1)
        throw Error('The provider did not acknowledge the edit.');
      database(key, (db) =>
        db
          .prepare(
            'UPDATE records SET version=?,value=draft,draft=next_value,op=next_op,next_value=NULL,next_op=NULL,conflict=0 WHERE collection=? AND id=? AND op=?',
          )
          .run(row.version + 1, collection, row.id, row.op),
      );
    }
    const reply = await remote('GET');
    if (!active()) throw Error('Session changed.');
    const rows = reply.value?.records;
    if (
      reply.status !== 200 ||
      !Array.isArray(rows) ||
      rows.length > 128 ||
      new Set(rows.map((r) => r?.id)).size !== rows.length ||
      rows.some(
        (r) =>
          !r ||
          !uuid.test(r.id) ||
          !validRevision(r.version) ||
          r.version < 1 ||
          !validValue(r.value),
      )
    )
      throw Error('Invalid sync snapshot.');
    database(key, (db) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of rows) {
          const local = lookup(db, collection, row.id);
          if (local && local.version >= row.version) continue;
          const value = JSON.stringify(row.value);
          if (local?.op) {
            if (isDeepStrictEqual(row.value, JSON.parse(local.draft))) {
              db.prepare(
                'UPDATE records SET version=?,value=?,draft=next_value,op=next_op,next_value=NULL,next_op=NULL,conflict=0 WHERE collection=? AND id=?',
              ).run(row.version, value, collection, row.id);
            } else {
              db.prepare(
                'UPDATE records SET version=?,value=?,conflict=1 WHERE collection=? AND id=?',
              ).run(row.version, value, collection, row.id);
            }
          } else {
            db.prepare(
              'INSERT INTO records(collection,id,version,value) VALUES(?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET version=excluded.version,value=excluded.value',
            ).run(collection, row.id, row.version, value);
          }
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    });
    const status = database(key, (db) =>
      db
        .prepare(
          'SELECT count(*) FILTER (WHERE op IS NOT NULL AND conflict=0) AS pending,count(*) FILTER (WHERE conflict=1) AS conflicts FROM records WHERE collection=?',
        )
        .get(collection),
    );
    return { synced: !status.pending && !status.conflicts, ...status };
  }
  return async function action(context, input, active) {
    if (!active() || !input || typeof input !== 'object')
      throw Error('Sync is unavailable.');
    const collection =
      input.collection === undefined ? 'documents' : input.collection;
    if (
      typeof collection !== 'string' ||
      !/^[a-z][a-z0-9_]{0,31}$/.test(collection)
    )
      throw Error('Invalid collection name.');
    context = { ...context, collection };
    const key = cacheKey(context);
    const lock = key + '/' + collection;
    if (input.action === 'sync') {
      if (running.has(lock)) throw Error('Synchronization already running.');
      running.set(lock, true);
      try {
        return await cycle(key, context, active);
      } finally {
        running.delete(lock);
      }
    }
    return database(key, (db) => {
      if (input.action === 'list') {
        const offset = input.offset ?? 0;
        if (!validRevision(offset)) throw Error('Invalid offset.');
        return db
          .prepare(
            'SELECT id,version,op,conflict FROM records WHERE collection=? ORDER BY id LIMIT 32 OFFSET ?',
          )
          .all(collection, offset)
          .map((r) => ({
            id: r.id,
            version: r.version,
            status: r.conflict ? 'conflict' : r.op ? 'pending' : 'synced',
          }));
      }
      if (typeof input.id !== 'string' || !uuid.test(input.id))
        throw Error('Expected a UUID record ID.');
      const row = lookup(db, collection, input.id);
      if (input.action === 'get') return row ? view(row) : null;

      if (
        !['put', 'resolve'].includes(input.action) ||
        !validValue(input.value) ||
        input.version !== (row?.version ?? 0) ||
        input.localEdit !== (row?.next_op ?? row?.op ?? null)
      )
        throw Error('Invalid or stale edit. Read the record again.');
      if (Boolean(row?.conflict) !== (input.action === 'resolve'))
        throw Error('Read and resolve the conflicting versions.');
      // A pending operation may have committed remotely even after a timeout.
      // Preserve its identity and bytes until the provider reconciles it.
      if (row?.op && !row.conflict) {
        db.prepare(
          'UPDATE records SET next_value=?,next_op=? WHERE collection=? AND id=?',
        ).run(JSON.stringify(input.value), randomUUID(), collection, input.id);
        return view(lookup(db, collection, input.id));
      }
      if (
        !row &&
        db.prepare('SELECT count(*) AS n FROM records').get().n >= 128
      )
        throw Error('Record limit reached.');
      db.prepare(
        "INSERT INTO records(collection,id,version,value,draft,op) VALUES(?,?,0,'null',?,?) ON CONFLICT(collection,id) DO UPDATE SET draft=excluded.draft,op=excluded.op,next_value=NULL,next_op=NULL,conflict=0",
      ).run(collection, input.id, JSON.stringify(input.value), randomUUID());
      return view(lookup(db, collection, input.id));
    });
  };
}

module.exports = { createRecordSync, syncNamespace, clearSyncCache };
