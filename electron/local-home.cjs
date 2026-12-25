const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { writeFileAtomic } = require('./app-settings.cjs');

function checkHomeDirectory(dir, { optional = false } = {}) {
  const entry = fs.lstatSync(dir, { throwIfNoEntry: !optional });
  if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw Error('Invalid local Home directory.');
  return entry;
}

// lstat rejects symlinks (including dangling ones); a hard link still looks
// like a regular file on NTFS, so require an unshared file too.
function checkHomeFile(target) {
  const entry = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
  if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1n)) throw Error('Invalid local Home file.');
  return entry;
}

const HOME_READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

// Windows lacks O_NOFOLLOW. Revalidate the directory after opening, then
// compare the handle with a fresh lstat before reading from that same handle.
function checkHomeHandle(dir, file, opened) {
  const current = checkHomeFile(path.join(dir, path.basename(file)));
  if (!current || !opened.isFile() || opened.nlink !== 1n || opened.dev !== current.dev || opened.ino !== current.ino) {
    throw Error('Invalid local Home file.');
  }
}

// An unpacked distribution lives beside the executable. Source launches must
// never target node_modules/electron or depend on the launcher's current dir.
function createLocalHome(app) {
  const install = app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath();
  const user = createHash('sha256').update(os.homedir()).digest('hex').slice(0, 16);
  function directory() {
    let dir = install;
    checkHomeDirectory(dir);
    for (const component of ['local-data', user]) {
      dir = path.join(dir, component);
      if (checkHomeDirectory(dir, { optional: true })) continue;
      try { fs.mkdirSync(dir, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      checkHomeDirectory(dir);
    }
    return dir;
  }
  function file(name) {
    const target = path.join(directory(), name);
    checkHomeFile(target);
    return target;
  }
  async function readText(target) {
    const handle = await fs.promises.open(target, HOME_READ_FLAGS);
    try {
      const opened = await handle.stat({ bigint: true });
      checkHomeHandle(directory(), target, opened);
      return await handle.readFile('utf8');
    } finally { await handle.close(); }
  }
  async function sessions(content) {
    const target = file('sessions.json');
    const writing = content !== undefined;
    if (!writing) {
      try { content = await readText(target); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }
    if (typeof content !== 'string') throw Error('Invalid local sessions.');
    const items = JSON.parse(content);
    if (!Array.isArray(items) || items.some(c => typeof c?.id !== 'string' || c.workspaceId != null || !Array.isArray(c.messages))) {
      throw Error('Invalid local sessions.');
    }
    if (!writing) return content;
    await writeFileAtomic(target, content, { durable: true });
  }
  const { readPins, writePins } = require('./start-page-server.cjs').createPinStore(
    () => file('pins.json'), ({ sender }) => {
      if (sender.isDestroyed()) throw Error('Desktop closed.');
    }, readText);
  async function pins(sender, value, expectedRevision) {
    if (value === undefined) return readPins({ sender });
    return writePins({ sender }, value, expectedRevision);
  }
  return { directory, sessions, pins };
}
module.exports = { createLocalHome, checkHomeDirectory, checkHomeFile, checkHomeHandle, HOME_READ_FLAGS };
