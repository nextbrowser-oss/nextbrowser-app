const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { openMacSetup, preferencesFile, readJSON, surveyAnswer } = require("./macos-setup.cjs");

async function wizard(t, arch, overrides = {}) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "nb-setup-test-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const events = [];
  let handle, event, rejectSurvey = true;
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {} });
    async loadFile(page) {
      this.webContents.mainFrame.url = pathToFileURL(page).href;
      event = { sender: this.webContents, senderFrame: this.webContents.mainFrame };
    }
  }
  await openMacSetup({
    arch, userData: temp, bundle: "Install Nextbrowser.app", BrowserWindow: Window,
    app: { getLocale: () => "ru-RU", getAppPath: () => temp, getVersion: () => "0.2.96",
      relaunch: opts => events.push(opts.execPath), quit() {} },
    ipcMain: { handle: (_name, fn) => { handle = fn; } },
    shell: { openExternal: async url => events.push(url) },
    dialog: { showOpenDialog: async () => ({ filePaths: [temp] }) },
    api: async (route, opts) => {
      if (route.endsWith("/browser")) return { verification_url: "https://app.example/confirm?id=1", pairing_id: "pair",
        poll_token: "poll", expires_at: new Date(Date.now() + 60000).toISOString() };
      if (route.includes("/pair?")) return { pairing_id: "pair", status: "approved", api_key: "test-key" };
      assert.equal(route, "/v1/installer-survey");
      assert.equal(opts.headers.Authorization, "Bearer test-key");
      assert.equal(JSON.parse(opts.body).discovery_source, "Other: Example");
      if (rejectSurvey) { rejectSurvey = false; throw Error("temporarily offline"); }
    },
    saveKey: async key => assert.equal(key, "test-key"), setConsent: enabled => events.push(enabled),
    copyApp: async (_app, folder) => path.join(folder, "NextBrowser.app"), executableName: "NextBrowser DEV",
    installBrowser: async id => { events.push("install " + id); return id === "clawbrowser" ? "existing" : "installed"; }, testBrowser: async id => events.push("test " + id),
    findVolume: async () => "/Volumes/NextBrowser DEV Setup", eject: volume => events.push("eject " + volume),
    ...overrides,
  });
  assert.throws(() => handle({ ...event, sender: {} }, "state"), /Unknown setup window/);
  return { temp, events, act: (name, value) => handle(event, name, value) };
}

for (const arch of ["arm64", "x64"]) {
  test("fresh " + arch + " wizard pairs, installs, checks, retries the account survey and launches the installed copy", async t => {
    const { temp, events, act } = await wizard(t, arch);
    assert.equal((await act("install", {})).phase, "account");
    assert.equal((await act("signIn")).waiting, true);
    assert.match(events[0], /^https:\/\/app\.example\/api\/session\/login/);
    const options = await act("poll");
    assert.equal(options.phase, "options");
    assert.ok(!JSON.stringify(options).includes("test-key"));
    assert.equal((await act("downloadMultilogin")).phase, "options");
    assert.ok(events.includes("https://multilogin.com/download/"));
    await act("folder");
    const result = await act("install", { runtimes: ["camoufox"], diagnostics: false });
    assert.equal(result.phase, "installed");
    assert.equal((await act("survey", { source: "Discord" })).phase, "installed", "the survey waits for Continue");
    assert.deepEqual(result.checks, arch === "arm64" ? ["clawbrowser", "camoufox"] : []);
    assert.deepEqual(result.results, arch === "arm64" ? { clawbrowser: "existing", camoufox: "installed" } : {});
    assert.deepEqual(events.filter(v => typeof v === "string" && /^(test|install) /.test(v)),
      arch === "arm64" ? ["install clawbrowser", "test clawbrowser", "install camoufox", "test camoufox"] : []);
    assert.equal((await readJSON(path.join(temp, preferencesFile))).pending, true);
    assert.equal((await act("continue")).phase, "survey");
    const answer = { source: "Other", detail: "Example" };
    assert.equal((await act("survey", answer)).phase, "survey");
    assert.equal((await act("survey", answer)).phase, "done");
    const saved = await readJSON(path.join(temp, preferencesFile));
    assert.equal(saved.pending, false); assert.equal(saved.diagnostics, false);
    assert.ok(!JSON.stringify(saved).includes("test-key"));
    await act("open");
    assert.equal(events.at(-2), path.join(temp, "NextBrowser.app", "Contents", "MacOS", "NextBrowser DEV"));
    assert.deepEqual(events.filter(v => String(v).startsWith("eject")), ["eject /Volumes/NextBrowser DEV Setup"]);
  });
}
test("survey answers use the existing Windows API values", () => {
  for (const value of ["Discord", "X (Twitter)", "I work on this product", "From a friend"]) assert.equal(surveyAnswer(value), value);
  for (const detail of [" ", "a\nb", "x".repeat(201)]) assert.throws(() => surveyAnswer("Other", detail));
});

