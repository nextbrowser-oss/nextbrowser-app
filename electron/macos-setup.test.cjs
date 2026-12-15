const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { openMacSetup, preferencesFile, readJSON, surveyAnswer } = require("./macos-setup.cjs");

async function wizard(t, arch) {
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
    copyApp: async (_app, folder) => path.join(folder, "NextBrowser.app"),
    installBrowser: async id => events.push("install " + id), testBrowser: async id => events.push("test " + id),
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
    assert.equal(result.phase, "survey");
    assert.deepEqual(result.checks, arch === "arm64" ? ["clawbrowser", "camoufox"] : []);
    assert.deepEqual(events.filter(v => typeof v === "string" && /^(test|install) /.test(v)),
      arch === "arm64" ? ["install clawbrowser", "test clawbrowser", "install camoufox", "test camoufox"] : []);
    assert.equal((await readJSON(path.join(temp, preferencesFile))).pending, true);
    const answer = { source: "Other", detail: "Example" };
    assert.equal((await act("survey", answer)).phase, "survey");
    assert.equal((await act("survey", answer)).phase, "done");
    const saved = await readJSON(path.join(temp, preferencesFile));
    assert.equal(saved.pending, false); assert.equal(saved.diagnostics, false);
    assert.ok(!JSON.stringify(saved).includes("test-key"));
    await act("open");
    assert.equal(events.at(-1), path.join(temp, "NextBrowser.app", "Contents/MacOS/NextBrowser"));
  });
}
test("survey answers use the existing Windows API values", () => {
  for (const value of ["Discord", "X (Twitter)", "I work on this product", "From a friend"]) assert.equal(surveyAnswer(value), value);
  for (const detail of [" ", "a\nb", "x".repeat(201)]) assert.throws(() => surveyAnswer("Other", detail));
});
