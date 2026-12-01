// Run with Electron. Only test origins and a temporary account/profile are used.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkspaceApps } = require('../electron/workspace-apps.cjs');
const { createHost } = require('../electron/mini-apps/host.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-managed-mini-'));
app.setPath('userData', root);
const hash = value => createHash('sha256').update(value).digest('hex');
const owner = 'test-user';
const sources = ['one', 'two'].map(label => {
  const origin = 'https://' + label + '.example.test';
  const invite = hash(label);
  return { origin, invite, id: hash(origin + ' ' + invite), label, allowed: true };
});
async function run() {
  const enrollments = path.join(root, 'sources');
  fs.mkdirSync(path.join(enrollments, hash(owner)), { recursive: true });
  for (const source of sources) {
    fs.writeFileSync(path.join(enrollments, hash(owner), source.id + '.json'), JSON.stringify(source));
    const partition = session.fromPartition('persist:workspace-app-' + hash(owner + source.id), { cache: false });
    partition.protocol.handle('https', request => {
      if (request.url === source.origin + '/api/desktop/apps') {
        return source.allowed ? Response.json({ group: 'Tools', label: source.label, path: '/home' }) : new Response(null, { status: 403 });
      }
      assert.equal(request.url, source.origin + '/home');
      return new Response('<title>' + source.label + '</title><main>Authorized</main>', { headers: { 'content-type': 'text/html' } });
    });
  }
  const workspaceApps = createWorkspaceApps({ directory: () => enrollments, pins: new Set(sources.map(s => s.id)),
    readIdentity: async () => ({ id: owner, email: 'user@example.test' }), session, BrowserWindow, notify() {} });
  app.on('web-contents-created', (_event, contents) => workspaceApps.guardContents(contents));
  const host = createHost({ root: path.join(root, 'library'), session, BrowserWindow, workspaceApps });
  const shell = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, sandbox: true, nodeIntegration: false, contextIsolation: true } });
  host.guardWindow(shell);
  await shell.loadURL('data:text/html,<title>Host</title>');
  const args = { owner: 'account/' + owner };
  const library = await host.command('mini_apps_list', args, shell);
  assert.deepEqual(library.installed.filter(item => item.group).map(item => item.name), ['one', 'two']);
  const guests = [];
  shell.webContents.on('did-attach-webview', (_event, view) => guests.push(view));
  for (const { id, label } of sources) {
    const target = await host.command('mini_apps_open', { ...args, id: 'workspace.' + id }, shell);
    const title = await shell.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const guest = document.createElement('webview');
      const timer = setTimeout(() => reject(Error('Guest did not load')), 12000);
      guest.addEventListener('did-finish-load', () => { clearTimeout(timer); resolve(guest.getTitle()); }, { once: true });
      const target = ${JSON.stringify(target)};
      guest.partition = target.partition;
      guest.src = target.src;
      document.body.append(guest);
    })`);
    assert.equal(title, label);
  }
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.ok(guests.every(guest => workspaceApps.isGuest(guest)));
  const closed = new Promise(resolve => guests[0].once('destroyed', resolve));
  sources[0].allowed = false;
  const remaining = await host.command('mini_apps_list', args, shell);
  assert.deepEqual(remaining.installed.filter(item => item.group).map(item => item.name), ['two']);
  await closed;
  assert.ok(!guests[1].isDestroyed());
  console.log('PASS: both mini apps embedded, one window, revocation closed only the affected guest.');
}
const timeout = setTimeout(() => { console.error('Timed out'); app.exit(1); }, 35000);
app.whenReady().then(run).then(() => { clearTimeout(timeout); app.exit(0); }, error => { console.error(error); app.exit(1); });