test("download meter reports bytes, speed, stalls and resets for a new file or step", () => {
  const { createDownloadMeter } = require("./macos-setup.cjs");
  let t = 0;
  const live = {};
  const meter = createDownloadMeter(step => live[step], () => t);
  const at = (ms, step, progress) => { t += ms; live[step] = progress; return meter(step); };
  assert.equal(at(0, "camoufox", { phase: "checking" }).receivedBytes, undefined);
  let status;
  for (let i = 1; i <= 4; i++) status = at(1000, "camoufox", { phase: "downloading", receivedBytes: i * 4e6, totalBytes: 16e6 });
  assert.deepEqual(status, { step: "camoufox", phase: "downloading", receivedBytes: 16e6, totalBytes: 16e6, bytesPerSecond: 4e6, stalled: false });
  status = at(1000, "camoufox", { phase: "downloading", receivedBytes: 1e6, totalBytes: 1.2e9 });
  assert.equal(status.bytesPerSecond, undefined, "a new file starts a new measurement");
  status = at(1000, "camoufox", { phase: "downloading", receivedBytes: 11e6, totalBytes: 1.2e9 });
  assert.equal(status.bytesPerSecond, 10e6);
  for (let i = 0; i < 5; i++) status = at(1000, "camoufox", { phase: "downloading", receivedBytes: 11e6, totalBytes: 1.2e9 });
  assert.equal(status.stalled, true);
  assert.equal(status.bytesPerSecond, 0);
  status = at(1000, "dasbrowser", { phase: "downloading", receivedBytes: 5e6 });
  assert.deepEqual([status.step, status.bytesPerSecond, status.stalled], ["dasbrowser", undefined, false], "a new step starts fresh");
  assert.equal(at(1000, "dasbrowser", { phase: "installing" }).receivedBytes, undefined);
});

test("Back during an install stops after the current step and returns to the options", async t => {
  let release;
  const cancelled = [];
  const { act } = await wizard(t, "arm64", {
    installBrowser: id => new Promise((resolve, reject) => { release = () => (id === "camoufox" ? reject(Error("cancelled")) : resolve()); }),
    cancelInstall: step => cancelled.push(step),
    componentSizes: async () => ({ clawbrowser: 180e6, camoufox: 1.3e9 }),
  });
  assert.deepEqual((await act("sizes")).sizes, { clawbrowser: 180e6, camoufox: 1.3e9 });
  await act("signIn");
  await act("poll");
  const until = async check => { for (let i = 0; i < 400 && !(await check()); i++) await new Promise(resolve => setTimeout(resolve, 5)); };
  const installing = act("install", { runtimes: ["camoufox"], diagnostics: true });
  await until(async () => (await act("state")).current === "clawbrowser" && release);
  const first = release;
  first();
  await until(async () => (await act("state")).current === "camoufox" && release !== first);
  const stopping = await act("back");
  assert.equal(stopping.stopping, true);
  assert.deepEqual(cancelled, ["camoufox"]);
  assert.equal((await act("back")).stopping, true, "a second Back is ignored while stopping");
  release();
  const result = await installing;
  assert.equal(result.phase, "options");
  assert.equal(result.error, "");
  assert.equal(result.stopping, false);
  assert.deepEqual(result.checks, ["clawbrowser"]);
});

