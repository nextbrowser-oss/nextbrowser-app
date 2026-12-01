const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Pins authenticate the issuer of an enrollment link. The issuer independently
// authorizes each request. Neither a link nor a saved enrollment grants access.
const issuerPins = new Set([
  "ca29c81e5965340c09f125ba28f9379f2eb21e4efec0b3a6085f8cc34efb8734",
  "fef40dbd4a159e2796318b128dece3f1e21503bf5e297e55da14690e66b334e6",
]);
const hash = text => createHash("sha256").update(text).digest("hex");
const partitionPrefix = "persist:workspace-app-";
function issuerId(origin, invite, pins) {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || !/^[a-f0-9]{64}$/.test(invite)) return null;
    const id = hash(origin + " " + invite);
    return pins.has(id) ? id : null;
  } catch { return null; }
}

async function readDescriptor(browserSession, origin, email) {
  try {
    const response = await browserSession.fetch(origin + "/api/desktop/apps", {
      credentials: "include", cache: "no-store", redirect: "error",
      headers: { Accept: "application/json", "X-Workspace-Account": email },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 200 || !response.headers.get("content-type")?.includes("application/json")) return null;
    const { group, label, path } = await response.json();
    if (![group, label].every(value => typeof value === "string" && value.trim() && value.length <= 80) ||
        typeof path !== "string" || !path.startsWith("/")) return null;
    const url = new URL(path, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    return { group, label, url: url.href };
  } catch { return null; }
}

function createWorkspaceApps({ directory, pins = issuerPins, readIdentity, session, BrowserWindow, notify }) {
  let account;
  let generation = 0;
  const entries = new Map();
  const guests = new WeakSet();
  const privateSessions = new WeakSet();
  const pendingLists = new Map();

  function closeViews(entry) {
    entry.authorized = false;
    entry.leases.clear();
    for (const view of entry.views) if (!view.isDestroyed()) view.close({ waitForBeforeUnload: false });
  }

  function reset() {
    generation++;
    account = undefined;
    for (const entry of entries.values()) {
      closeViews(entry);
      entry.window?.destroy();
      void entry.session.clearStorageData().catch(() => {});
    }
    entries.clear();
    pendingLists.clear();
  }

  async function identity() {
    const before = generation;
    let user;
    try { user = await readIdentity(); }
    catch {
      // A network outage must close protected content, but leave an unfinished login intact.
      if (generation === before) {
        for (const entry of entries.values()) {
          closeViews(entry);
        }
      }
      return null;
    }
    if (generation !== before) return null;
    if (!user || (account && (account.id !== user.id || account.email !== user.email))) reset();
    account = user;
    return user;
  }

  function entryFor(origin, id, owner) {
    if (!entries.has(origin)) {
      const partition = partitionPrefix + hash(owner + id);
      const isolated = session.fromPartition(partition, { cache: false });
      privateSessions.add(isolated);
      isolated.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
      isolated.setPermissionCheckHandler(() => false);
      isolated.on("will-download", event => event.preventDefault());
      entries.set(origin, { session: isolated, partition, origin, views: new Set(), leases: new Map() });
    }
    return entries.get(origin);
  }

  function fileFor(owner, id) { return path.join(directory(), hash(owner), id + ".json"); }
  function enrollments(owner) {
    if (!owner || typeof owner !== "string" || owner.length > 256) return [];
    const saved = [];
    for (const id of pins) {
      try {
        const { origin, invite } = JSON.parse(fs.readFileSync(fileFor(owner, id), "utf8"));
        if (issuerId(origin, invite, pins) === id) saved.push({ origin, id });
      } catch { /* No enrollment for this account, or an incomplete file. */ }
    }
    return saved;
  }

  async function check(origin, user) {
    const entry = entries.get(origin);
    if (!entry) return null;
    const descriptor = await readDescriptor(entry.session, origin, user.email);
    if (entries.get(origin) !== entry || account?.id !== user.id) return null;
    if (!descriptor) closeViews(entry);
    else entry.authorized = true;
    const signature = JSON.stringify(descriptor);
    const changed = entry.signature !== undefined && entry.signature !== signature;
    entry.signature = signature;
    if (changed) notify();
    return descriptor;
  }

  function openLogin(entry, parent, origin, url, onConnected) {
    if (entry.window && !entry.window.isDestroyed()) {
      entry.window.show();
      entry.window.focus();
      return true;
    }
    const win = new BrowserWindow({
      parent, modal: true, width: 1120, height: 800, autoHideMenuBar: true,
      webPreferences: { session: entry.session, sandbox: true, contextIsolation: true,
        nodeIntegration: false, webviewTag: false, devTools: false },
    });
    entry.window = win;
    const contents = win.webContents;
    guests.add(contents);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    const allowNavigation = (event, target) => {
      try {
        const dest = new URL(event.url ?? target);
        if (dest.protocol === "https:" && !dest.username && !dest.password &&
            (dest.origin !== origin || dest.pathname.startsWith("/api/session/") ||
              dest.pathname === "/api/desktop/apps")) return;
      } catch { /* Reject invalid URLs. */ }
      event.preventDefault();
    };
    contents.on("will-navigate", allowNavigation);
    contents.on("will-redirect", allowNavigation);
    contents.on("did-finish-load", () => {
      if (contents.getURL() === origin + "/api/desktop/apps?connected=1") {
        void onConnected().then(connected => {
          if (!win.isDestroyed() && connected) win.close();
          else if (!win.isDestroyed()) showConnectionError();
        }).catch(() => { if (!win.isDestroyed()) showConnectionError(); });
      }
    });
    win.once("closed", () => {
      if (entry.window === win) {
        entry.window = undefined;
        notify();
      }
    });
    function showConnectionError() {
      const retry = origin + "/api/session/login?next=%2Fapi%2Fdesktop%2Fapps%3Fconnected%3D1";
      const html = '<meta charset="utf-8"><title>Connection incomplete</title><h2>Connection incomplete</h2>' +
        '<p>Sign in with the same work account you use in Nextbrowser and check that it can open this app.</p>' +
        '<a href="' + retry + '">Try again</a>';
      void win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).catch(() => {});
    }
    return win.loadURL(url).then(() => true, error => {
      if (win.isDestroyed()) return false;
      if (error?.code === "ERR_ABORTED" || error?.errno === -3) return true;
      showConnectionError();
      return false;
    });
  }

  async function connect(origin, invite, parent) {
    const id = issuerId(origin, invite, pins);
    if (!id || !parent) return;
    const user = await identity();
    if (!user || parent.isDestroyed()) return;
    const entry = entryFor(origin, id, user.id);
    return openLogin(entry, parent, origin,
      origin + "/api/session/login?next=%2Fapi%2Fdesktop%2Fapps%3Fconnected%3D1", async () => {
        const current = await identity();
        if (current?.id !== user.id || !await check(origin, current)) return false;
        const filename = fileFor(user.id, id);
        fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
        fs.writeFileSync(filename, JSON.stringify({ origin, invite }), { mode: 0o600 });
        return true;
      });
  }

  async function readList(owner) {
    const saved = enrollments(owner);
    if (!saved.length && !entries.size) return [];
    const user = await identity();
    if (!user || user.id !== owner) return [];
    const items = await Promise.all(saved.map(async ({ origin, id }) => {
      entryFor(origin, id, user.id);
      const item = await check(origin, user);
      return item && { id: "workspace." + id, group: item.group, label: item.label };
    }));
    return items.filter(Boolean);
  }

  function list(owner) {
    if (pendingLists.has(owner)) return pendingLists.get(owner);
    const request = readList(owner).finally(() => {
      if (pendingLists.get(owner) === request) pendingLists.delete(owner);
    });
    pendingLists.set(owner, request);
    return request;
  }

  async function prepare(owner, id, parent) {
    const user = await identity();
    const enrollment = user && user.id === owner && enrollments(owner).find(source => "workspace." + source.id === id);
    if (!enrollment) throw Error("This mini app is unavailable.");
    const entry = entryFor(enrollment.origin, enrollment.id, owner);
    const item = await check(enrollment.origin, user);
    if (!item || parent.isDestroyed() || entries.get(enrollment.origin) !== entry) throw Error("This mini app is unavailable.");
    const shell = parent.webContents;
    const previous = entry.leases.get(shell);
    const count = previous?.url === item.url && previous.until > Date.now() ? previous.count + 1 : 1;
    entry.leases.set(shell, { url: item.url, until: Date.now() + 15000, count });
    return { src: item.url, partition: entry.partition };
  }

  // Gate this partition on every embedder, including non-desktop windows.
  // Only the shell that requested an authorized mini app can attach its guest.
  function guardContents(shell) {
    const attaching = new Map();
    shell.on("will-attach-webview", (event, prefs, params) => {
      if (!params.partition?.startsWith(partitionPrefix)) return;
      const entry = [...entries.values()].find(item => item.partition === params.partition);
      const lease = entry?.leases.get(shell);
      if (!lease || lease.until <= Date.now() || lease.url !== params.src) { event.preventDefault(); return; }
      if (--lease.count === 0) entry.leases.delete(shell);
      attaching.set(entry.session, entry);
      delete prefs.preload;
      Object.assign(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false,
        nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, webSecurity: true,
        webviewTag: false, devTools: false, allowRunningInsecureContent: false,
        navigateOnDragDrop: false, disableDialogs: true, plugins: false });
    });
    shell.on("did-attach-webview", (_event, view) => {
      if (!privateSessions.has(view.session)) return;
      const entry = attaching.get(view.session);
      if (!entry?.authorized || entries.get(entry.origin) !== entry) { view.close(); return; }
      entry.views.add(view);
      guests.add(view);
      view.setWindowOpenHandler(() => ({ action: "deny" }));
      const guard = (event, url) => {
        try { if (new URL(event.url ?? url).origin === entry.origin) return; } catch {}
        event.preventDefault();
      };
      view.on("will-navigate", guard);
      view.on("will-redirect", guard);
      view.on("will-attach-webview", event => event.preventDefault());
      const verify = async () => {
        const user = await identity();
        if (user && !view.isDestroyed()) await check(entry.origin, user);
      };
      view.on("focus", verify);
      const timer = setInterval(verify, 60000);
      timer.unref?.();
      view.once("destroyed", () => { clearInterval(timer); entry.views.delete(view); });
    });
    shell.once("destroyed", () => { for (const entry of entries.values()) entry.leases.delete(shell); });
  }
  return { connect, list, prepare, guardContents, reset, isGuest: contents => guests.has(contents) || privateSessions.has(contents.session) };
}

module.exports = { issuerId, readDescriptor, createWorkspaceApps };
