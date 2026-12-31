const { randomUUID } = require("node:crypto");
const { userError } = require("./user-error.cjs");
const { normalizeBearerToken } = require("./multilogin-credential.cjs");

const ORIGIN = "https://app.multilogin.com";
// Read only the Multilogin session's bearer, only in the Multilogin origin.
// Never return it to the Nextbrowser renderer or inspect another app's files.
// app.multilogin.com keeps its session in AWS Amplify's Cognito keys
// (localStorage, or sessionStorage without "remember me") and calls the API
// with the ID token of the last signed-in user.
const READ_TOKEN = `(() => {
  if (location.origin !== ${JSON.stringify(ORIGIN)}) return "";
  for (const storage of [sessionStorage, localStorage]) {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index) || "";
      if (!key.startsWith("CognitoIdentityServiceProvider.") || !key.endsWith(".LastAuthUser")) continue;
      const user = storage.getItem(key);
      const token = user && storage.getItem(key.slice(0, -"LastAuthUser".length) + user + ".idToken");
      if (token) return token;
    }
  }
  return "";
})()`;

// Google, Apple and Facebook sign-in open in a popup through Multilogin's
// Cognito domain. Only these HTTPS hosts may open one.
const POPUP_HOSTS = [
  /(^|\.)multilogin\.com$/,
  /^accounts\.google\.com$/,
  /^appleid\.apple\.com$/,
  /(^|\.)facebook\.com$/,
];

function allowedPopup(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && POPUP_HOSTS.some((host) => host.test(parsed.hostname));
  } catch {
    return false;
  }
}

// Sent to the window that opened sign-in: connecting, connected (with the
// status), failed (with the message) or closed (closed without connecting).
const STATE_CHANNEL = "multilogin-login:state";

// Fades the window out so a finished sign-in does not vanish abruptly.
// setOpacity does nothing on Linux; the window closes after the same pause.
function fadeOutAndDestroy(window, durationMs) {
  if (window.isDestroyed()) return;
  if (typeof window.setOpacity !== "function" || durationMs <= 0) return window.destroy();
  const started = Date.now();
  const timer = setInterval(() => {
    if (window.isDestroyed()) return clearInterval(timer);
    const progress = Math.min(1, (Date.now() - started) / durationMs);
    window.setOpacity((1 - progress) ** 3);
    if (progress === 1) { clearInterval(timer); window.destroy(); }
  }, 16);
}

function createMultiloginLogin({ BrowserWindow, timeoutMs = 10 * 60_000, pollMs = 1000, fadeMs = 260 }) {
  let pending;
  function notify(entry, payload) {
    try { if (!entry.owner.isDestroyed?.()) entry.owner.send?.(STATE_CHANNEL, payload); } catch {}
  }
  function dispose(entry, { closed = false, fade = false } = {}) {
    if (!entry || entry.disposed) return;
    entry.disposed = true;
    if (pending === entry) pending = undefined;
    clearTimeout(entry.timer);
    clearInterval(entry.poll);
    if (closed) notify(entry, { state: "closed" });
    entry.owner.removeListener("destroyed", entry.onOwnerClosed);
    for (const popup of entry.popups) if (!popup.isDestroyed()) popup.destroy();
    if (fade) fadeOutAndDestroy(entry.window, fadeMs);
    else if (!entry.window.isDestroyed()) entry.window.destroy();
    void entry.session.clearStorageData().catch(() => {});
  }
  // Connects as soon as the page holds a session; until then (signing in, a
  // page mid-navigation) there is nothing to do yet.
  async function watch(entry, connect) {
    if (entry.disposed || entry.connecting) return;
    let token;
    try {
      if (new URL(entry.window.webContents.getURL()).origin !== ORIGIN) return;
      token = normalizeBearerToken(await entry.window.webContents.executeJavaScript(READ_TOKEN));
    } catch { return; }
    if (entry.disposed || entry.connecting) return;
    entry.connecting = true;
    notify(entry, { state: "connecting" });
    try {
      const status = await connect(token);
      notify(entry, { state: "connected", status });
      dispose(entry, { fade: true });
    } catch (error) {
      notify(entry, { state: "failed", error: error?.message || String(error) });
      dispose(entry);
    }
  }
  return {
    async open(owner, connect) {
      if (pending?.owner === owner && !pending.window.isDestroyed()) {
        pending.window.show();
        pending.window.focus();
        return;
      }
      dispose(pending);
      const window = new BrowserWindow({
        parent: BrowserWindow.fromWebContents(owner),
        title: "Multilogin — sign in to connect Nextbrowser",
        width: 1100, height: 800, autoHideMenuBar: true,
        webPreferences: { partition: `multilogin-connect-${randomUUID()}`, nodeIntegration: false, contextIsolation: true, sandbox: true },
      });
      const entry = { window, owner, session: window.webContents.session, popups: new Set() };
      entry.onOwnerClosed = () => dispose(entry);
      owner.once("destroyed", entry.onOwnerClosed);
      pending = entry;
      entry.timer = setTimeout(() => dispose(entry), timeoutMs);
      entry.timer.unref?.();
      // Google refuses sign-in in a user agent that names an embedded framework.
      const userAgent = entry.session.getUserAgent?.().replace(/\s(?:Electron|nextbrowser[\w-]*)\/\S+/gi, "");
      if (userAgent) entry.session.setUserAgent(userAgent);
      // The temporary sign-in surface has no Nextbrowser preload or IPC bridge.
      // Popups inherit its sandboxed webPreferences and temporary session.
      const guard = (contents) => {
        contents.setWindowOpenHandler(({ url }) => (allowedPopup(url)
          ? { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, width: 520, height: 720 } }
          : { action: "deny" }));
        contents.on("will-navigate", (event, url) => {
          try { if (new URL(url).protocol === "https:") return; } catch {}
          event.preventDefault();
        });
        contents.on("did-create-window", (popup) => {
          entry.popups.add(popup);
          popup.once("closed", () => entry.popups.delete(popup));
          guard(popup.webContents);
        });
      };
      entry.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      guard(window.webContents);
      window.once("closed", () => dispose(entry, { closed: true }));
      entry.poll = setInterval(() => { void watch(entry, connect); }, pollMs);
      entry.poll.unref?.();
      try { await window.loadURL(ORIGIN); }
      catch { dispose(entry); throw userError("Couldn't open Multilogin sign-in. Try again or connect with a token below."); }
    },
    cancel(owner) {
      if (pending?.owner === owner) dispose(pending);
    },
  };
}

module.exports = { allowedPopup, createMultiloginLogin };
