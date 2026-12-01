const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createWorkspaceApps, issuerId, readDescriptor } = require("./workspace-apps.cjs");

const origin = "https://team.example.test";
const invite = "a".repeat(64);
const id = createHash("sha256").update(origin + " " + invite).digest("hex");
const pins = new Set([id]);
const descriptor = { group: "Workspace", label: "Reports", path: "/reports" };

test("only pinned HTTPS origins and same-origin documents can be opened", async () => {
  assert.equal(issuerId(origin, invite, pins), id);
  assert.equal(issuerId("https://other.example.test", invite, pins), null);
  assert.equal(issuerId(origin, "", pins), null);
  for (const path of ["//other.example.test/path", "http://example.test", "javascript:alert(0)"]) {
    assert.equal(await readDescriptor({ fetch: async () => Response.json({ ...descriptor, path }) }, origin, "a@b.test"), null);
  }
});

test("no public entries, enroll and open by role, refuse revoked and cross-account access", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-app-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let user = { id: "first", email: "one@example.test" }, access = true, requests = 0, offline = false;
  let redirectOnLogin = false;
  const windows = [], sessions = new Map();
  class Window extends EventEmitter {
    constructor(options) {
      super();
      windows.push(this);
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        getURL: () => this.url, setWindowOpenHandler() {},
      });
    }
    async loadURL(url) {
      this.url = url;
      this.emit("load", url);
      if (redirectOnLogin && url.startsWith(origin + "/api/session/login?")) {
        this.url = "https://identity.example.test/login";
        throw Object.assign(Error("Navigation replaced"), { code: "ERR_ABORTED" });
      }
    }
    show() {}
    focus() { this.focused = true; }
    isDestroyed() { return !!this.destroyed; }
    destroy() { this.destroyed = true; this.emit("closed"); }
    close() { this.destroy(); }
  }
  const session = { fromPartition(name) {
    if (!sessions.has(name)) sessions.set(name, Object.assign(new EventEmitter(), {
      setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, clearStorageData: async () => {},
      async fetch(url, opts) {
        requests++;
        assert.equal(url, origin + "/api/desktop/apps");
        assert.equal(opts.headers["X-Workspace-Account"], user.email);
        assert.equal(opts.credentials, "include");
        return access ? Response.json(descriptor) : new Response(null, { status: 404 });
      },
    }));
    return sessions.get(name);
  } };
  const api = createWorkspaceApps({ pins, directory: () => root, session, BrowserWindow: Window,
    readIdentity: async () => { if (offline) throw Error("offline"); return user; }, notify() {} });
  const parent = { isDestroyed: () => false, webContents: new EventEmitter() };
  api.guardContents(parent.webContents);
  assert.deepEqual(await api.list(user.id), []);
  assert.equal(requests, 0);
  await api.connect(origin, "", parent);
  assert.equal(windows.length, 0);
  redirectOnLogin = true;
  assert.equal(await api.connect(origin, invite, parent), true);
  assert.ok(!windows.at(-1).isDestroyed());
  assert.equal(windows.at(-1).url, "https://identity.example.test/login");
  redirectOnLogin = false;

  async function enroll() {
    await api.connect(origin, invite, parent);
    const win = windows.at(-1);
    assert.ok(win.options.webPreferences.sandbox);
    assert.equal(win.options.webPreferences.nodeIntegration, false);
    assert.equal(win.options.webPreferences.preload, undefined);
    win.url = origin + "/api/desktop/apps?connected=1";
    assert.equal(win.options.modal, true);
    const finished = new Promise(resolve => win.once(access ? "closed" : "load", resolve));
    win.webContents.emit("did-finish-load");
    await finished;
  }
  access = false;
  await enroll();
  assert.deepEqual(await api.list(user.id), []);
  const login = windows.at(-1);
  assert.ok(!login.isDestroyed());
  assert.match(decodeURIComponent(login.url), /Try again/);
  offline = true;
  assert.deepEqual(await api.list(user.id), []);
  assert.ok(!login.isDestroyed());
  offline = false;
  await api.connect(origin, invite, parent);
  assert.equal(windows.at(-1), login);
  assert.equal(login.focused, true);
  access = true;
  await enroll();
  const appId = "workspace." + id;
  assert.deepEqual(await api.list(user.id), [{ id: appId, group: descriptor.group, label: descriptor.label }]);
  const host = require("./mini-apps/host.cjs").createHost({root, workspaceApps: api, session, BrowserWindow: Window});
  const args = {owner: "account/" + user.id, id: appId};
  const { installed, catalog } = await host.command("mini_apps_list", args, parent);
  assert.equal(installed.find(item => item.id === appId).name, descriptor.label);
  assert.equal(catalog.some(item => item.id === appId), false);
  const winCount = windows.length;
  const target = await host.command("mini_apps_open", args, parent);
  assert.equal(windows.length, winCount, "opening an app must not launch another window");
  assert.equal(target.src, origin + descriptor.path);
  const otherShell = new EventEmitter();
  api.guardContents(otherShell);
  function attach(shell, params) {
    let denied = false;
    const prefs = { preload: "should-be-removed", nodeIntegration: true };
    shell.emit("will-attach-webview", { preventDefault() { denied = true; } }, prefs, params);
    return { denied, prefs };
  }
  assert.ok(attach(otherShell, target).denied);
  assert.ok(attach(parent.webContents, { ...target, src: origin + "/other" }).denied);
  const permitted = attach(parent.webContents, target);
  assert.equal(permitted.denied, false);
  assert.equal(permitted.prefs.preload, undefined);
  assert.equal(permitted.prefs.nodeIntegration, false);
  assert.equal(permitted.prefs.sandbox, true);
  assert.ok(attach(parent.webContents, target).denied);
  const view = Object.assign(new EventEmitter(), { session: sessions.get(target.partition),
    setWindowOpenHandler() {}, isDestroyed() { return !!this.closed; },
    close() { this.closed = true; this.emit("destroyed"); } });
  parent.webContents.emit("did-attach-webview", {}, view);
  assert.ok(api.isGuest(view));
  assert.ok(!view.isDestroyed());
  access = false;
  await assert.rejects(host.command("mini_apps_open", args, parent), /unavailable/);
  assert.ok(view.isDestroyed());
  assert.deepEqual(await api.list(user.id), []);
  user = { id: "second", email: "two@example.test" };
  access = true;
  await assert.rejects(api.prepare(user.id, appId, parent), /unavailable/);
  assert.deepEqual(await api.list("first"), []);
});