// Real bundles, ad-hoc signed, so the copy, signature and bundle id checks run for real.
async function fakeBundle(dir, name, id, marker) {
  const bundle = path.join(dir, name);
  await fs.mkdir(path.join(bundle, "Contents", "MacOS"), { recursive: true });
  await fs.writeFile(path.join(bundle, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>App</string></dict></plist>`);
  await fs.writeFile(path.join(bundle, "Contents", "MacOS", "App"), "#!/bin/sh\n# " + marker + "\n", { mode: 0o755 });
  await require("node:util").promisify(require("node:child_process").execFile)("/usr/bin/codesign", ["-s", "-", "--force", bundle]);
  return bundle;
}

test("installBundle updates the same app in place and refuses other apps or a running copy", { skip: process.platform !== "darwin" }, async t => {
  const { installBundle } = require("./macos-setup.cjs");
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nb-bundle-test-")));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const folder = path.join(temp, "Applications");
  await fs.mkdir(folder);
  const marker = async () => (await fs.readFile(path.join(folder, "NextBrowser.app", "Contents", "MacOS", "App"), "utf8")).trim().split(" ").pop();
  const old = await fakeBundle(path.join(temp, "old"), "Install.app", "com.nextbrowser.desktop", "old");
  const fresh = await fakeBundle(path.join(temp, "new"), "Install.app", "com.nextbrowser.desktop", "new");
  const other = await fakeBundle(path.join(temp, "other"), "Install.app", "com.example.other", "other");
  const idle = { isRunning: async () => false };
  assert.equal(await installBundle(old, folder, "NextBrowser.app", idle), path.join(folder, "NextBrowser.app"));
  assert.equal(await marker(), "old");
  await assert.rejects(installBundle(fresh, folder, "NextBrowser.app", { isRunning: async () => true }), /Quit Nextbrowser and retry/);
  assert.equal(await marker(), "old", "a running copy is left untouched");
  await installBundle(fresh, folder, "NextBrowser.app", idle);
  assert.equal(await marker(), "new", "an older copy of the same app is replaced");
  await assert.rejects(installBundle(other, folder, "NextBrowser.app", idle), /Choose an empty installation folder/);
  assert.equal(await marker(), "new");
  assert.deepEqual((await fs.readdir(folder)).sort(), ["NextBrowser.app"], "no staging folders are left behind");
  await installBundle(fresh, folder, "NextBrowser DEV.app", idle);
  assert.deepEqual((await fs.readdir(folder)).sort(), ["NextBrowser DEV.app", "NextBrowser.app"]);
});

test("bundleRunning finds a process started from inside the bundle, with spaces in the path", { skip: process.platform !== "darwin" }, async t => {
  const { bundleRunning } = require("./macos-setup.cjs");
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nb run (test) ")));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const bundle = path.join(temp, "NextBrowser DEV.app");
  const executable = path.join(bundle, "Contents", "MacOS", "NextBrowser DEV");
  await fs.mkdir(path.dirname(executable), { recursive: true });
  await fs.copyFile(process.execPath, executable);
  assert.equal(await bundleRunning(bundle), false);
  const child = require("node:child_process").spawn(executable, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });
  t.after(() => child.kill());
  await new Promise(resolve => child.once("spawn", resolve));
  assert.equal(await bundleRunning(bundle), true);
  assert.equal(await bundleRunning(path.join(temp, "NextBrowser.app")), false, "a sibling app name does not match");
});

test("the installer finds its disk image and ejects it after the process exits", { skip: process.platform !== "darwin" }, async t => {
  const { diskImageVolume, ejectAfterExit } = require("./macos-setup.cjs");
  const exec = require("node:util").promisify(require("node:child_process").execFile);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "nb-eject-test-"));
  const image = path.join(temp, "setup.dmg");
  const name = "NB Eject Test " + process.pid;
  await exec("/usr/bin/hdiutil", ["create", "-quiet", "-size", "2m", "-fs", "HFS+", "-volname", name, image]);
  await exec("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", image]);
  const volume = path.join("/Volumes", name);
  t.after(async () => {
    await exec("/usr/bin/hdiutil", ["detach", "-force", volume]).catch(() => undefined);
    await fs.rm(temp, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(volume, "Install Nextbrowser.app", "Contents", "MacOS"), { recursive: true });
  assert.equal(await diskImageVolume(path.join(volume, "Install Nextbrowser.app")), volume);
  assert.equal(await diskImageVolume(path.join(temp, "Install Nextbrowser.app")), null, "a folder is not an image");
  assert.equal(await diskImageVolume("/Volumes/Not Mounted " + process.pid + "/Install Nextbrowser.app"), null);
  // Stand-in for the installer: the image must stay mounted until it exits.
  const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 1500)"], { stdio: "ignore" });
  await new Promise(resolve => child.once("spawn", resolve));
  ejectAfterExit(volume, child.pid);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(require("node:fs").existsSync(volume), true, "still mounted while the installer runs");
  for (let i = 0; i < 40 && require("node:fs").existsSync(volume); i++) await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(require("node:fs").existsSync(volume), false, "ejected after the installer exited");
});
