// Offline native renderer host for the session-tabs UI test. It cannot open
// external links or contact the user's account and is never packaged with the app.
const { app, BrowserWindow, session } = require('electron');
const origin = new URL(process.env.NB_TABS_TEST_ORIGIN);
if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1') throw new Error('Expected the loopback test server');
let window;
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    const u = new URL(details.url);
    const local = u.origin === origin.origin || (u.protocol === 'ws:' && u.host === origin.host);
    done({ cancel: !local && !['about:', 'data:', 'blob:'].includes(u.protocol) });
  });
  window = new BrowserWindow({ show: false, width: 1536, height: 920, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== 'about:blank' && new URL(url).origin !== origin.origin) event.preventDefault();
  });
  await window.loadURL('about:blank');
}).catch(error => { console.error(error.message); app.exit(1); });
app.on('window-all-closed', () => app.quit());
