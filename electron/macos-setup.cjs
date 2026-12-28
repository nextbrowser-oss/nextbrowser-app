const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFile, spawn } = require("node:child_process");
const run = require("node:util").promisify(execFile);
const { randomUUID } = require("node:crypto");
const { MULTILOGIN_DOWNLOAD_URL } = require("./multilogin-app.cjs");

const installerName = "Install Nextbrowser.app";
const appName = "NextBrowser.app";
const preferencesFile = "macos-setup.json";
const browserNames = ["clawbrowser", "camoufox", "dasbrowser"];
const choices = ["From a friend", "I work on this product", "X (Twitter)", "Discord"];

function bundleFor(executable) {
  return path.resolve(path.dirname(executable), "../..");
}

async function writePrivateJSON(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600 });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

async function readJSON(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return {}; throw error; }
}

async function signature(bundle) {
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  const { stderr } = await run("/usr/bin/codesign", ["-dv", "--verbose=4", bundle]);
  const hash = /^CDHash=([a-f0-9]+)$/mi.exec(stderr)?.[1];
  if (!hash) throw Error("Application installation failed.");
  return hash;
}

async function bundleIdentifier(bundle) {
  const { stdout } = await run("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", path.join(bundle, "Contents", "Info.plist")]);
  return stdout.trim();
}

