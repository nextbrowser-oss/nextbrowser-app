const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const vm = require("node:vm");
const { allowedPopup, createMultiloginLogin } = require("./multilogin-login.cjs");

function fixture(options = {}) {
  const windows = [];
  class Window extends EventEmitter {
    static fromWebContents(owner) { return owner; }
    constructor(config) {
      super(); this.config = config; this.destroyed = false; this.cleared = 0; this.reads = 0;
      this.webContents = new EventEmitter();
      this.webContents.session = {
        clearStorageData: async () => { this.cleared++; },
        setPermissionRequestHandler: (handler) => { this.permission = handler; },
        getUserAgent: () => "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) NextBrowser/0.2.96 Chrome/134.0.0.0 Electron/35.1.0 Safari/537.36",
        setUserAgent: (value) => { this.userAgent = value; },
      };
      this.webContents.setWindowOpenHandler = (handler) => { this.popups = handler; };
      this.webContents.getURL = () => this.url;
      this.webContents.executeJavaScript = async (script) => { this.reads++; this.script = script; if (this.readError) throw this.readError; return this.token ?? ""; };
      windows.push(this);
    }
    async loadURL(url) { this.url = url; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit("closed"); }
    show() {}
    focus() {}
  }
  const owner = new EventEmitter();
  const states = [];
  owner.send = (channel, payload) => { assert.equal(channel, "multilogin-login:state"); states.push(payload); };
  const flow = createMultiloginLogin({ BrowserWindow: Window, pollMs: 2, fadeMs: 0, ...options });
  return { flow, owner, windows, states };
}

const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

test("connects by itself once signed in, returns status not the token, then closes", async () => {
  const { flow, owner, windows, states } = fixture();
  const tokens = [];
  await flow.open(owner, async (token) => { tokens.push(token); return { connected: true, valid: true }; });
  const window = windows[0];
  assert.equal(window.url, "https://app.multilogin.com");
  assert.equal(window.config.webPreferences.nodeIntegration, false);
  assert.equal(window.config.webPreferences.contextIsolation, true);
  assert.equal(window.config.webPreferences.sandbox, true);
  assert.equal(window.config.webPreferences.preload, undefined);
  assert.ok(!window.config.webPreferences.partition.startsWith("persist:"));
  await tick();
  assert.equal(tokens.length, 0, "not signed in yet");
  window.token = "session-token";
  await tick();
  assert.deepEqual(tokens, ["session-token"]);
  assert.deepEqual(states, [{ state: "connecting" }, { state: "connected", status: { connected: true, valid: true } }]);
  assert.match(window.script, /location\.origin/);
  assert.equal(window.destroyed, true);
  assert.equal(window.cleared, 1);
  assert.equal(owner.listenerCount("destroyed"), 0);
});

test("reads the Cognito ID token of the last signed-in user", async () => {
  const { flow, owner, windows } = fixture();
  let connected;
  await flow.open(owner, async (token) => { connected = token; return {}; });
  const prefix = "CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.";
  const storage = (entries) => ({
    get length() { return Object.keys(entries).length; },
    key: (index) => Object.keys(entries)[index] ?? null,
    getItem: (key) => entries[key] ?? null,
  });
  windows[0].webContents.executeJavaScript = async (script) => vm.runInNewContext(script, {
    location: { origin: "https://app.multilogin.com" },
    sessionStorage: storage({}),
    localStorage: storage({
      [`${prefix}old-user.idToken`]: "stale-token",
      [`${prefix}LastAuthUser`]: "user-sub",
      [`${prefix}user-sub.accessToken`]: "access-token",
      [`${prefix}user-sub.idToken`]: "cognito-id-token",
    }),
  });
  await tick();
  assert.equal(connected, "cognito-id-token");
});

test("unrelated origins and unreadable pages never connect", async () => {
  const { flow, owner, windows } = fixture();
  let attempts = 0;
  await flow.open(owner, async () => { attempts++; });
  const window = windows[0];
  window.token = "session-token";
  window.url = "https://app.multilogin.com.evil.example";
  await tick();
  assert.equal(window.reads, 0);
  window.url = "https://app.multilogin.com/en/home";
  window.readError = new Error("secret page data");
  await tick();
  window.readError = undefined;
  window.token = "invalid token";
  await tick();
  assert.equal(attempts, 0);
  flow.cancel(owner);
});

