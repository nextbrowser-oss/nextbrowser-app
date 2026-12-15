const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");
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

async function installBundle(source, folder) {
  const parent = await fs.realpath(folder);
  const target = path.join(parent, appName);
  const sourceHash = await signature(source);
  const existing = await fs.lstat(target).catch(error => { if (error.code !== "ENOENT") throw error; });
  if (existing) {
    if (existing.isDirectory() && (await signature(target).catch(() => null)) === sourceHash) return target;
    throw Error("Choose an empty installation folder.");
  }
  if (parent === source || parent.startsWith(source + path.sep)) throw Error("Choose an empty installation folder.");
  const stage = await fs.mkdtemp(path.join(parent, ".nextbrowser-install-"));
  try {
    const copy = path.join(stage, appName);
    await run("/usr/bin/ditto", [source, copy]);
    if (await signature(copy) !== sourceHash) throw Error("Application installation failed.");
    await fs.rename(copy, target);
    return target;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

function surveyAnswer(source, detail) {
  if (choices.includes(source)) return source;
  if (source === "Other" && typeof detail === "string" && detail.trim() && detail.trim().length <= 200 && !/\p{Cc}/u.test(detail)) {
    return "Other: " + detail.trim();
  }
  throw Error("Enter your source");
}

async function openMacSetup({ app, BrowserWindow, ipcMain, dialog, shell, userData, bundle, api, saveKey, installBrowser, testBrowser, setConsent,
  copyApp = installBundle, arch = process.arch }) {
  const stateFile = path.join(userData, preferencesFile);
  const saved = await readJSON(stateFile);
  const localBrowsers = arch === "arm64";
  let directory = "/Applications";
  try { await fs.access(directory, require("node:fs").constants.W_OK); }
  catch { directory = path.join(os.homedir(), "Applications"); }
  if (saved.pending && typeof saved.target === "string") directory = path.dirname(saved.target);
  const previous = Array.isArray(saved.runtimes) ? saved.runtimes.filter(id => browserNames.includes(id)) : [];
  const state = { phase: "account", directory, localBrowsers, runtimes: localBrowsers ? [...new Set(["clawbrowser", ...previous])] : [],
    checks: [], current: "", error: "", waiting: false, testing: false, language: app.getLocale(), diagnostics: saved.diagnostics !== false };
  let pairing, key, target, busy = false, nextPoll = 0;
  const win = new BrowserWindow({ title: "Nextbrowser Setup", width: 734, height: 550, minWidth: 620, minHeight: 510,
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 20 }, backgroundColor: "#09090a", webPreferences: {
      preload: path.join(__dirname, "macos-setup-preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const page = path.join(app.getAppPath(), "dist", "setup.html");
  const pageURL = require("node:url").pathToFileURL(page).href;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.on("close", event => { if (state.phase === "install" || state.phase === "saving") event.preventDefault(); });
  win.once("closed", () => { ipcMain.removeHandler("mac-setup"); app.quit(); });

  async function install(options) {
    if (!Array.isArray(options.runtimes) || !options.runtimes.every(id => browserNames.includes(id)) ||
        typeof options.diagnostics !== "boolean") throw Error("Invalid setup options");
    state.runtimes = localBrowsers ? [...new Set(["clawbrowser", ...options.runtimes])] : [];
    state.phase = "install";
    state.error = "";
    state.checks = [];
    state.current = "app";
    try {
      if (state.directory === path.join(os.homedir(), "Applications")) await fs.mkdir(state.directory, { recursive: true });
      target = await copyApp(bundle, state.directory);
      state.diagnostics = options.diagnostics;
      await writePrivateJSON(stateFile, { pending: true, target, diagnostics: state.diagnostics, runtimes: state.runtimes });
      setConsent(state.diagnostics);
      state.current = "account";
      await saveKey(key);
      for (const id of state.runtimes) {
        state.current = id;
        state.testing = false;
        await installBrowser(id);
        state.testing = true;
        await testBrowser(id);
        state.checks.push(id);
      }
      state.phase = "survey";
    } catch (error) {
      state.error = error.message === "Choose an empty installation folder." ? error.message :
        state.current === "account" ? "Could not save your Nextbrowser sign-in. Check your connection and retry." :
        state.current === "app" ? "Application installation failed." : "Could not open the test page";
      state.phase = "options";
    }
  }

  async function act(action, value = {}) {
    if (action === "state") return state;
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
      } else if (action === "survey" && state.phase === "survey" && key) {
        state.phase = "saving";
        await api("/v1/installer-survey", { method: "PUT", headers: { Authorization: "Bearer " + key },
          body: JSON.stringify({ discovery_source: surveyAnswer(value.source, value.detail) }) });
        await writePrivateJSON(stateFile, { pending: false, target, diagnostics: state.diagnostics, runtimes: state.runtimes });
        key = null; state.phase = "done";
      } else if (action === "open" && state.phase === "done") {
        app.relaunch({ execPath: path.join(target, "Contents/MacOS/NextBrowser"), args: [] });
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
module.exports = { installerName, appName, preferencesFile, bundleFor, writePrivateJSON, readJSON, installBundle, surveyAnswer, openMacSetup };
