const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-local-home-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = { isPackaged: true, getPath(name) { assert.equal(name, 'exe'); return path.join(dir, 'Desktop.exe'); },
    getAppPath: () => path.join(dir, 'source') };
  return { dir, app };
}

test('local Home persists only guest sessions beside the executable, never in the working directory', async t => {
  const { dir, app } = fixture(t);
  const { createLocalHome } = require('./local-home.cjs');
  const home = createLocalHome(app);
  const record = [{ id: 'a', messages: [], title: 'Local session' }];
  assert.equal(await home.sessions(), null);
  await home.sessions(JSON.stringify(record));
  assert.deepEqual(JSON.parse(await createLocalHome(app).sessions()), record);
  assert.equal(path.dirname(home.directory()), path.join(dir, 'local-data'));
  assert.ok(fs.existsSync(path.join(home.directory(), 'sessions.json')));
  await assert.rejects(home.sessions(JSON.stringify([{ ...record[0], workspaceId: 'account' }])));
  assert.deepEqual(JSON.parse(await home.sessions()), record);
  fs.mkdirSync(app.getAppPath());
  app.isPackaged = false;
  assert.equal(path.dirname(createLocalHome(app).directory()), path.join(dir, 'source', 'local-data'));
});

test('local pins use the same validation and revisions without a browser or an account', async t => {
  const { app } = fixture(t);
  const { createLocalHome } = require('./local-home.cjs');
  const home = createLocalHome(app);
  const sender = { isDestroyed: () => false };
  const { pinsRevision } = await home.pins(sender);
  const pins = [{ id: 'docs', name: 'Docs', url: 'https://example.org/' }];
  const result = await home.pins(sender, pins, pinsRevision);
  assert.deepEqual(result.pins, pins);
  assert.deepEqual(await createLocalHome(app).pins(sender), result);
  assert.ok(fs.existsSync(path.join(home.directory(), 'pins.json')));
  assert.equal((await home.pins(sender, [], pinsRevision)).conflict, true);
  await assert.rejects(home.pins(sender, [{ ...pins[0], url: 'file:///private' }], result.pinsRevision));
  assert.deepEqual((await home.pins(sender, [], result.pinsRevision)).pins, []);
});

for (const name of ['sessions', 'pins']) {
  test(`local Home refuses ${name} swapped for a hard link after validation`, async t => {
    const { dir, app } = fixture(t);
    const home = require('./local-home.cjs').createLocalHome(app);
    const file = path.join(home.directory(), `${name}.json`);
    const other = path.join(dir, 'other.json');
    fs.writeFileSync(file, '[]');
    fs.writeFileSync(other, '[]');
    const lstat = fs.lstatSync;
    let swapped = false;
    t.mock.method(fs, 'lstatSync', (target, options) => {
      const entry = lstat(target, options);
      if (target === file && !swapped) {
        swapped = true;
        fs.unlinkSync(file);
        fs.linkSync(other, file);
      }
      return entry;
    });
    const read = name === 'sessions' ? home.sessions() : home.pins({ isDestroyed: () => false });
    await assert.rejects(read, /Invalid local Home file/);
    assert.ok(swapped);
  });
}

test('local pin updates reject a different open file before reading the revision', async t => {
  const { dir, app } = fixture(t);
  const home = require('./local-home.cjs').createLocalHome(app);
  const file = path.join(home.directory(), 'pins.json');
  const other = path.join(dir, 'other.json');
  fs.writeFileSync(file, '[]');
  fs.writeFileSync(other, '[]');
  const sender = { isDestroyed: () => false, send: t.mock.fn() };
  const { pinsRevision } = await home.pins(sender);
  // Simulate a transient redirect: the path is back to normal by the time open returns.
  const open = fs.promises.open;
  let handle;
  t.mock.method(fs.promises, 'open', async (target, ...args) => {
    if (target !== file) return open(target, ...args);
    handle = await open(other, ...args);
    t.mock.method(handle, 'readFile');
    return handle;
  });
  const pins = [{ id: 'docs', name: 'Docs', url: 'https://example.org/' }];
  await assert.rejects(home.pins(sender, pins, pinsRevision), /Invalid local Home file/);
  assert.equal(handle.readFile.mock.callCount(), 0);
  assert.equal(handle.fd, -1);
  assert.equal(fs.readFileSync(file, 'utf8'), '[]');
  assert.equal(sender.send.mock.callCount(), 0);
});

test('local Home refuses a redirected install, local-data or user directory before creating files', async t => {
  const { dir, app } = fixture(t);
  const install = path.join(dir, 'installed');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(install);
  fs.mkdirSync(outside);
  app.getPath = () => path.join(install, 'Desktop.exe');
  const home = require('./local-home.cjs').createLocalHome(app);
  const user = home.directory();
  for (const folder of [user, path.dirname(user), install]) {
    fs.rmdirSync(folder);
    fs.symlinkSync(outside, folder, 'junction');
    await assert.rejects(home.sessions('[]'), /Invalid local Home directory/);
    await assert.rejects(home.pins({ isDestroyed: () => false }), /Invalid local Home directory/);
    assert.deepEqual(fs.readdirSync(outside), []);
    fs.unlinkSync(folder);
  }
});

test('a pre-provisioned local Home needs no directory creation rights for the first board', t => {
  const { dir, app } = fixture(t);
  const { directory } = require('./local-home.cjs').createLocalHome(app);
  const user = directory();
  const mkdir = fs.mkdirSync;
  t.mock.method(fs, 'mkdirSync', (target, options) => {
    if ([user, path.dirname(user)].includes(target)) throw Object.assign(Error('Access denied'), { code: 'EACCES' });
    return mkdir(target, options);
  });
  const { createStore } = require('./mini-apps/store.cjs');
  const store = createStore(path.join(dir, 'account'), () => require('./mini-apps/catalog/kanban.nbmini.json'), undefined, directory);
  assert.equal(store.ensureDefaultBoard('local/home'), true);
  assert.equal(store.read('local/home', 'kanban').revision, 0);
  assert.deepEqual(fs.readdirSync(dir), ['local-data']);
  assert.deepEqual(fs.readdirSync(user), ['app-kanban.json']);
});

test('an unavailable install directory does not silently switch to another location', async t => {
  const { dir, app } = fixture(t);
  fs.writeFileSync(path.join(dir, 'local-data'), 'not a directory');
  const home = require('./local-home.cjs').createLocalHome(app);
  await assert.rejects(home.sessions('[]'));
  await assert.rejects(home.pins({ isDestroyed: () => false }));
  assert.deepEqual(fs.readdirSync(dir), ['local-data']);
});