// Whether a process runs from inside this bundle (the app or one of its helpers).
async function bundleRunning(bundle) {
  const prefix = path.join(bundle, "Contents") + path.sep;
  try {
    await run("/usr/bin/pgrep", ["-f", "^" + prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")]);
    return true;
  } catch (error) {
    if (error?.code === 1) return false;
    throw error;
  }
}

// Copies the app into folder as name. A different app under that name is
// refused; an older copy of this same app (same bundle id) is replaced, so
// opening a newer installer updates the installed app.
async function installBundle(source, folder, name = appName, { isRunning = bundleRunning } = {}) {
  const parent = await fs.realpath(folder);
  const target = path.join(parent, name);
  const sourceHash = await signature(source);
  const existing = await fs.lstat(target).catch(error => { if (error.code !== "ENOENT") throw error; });
  let replace = false;
  if (existing) {
    if (existing.isDirectory() && (await signature(target).catch(() => null)) === sourceHash) return target;
    const same = existing.isDirectory() && !existing.isSymbolicLink() &&
      (await bundleIdentifier(target).catch(() => null)) === await bundleIdentifier(source);
    if (!same) throw Error("Choose an empty installation folder.");
    if (await isRunning(target)) throw Error("Quit Nextbrowser and retry.");
    replace = true;
  }
  if (parent === source || parent.startsWith(source + path.sep)) throw Error("Choose an empty installation folder.");
  const stage = await fs.mkdtemp(path.join(parent, ".nextbrowser-install-"));
  try {
    const copy = path.join(stage, name);
    await run("/usr/bin/ditto", [source, copy]);
    if (await signature(copy) !== sourceHash) throw Error("Application installation failed.");
    const previous = path.join(stage, "previous.app");
    if (replace) await fs.rename(target, previous);
    try {
      await fs.rename(copy, target);
    } catch (error) {
      if (replace) await fs.rename(previous, target).catch(() => undefined);
      throw error;
    }
    return target;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

// Download status of the current install step for the page: phase, bytes and
// speed over the last few seconds. read(step) returns the step's live progress
// ({ phase, receivedBytes, totalBytes }) or nothing. A drop in receivedBytes
// means the step started its next file.
function createDownloadMeter(read, now = Date.now) {
  let step, samples = [], speed, movedAt = 0, last;
  return function snapshot(name) {
    const t = now();
    if (name !== step) { step = name; samples = []; speed = undefined; movedAt = t; last = undefined; }
    let progress;
    try { progress = read(name) || {}; } catch { progress = {}; }
    const phase = typeof progress.phase === "string" ? progress.phase : "";
    const received = Number.isSafeInteger(progress.receivedBytes) && progress.receivedBytes >= 0 ? progress.receivedBytes : undefined;
    const totalBytes = Number.isSafeInteger(progress.totalBytes) && progress.totalBytes > 0 ? progress.totalBytes : undefined;
    if (received === undefined || (last !== undefined && received < last)) { samples = []; speed = undefined; movedAt = t; }
    if (received !== undefined) {
      if (received !== last) movedAt = t;
      samples.push([t, received]);
      while (samples.length > 2 && t - samples[0][0] > 4000) samples.shift();
      const [t0, r0] = samples[0];
      if (t - t0 >= 500) speed = Math.round((received - r0) / ((t - t0) / 1000));
    }
    last = received;
    return { step: name, phase, receivedBytes: received, totalBytes, bytesPerSecond: speed,
      stalled: received !== undefined && t - movedAt >= 5000 };
  };
}

// The mounted disk image this bundle runs from, or null (a folder or a real drive).
async function diskImageVolume(bundle, runner = run) {
  const parts = path.resolve(bundle).split(path.sep);
  if (parts[1] !== "Volumes" || !parts[2]) return null;
  const volume = path.join("/", "Volumes", parts[2]);
  const { stdout } = await runner("/usr/bin/hdiutil", ["info", "-plist"]);
  const mounted = [...stdout.matchAll(/<key>mount-point<\/key>\s*<string>([^<]*)<\/string>/g)]
    .map(match => match[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  return mounted.includes(volume) ? volume : null;
}

// Ejects the installer's disk image once this process has exited, which also
// closes its Finder window. The app and its helpers run from the image, so a
// detached shell waits for the exit and retries while helpers finish.
function ejectAfterExit(volume, pid = process.pid, spawner = spawn) {
  if (!volume) return;
  const script = 'while kill -0 "$1" 2>/dev/null; do sleep 0.3; done; ' +
    'for i in 1 2 3 4 5; do /usr/bin/hdiutil detach "$2" -quiet && exit 0; sleep 1; done';
  spawner("/bin/sh", ["-c", script, "nextbrowser-eject", String(pid), volume], { detached: true, stdio: "ignore" }).unref();
}

function surveyAnswer(source, detail) {
  if (choices.includes(source)) return source;
  if (source === "Other" && typeof detail === "string" && detail.trim() && detail.trim().length <= 200 && !/\p{Cc}/u.test(detail)) {
    return "Other: " + detail.trim();
  }
  throw Error("Enter your source");
}

async function openMacSetup({ app, BrowserWindow, ipcMain, dialog, shell, userData, bundle, api, saveKey, installBrowser, testBrowser, setConsent,
  copyApp = installBundle, arch = process.arch, progress = () => undefined, componentSizes = async () => ({}), cancelInstall = () => {},
  executableName = path.basename(process.execPath), installName = appName, findVolume = diskImageVolume, eject = ejectAfterExit }) {
  const stateFile = path.join(userData, preferencesFile);
  const saved = await readJSON(stateFile);
  const localBrowsers = arch === "arm64";
  let directory = "/Applications";
  try { await fs.access(directory, require("node:fs").constants.W_OK); }
  catch { directory = path.join(os.homedir(), "Applications"); }
  if (saved.pending && typeof saved.target === "string") directory = path.dirname(saved.target);
  const previous = Array.isArray(saved.runtimes) ? saved.runtimes.filter(id => browserNames.includes(id)) : [];
  const state = { phase: "account", directory, localBrowsers, runtimes: localBrowsers ? [...new Set(["clawbrowser", ...previous])] : [],
    checks: [], current: "", error: "", waiting: false, testing: false, language: app.getLocale(), diagnostics: saved.diagnostics !== false,
    download: null, sizes: {}, stopping: false, results: {} };
  const meter = createDownloadMeter(progress);
  // Download sizes for the component list; the page waits for them with "sizes".
  const sizes = localBrowsers ? Promise.resolve().then(componentSizes).then(result => { state.sizes = result || {}; }, () => undefined) : Promise.resolve();
  const stopped = Error("Installation stopped");
  let stopRequested = false;
  const checkStop = () => { if (stopRequested) throw stopped; };
  let pairing, key, target, busy = false, nextPoll = 0;
  const win = new BrowserWindow({ title: "Nextbrowser Setup", width: 734, height: 550, minWidth: 620, minHeight: 510,
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 20 }, backgroundColor: "#09090a", webPreferences: {
      preload: path.join(__dirname, "macos-setup-preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const page = path.join(app.getAppPath(), "dist", "setup.html");
  const pageURL = require("node:url").pathToFileURL(page).href;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.on("close", event => { if (state.phase === "install" || state.phase === "saving") event.preventDefault(); });
  // Found up front: the eject must be scheduled synchronously just before quitting.
  let volume = null;
  void Promise.resolve().then(() => findVolume(bundle)).then(found => { volume = found; }, () => undefined);
  let ejected = false;
  const ejectInstaller = () => {
    if (ejected) return;
    ejected = true;
    try { eject(volume); } catch { /* The image stays mounted. */ }
  };
  win.once("closed", () => {
    ipcMain.removeHandler("mac-setup");
    if (state.phase === "done") ejectInstaller();
    app.quit();
  });

  async function install(options) {
    if (!Array.isArray(options.runtimes) || !options.runtimes.every(id => browserNames.includes(id)) ||
        typeof options.diagnostics !== "boolean") throw Error("Invalid setup options");
    state.runtimes = localBrowsers ? [...new Set(["clawbrowser", ...options.runtimes])] : [];
    state.phase = "install";
    state.error = "";
    state.checks = [];
    state.current = "app";
    stopRequested = false;
    state.stopping = false;
    state.results = {};
    try {
      if (state.directory === path.join(os.homedir(), "Applications")) await fs.mkdir(state.directory, { recursive: true });
      target = await copyApp(bundle, state.directory, installName);
      checkStop();
      state.diagnostics = options.diagnostics;
      await writePrivateJSON(stateFile, { pending: true, target, diagnostics: state.diagnostics, runtimes: state.runtimes });
      setConsent(state.diagnostics);
      state.current = "account";
      await saveKey(key);
      for (const id of state.runtimes) {
        checkStop();
        state.current = id;
        state.testing = false;
        // "installed", "updated" or "existing" (already present and current).
        state.results[id] = (await installBrowser(id)) || "installed";
        state.testing = true;
        checkStop();
        await testBrowser(id);
        state.checks.push(id);
      }
      checkStop();
      // Every browser shows its result; Continue opens the survey.
      state.phase = "installed";
    } catch (error) {
      // Back: return to the options. The app copy and finished browsers are kept.
      state.error = stopRequested ? "" : ["Choose an empty installation folder.", "Quit Nextbrowser and retry."].includes(error.message) ? error.message :
        state.current === "account" ? "Could not save your Nextbrowser sign-in. Check your connection and retry." :
        state.current === "app" ? "Application installation failed." : "Could not open the test page";
      state.phase = "options";
    } finally {
      state.download = null;
      state.stopping = false;
      stopRequested = false;
    }
  }

  async function act(action, value = {}) {
    if (action === "sizes") {
      await sizes;
      return state;
    }
    // Runs beside the busy install: stop after the current step, then show the options.
    if (action === "back") {
      if (state.phase === "install" && !stopRequested) {
        stopRequested = true;
        state.stopping = true;
        try { cancelInstall(state.current); } catch { /* The loop still stops after this step. */ }
      }
      return state;
    }
    if (action === "state") {
      if (state.phase === "install") state.download = meter(state.current);
      return state;
    }
    if (busy) return state;
    busy = true;
    state.error = "";
    try {
      if (action === "help") {
        await shell.openExternal(value === "email" ? "mailto:support@nextbrowser.com" : "https://discord.com/invite/gHXEvkGXnz");
      } else if (action === "downloadMultilogin" && state.phase === "options") {
        await shell.openExternal(MULTILOGIN_DOWNLOAD_URL);
      } else if (action === "signIn" && state.phase === "account") {
        if (!pairing || Date.parse(pairing.expires_at) <= Date.now()) {
          pairing = await api("/v1/pairing-requests/browser", { method: "POST", body: JSON.stringify({
            display_name: "Nextbrowser Desktop", runtime_name: "nextbrowser-desktop", platform: "darwin",
            version: app.getVersion(), metadata: { app: "Nextbrowser" } }) });
        }
        const url = new URL(pairing.verification_url);
        if (url.protocol !== "https:" || url.username || url.password || !pairing.pairing_id || !pairing.poll_token ||
            !(Date.parse(pairing.expires_at) > Date.now())) throw Error("Invalid pairing");
        const login = new URL("/api/session/login", url.origin);
        login.searchParams.set("next", url.pathname + url.search);
        await shell.openExternal(login.href);
        state.waiting = true;
      } else if (action === "poll" && state.waiting && pairing && Date.now() >= nextPoll) {
        if (Date.parse(pairing.expires_at) <= Date.now()) throw Error("Sign-in expired. Start again.");
        nextPoll = Date.now() + Math.min(30000, Math.max(1000, Number(pairing.poll_after_ms) || 2000));
        const reply = await api("/v1/pairing-requests/" + encodeURIComponent(pairing.pairing_id) + "?poll_token=" + encodeURIComponent(pairing.poll_token));
        if (reply.pairing_id !== pairing.pairing_id) throw Error("Invalid pairing");
        if (["completed", "approved"].includes(reply.status) && typeof reply.api_key === "string" && reply.api_key.trim()) {
          key = reply.api_key; pairing = null; state.waiting = false; state.phase = "options";
        } else if (!["pending", "approved"].includes(reply.status)) throw Error("Invalid pairing");
      } else if (action === "folder" && state.phase === "options") {
        const selected = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"], defaultPath: state.directory });
        if (!selected.canceled && selected.filePaths.length) state.directory = selected.filePaths[0];
      } else if (action === "install" && state.phase === "options" && key) {
        await install(value);
      } else if (action === "continue" && state.phase === "installed") {
        state.phase = "survey";
      } else if (action === "survey" && state.phase === "survey" && key) {
        state.phase = "saving";
        await api("/v1/installer-survey", { method: "PUT", headers: { Authorization: "Bearer " + key },
          body: JSON.stringify({ discovery_source: surveyAnswer(value.source, value.detail) }) });
        await writePrivateJSON(stateFile, { pending: false, target, diagnostics: state.diagnostics, runtimes: state.runtimes });
        key = null; state.phase = "done";
      } else if (action === "open" && state.phase === "done") {
        // The installed copy has this bundle's executable name ("NextBrowser DEV" in DEV builds).
        app.relaunch({ execPath: path.join(target, "Contents", "MacOS", executableName), args: [] });
        ejectInstaller();
        app.quit();
      }
    } catch (error) {
      if (action === "signIn" || action === "poll") {
        pairing = null; state.waiting = false;
        state.error = error.message === "Sign-in expired. Start again." ? error.message : "Could not confirm sign-in. Check your connection and try again.";
      } else if (action === "survey") { state.phase = "survey"; state.error = "Could not save your answer. Please try again."; }
      else state.error = "Setup needs attention";
    } finally { busy = false; }
    return state;
  }
  ipcMain.handle("mac-setup", (event, action, value) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== pageURL) throw Error("Unknown setup window");
    return act(action, value);
  });
  await win.loadFile(page);
}
module.exports = { installerName, appName, preferencesFile, bundleFor, writePrivateJSON, readJSON, installBundle, surveyAnswer, openMacSetup, createDownloadMeter, bundleRunning, diskImageVolume, ejectAfterExit };
