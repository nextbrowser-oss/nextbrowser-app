const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { runSetup, preferencesFile, sessionDirectory, verifyArchive } = require("./windows-setup.cjs");

async function fixture(t, runtimes) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "nb-setup-test-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await fs.writeFile(path.join(folder, "options.json"), JSON.stringify({ runtimes, diagnostics: false }));
  const calls = [];
  const options = { folder, userData: folder, setConsent: v => calls.push(v),
    install: async id => calls.push(id), resolve: async id => id,
    test: async id => calls.push("tested " + id), progress: () => null };
  return { folder, options, calls, read: async file => JSON.parse(await fs.readFile(path.join(folder, file), "utf8")) };
}
test("setup honors consent, installs only the selection, then tests each browser", async t => {
  const f = await fixture(t, ["clawbrowser", "camoufox"]);
  assert.equal(await runSetup(f.options), true);
  assert.deepEqual(f.calls, [false, "clawbrowser", "camoufox", "tested clawbrowser", "tested camoufox"]);
  assert.deepEqual(await f.read(preferencesFile), { runtimes: ["clawbrowser", "camoufox"] });
  assert.equal((await f.read("status.json")).stage, "done");
});
test("an installed browser that cannot render fails verification", async t => {
  const f = await fixture(t, ["clawbrowser"]);
  assert.equal(await runSetup({ ...f.options, test: async () => { throw Error("render failed"); } }), false);
  assert.deepEqual((await f.read("status.json")).checks, [{ id: "clawbrowser", ok: false, phase: "test", message: "render failed" }]);
});
test("a manual reinstall can preserve the existing diagnostics choice", async t => {
  const f = await fixture(t, []);
  await fs.writeFile(path.join(f.folder, "options.json"), JSON.stringify({ runtimes: [], diagnostics: null }));
  assert.equal(await runSetup(f.options), true);
  assert.deepEqual(f.calls, ["clawbrowser", "tested clawbrowser"]);
});
test("setup applies the checked diagnostics option and verifies a selected DasBrowser", async t => {
  const f = await fixture(t, ["dasbrowser"]);
  await fs.writeFile(path.join(f.folder, "options.json"), JSON.stringify({ runtimes: ["dasbrowser"], diagnostics: true }));
  assert.equal(await runSetup(f.options), true);
  assert.deepEqual(f.calls, [true, "clawbrowser", "dasbrowser", "tested clawbrowser", "tested dasbrowser"]);
});
test("no optional browsers still installs, tests and records Clawbrowser", async t => {
  const f = await fixture(t, []);
  assert.equal(await runSetup(f.options), true);
  assert.deepEqual(f.calls, [false, "clawbrowser", "tested clawbrowser"]);
  assert.deepEqual(await f.read(preferencesFile), { runtimes: ["clawbrowser"] });
  assert.deepEqual((await f.read("status.json")).checks, [{ id: "clawbrowser", ok: true }]);
});
test("setup rejects unknown components, directory arguments and corrupt archives", async t => {
  const f = await fixture(t, ["unknown"]);
  await assert.rejects(runSetup(f.options), /Invalid setup options/);
  assert.equal(sessionDirectory(["--windows-setup=../escape"]), undefined);
  await assert.rejects(verifyArchive(path.join(f.folder, "options.json"), "0".repeat(64)), /SHA-256/);
});

test("the extractor loads .NET references when the NSIS working directory contains System.dll", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t, []);
  await fs.writeFile(path.join(f.folder, "System.dll"), "not a managed assembly");
  const system = path.join(process.env.SystemRoot, "System32");
  const result = require("node:child_process").spawnSync(path.join(system, "WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "windows-browser-payload.ps1"),
      "-SetupPath", path.join(system, "cmd.exe"), "-Destination", f.folder], { cwd: f.folder, encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing Chromium B7 payload/);
});
