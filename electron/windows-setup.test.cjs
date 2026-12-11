const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { runSetup, preferencesFile, sessionDirectory, verifyArchive } = require("./windows-setup.cjs");

test("the installer translates every wizard label and preserves formatting slots in every desktop language", async () => {
  const build = path.join(__dirname, "../build");
  const locales = path.join(build, "windows-setup-locales");
  const names = require("../src/shared/lib/i18n/language-names.json");
  const languages = Object.keys(names).filter(code => code !== "en");
  assert.deepEqual((await fs.readdir(locales)).sort(), languages.map(code => code + ".json").sort());
  const scripts = await Promise.all(["windows-setup.ps1", "windows-setup-account.ps1"].map(file => fs.readFile(path.join(build, file), "utf8")));
  const used = [...scripts.join("\n").matchAll(/\b(?:L|Set-OptionStatus|Show-AccountError) '([^']+)'/g)].map(match => match[1]);
  const slots = text => (text.match(/\{\d+(?::[^}]+)?\}/g) || []).sort();
  const reference = Object.keys(JSON.parse(await fs.readFile(path.join(locales, "ru.json"), "utf8"))).sort();
  for (const code of languages) {
    const catalog = JSON.parse(await fs.readFile(path.join(locales, code + ".json"), "utf8"));
    assert.deepEqual(Object.keys(catalog).sort(), reference, code);
    for (const key of used) assert.ok(catalog[key], code + ": " + key);
    for (const [key, value] of Object.entries(catalog)) {
      assert.ok(value.trim(), code + ": " + key);
      assert.deepEqual(slots(value), slots(key), code + ": " + key);
    }
  }
});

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

test("Windows setup imports a current-user DPAPI credential before installing browsers", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t, []);
  await fs.writeFile(path.join(f.folder, "options.json"), JSON.stringify({ runtimes: [], diagnostics: false, connectAccount: true }));
  const key = "nb_live_test_fixture";
  const file = path.join(f.folder, "account.bin");
  const seal = "Add-Type -AssemblyName System.Security; $key=[Text.Encoding]::UTF8.GetBytes('nb_live_test_fixture'); " +
    "[IO.File]::WriteAllBytes($env:FIXTURE_FILE,[Security.Cryptography.ProtectedData]::Protect($key,$null,'CurrentUser'))";
  require("node:child_process").execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", seal],
    { env: { ...process.env, FIXTURE_FILE: file }, windowsHide: true });
  assert.equal((await fs.readFile(file)).includes(key), false);
  let saved;
  const connectAccount = async value => { saved = value; f.calls.push("account"); };
  assert.equal(await runSetup({ ...f.options, connectAccount }), true);
  assert.equal(saved, key);
  assert.equal(f.calls.indexOf("account"), 1);
  for (const file of ["options.json", "status.json", preferencesFile]) {
    assert.equal((await fs.readFile(path.join(f.folder, file), "utf8")).includes(key), false);
  }
  await assert.rejects(fs.access(file), { code: "ENOENT" });
  await assert.rejects(runSetup({ ...f.options, connectAccount }), /Could not save/);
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
