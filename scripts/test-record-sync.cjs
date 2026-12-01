// Run with Electron. Exercise the real sandbox and WebMCP installer in an isolated profile.
const {
  app,
  BrowserWindow,
  WebContentsView,
  session,
  dialog,
  safeStorage,
} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHost } = require('../electron/mini-apps/host.cjs');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-record-sync-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
const timeout = setTimeout(() => {
  console.error('Timed out');
  app.exit(1);
}, 30000);
app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: { webviewTag: true },
    });
    try {
      const host = createHost({
        root: path.join(profile, 'apps'),
        session,
        dialog,
        WebContentsView,
        BrowserWindow,
        safeStorage,
        libraryChanged() {},
        syncRequest: async () => ({ status: 200, value: { records: [] } }),
      });
      host.guardWindow(window);
      await window.loadURL('data:text/html,<main></main>');
      const owner = 'account/qa',
        workspaceId = 'qa';
      const command = (name, args) =>
        host.command(name, { owner, ...args }, window);
      await command('mini_apps_context', { workspaceId });
      const raw = fs.readFileSync(
        path.join(
          __dirname,
          '../examples/knowledge-base/knowledge-notes.nbmini.json',
        ),
        'utf8',
      );
      const pkg = JSON.parse(raw);
      await command('mini_apps_install', { raw });
      const data = await command('mini_apps_open', { id: pkg.id });
      const attached = new Promise((resolve) =>
        window.webContents.once('did-attach-webview', (_, guest) =>
          resolve(guest),
        ),
      );
      await window.webContents.executeJavaScript(
        `{const v=document.createElement('webview');v.partition=${JSON.stringify(data.partition)};v.src=${JSON.stringify(data.src)};document.body.append(v);}`,
      );
      const guest = await attached;
      const scope = host.agentScope(window.webContents, workspaceId);
      const tools = await host.agentTool(
        scope,
        'list_app_tools',
        { app_id: pkg.id },
        () => true,
      );
      assert.equal(tools.tools.length, pkg.tools.length);
      const call = (tool, input) =>
        host.agentTool(
          scope,
          'call_app_tool',
          {
            app_id: pkg.id,
            instance: tools.instance,
            tool,
            input_json: JSON.stringify(input),
          },
          () => true,
        );
      const note = await call('create_node', {
        title: 'Sandbox note',
        text: 'A local edit',
      });
      assert.equal(note.status, 'pending');
      assert.equal(
        await guest.executeJavaScript("document.querySelector('#title').value"),
        'Sandbox note',
      );
      await command('mini_apps_context', { workspaceId: 'different' });
      const status = await guest.executeJavaScript(
        "fetch('/sync',{method:'POST',body:JSON.stringify({action:'list'})}).then(r=>r.status)",
      );
      assert.equal(status, 403);
      console.log(
        'Verified installation, WebMCP, durable queued edit, visible title and scope revocation.',
      );
    } finally {
      window.destroy();
    }
  })
  .then(
    () => {
      clearTimeout(timeout);
      app.exit(0);
    },
    (e) => {
      console.error(e);
      clearTimeout(timeout);
      app.exit(1);
    },
  );