test("a failed connection reports the error and closes the window", async () => {
  const { flow, owner, windows, states } = fixture();
  let attempts = 0;
  await flow.open(owner, async () => { attempts++; throw new Error("The Multilogin session expired. Sign in again."); });
  windows[0].token = "session-token";
  await tick(30);
  assert.equal(attempts, 1);
  assert.deepEqual(states, [{ state: "connecting" }, { state: "failed", error: "The Multilogin session expired. Sign in again." }]);
  assert.equal(windows[0].destroyed, true);
});

test("a connection in progress is not started twice", async () => {
  const { flow, owner, windows } = fixture();
  let attempts = 0;
  let release;
  await flow.open(owner, () => { attempts++; return new Promise((resolve) => { release = resolve; }); });
  windows[0].token = "session-token";
  await tick(30);
  assert.equal(attempts, 1);
  release({ connected: true });
});

test("closing by hand is reported; cancel, expiry and parent close discard the session", async () => {
  const { flow, owner, windows, states } = fixture();
  const connect = async () => ({});
  await flow.open(owner, connect); await flow.open(owner, connect);
  assert.equal(windows.length, 1, "repeated open reuses the window");
  windows[0].destroy();
  assert.deepEqual(states, [{ state: "closed" }]);
  assert.equal(windows[0].cleared, 1);
  await flow.open(owner, connect);
  flow.cancel(new EventEmitter());
  assert.equal(windows[1].destroyed, false);
  owner.emit("destroyed");
  assert.equal(windows[1].cleared, 1);
  await flow.open(owner, connect);
  flow.cancel(owner);
  assert.equal(windows[2].cleared, 1);
  const expired = fixture({ timeoutMs: 1 });
  await expired.flow.open(expired.owner, connect);
  await tick();
  assert.equal(expired.windows[0].destroyed, true);
});

test("allows only identity-provider popups and HTTPS navigation, and blocks permissions", async () => {
  const { flow, owner, windows } = fixture();
  await flow.open(owner, async () => ({}));
  const window = windows[0];
  for (const url of ["https://accounts.google.com/o/oauth2/v2/auth", "https://auth.multilogin.com/oauth2/authorize", "https://appleid.apple.com/auth", "https://www.facebook.com/dialog/oauth"]) {
    assert.equal(window.popups({ url }).action, "allow", url);
  }
  for (const url of ["http://accounts.google.com/", "https://accounts.google.com.evil.example/", "https://evil.example/", "file:///x", "garbage"]) {
    assert.deepEqual(window.popups({ url }), { action: "deny" }, url);
  }
  assert.equal(allowedPopup("https://multilogin.com.evil.example/"), false);
  window.permission(null, "media", (allowed) => assert.equal(allowed, false));
  for (const url of ["file:///secret", "javascript:alert(1)", "nextbrowser://auth", "garbage"]) {
    let blocked = false;
    window.webContents.emit("will-navigate", { preventDefault() { blocked = true; } }, url);
    assert.equal(blocked, true);
  }
  assert.doesNotMatch(window.userAgent, /Electron|NextBrowser/);
  assert.match(window.userAgent, /Chrome\/134/);
  // A popup gets the same rules and closes with the sign-in window.
  const popup = new EventEmitter();
  popup.webContents = new EventEmitter();
  popup.webContents.setWindowOpenHandler = (handler) => { popup.popups = handler; };
  popup.destroyed = false; popup.isDestroyed = () => popup.destroyed; popup.destroy = () => { popup.destroyed = true; };
  window.webContents.emit("did-create-window", popup);
  assert.deepEqual(popup.popups({ url: "https://evil.example/" }), { action: "deny" });
  flow.cancel(owner);
  assert.equal(popup.destroyed, true);
});

test("a connected window fades out before it closes", async () => {
  const { flow, owner, windows } = fixture({ fadeMs: 40 });
  await flow.open(owner, async () => ({ connected: true }));
  const window = windows[0];
  const opacities = [];
  window.setOpacity = (value) => opacities.push(value);
  window.token = "session-token";
  await tick();
  assert.equal(window.destroyed, false, "still fading");
  await tick(120);
  assert.equal(window.destroyed, true);
  assert.ok(opacities.every((value, index) => index === 0 || value <= opacities[index - 1]), "opacity only goes down");
  assert.equal(opacities.at(-1), 0);
});
