const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  assertClawbrowserSessionsStopped,
  assertRuntimeReleaseVersion,
  checkBrowserRuntimeUpdates,
  clawbrowserReleaseAsset,
  classifyRuntimeUpdateFailure,
  compareVersions,
  installedCamoufoxVersion,
  latestCamoufoxVersion,
  installedClawbrowserVersion,
  installSelectedRuntimeUpdates,
  installRuntimeUpdateWithVerification,
  runtimeResult,
  selectAvailableRuntimeUpdates,
} = require("./browser-runtime-updates.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextbrowser-runtime-updates-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("compares release versions numerically", () => {
  assert.equal(compareVersions("v1.0.4", "1.0.3"), 1);
  assert.equal(compareVersions("0.5.4", "0.5.5"), -1);
  assert.equal(compareVersions("144.32", "144.32.0"), 0);
  assert.equal(compareVersions("1.0.4-beta.1", "1.0.4"), -1);
  assert.equal(compareVersions("1.0.4-rc.2", "1.0.4-rc.10"), -1);
  assert.equal(compareVersions("1.0.4+mac.1", "1.0.4+mac.2"), 0);
});

test("accepts release versions but rejects command-like package values", () => {
  assert.equal(assertRuntimeReleaseVersion("v0.5.5"), "0.5.5");
  assert.equal(assertRuntimeReleaseVersion("1.0.4-beta.1"), "1.0.4-beta.1");
  assert.throws(() => assertRuntimeReleaseVersion("0.5.5; rm -rf /"), /invalid version/);
});

test("builds official platform release URLs without using the GitHub API", () => {
  assert.deepEqual(clawbrowserReleaseAsset("darwin", "arm64", "1.0.4"), {
    assetName: "clawbrowser-macos-arm64.tar.gz",
    kind: "tar",
    url: "https://github.com/clawbrowser/clawbrowser/releases/download/1.0.4/clawbrowser-macos-arm64.tar.gz",
    version: "1.0.4",
  });
  assert.equal(clawbrowserReleaseAsset("win32", "x64", "1.0.4").assetName, "clawbrowser-win-amd64.zip");
  assert.throws(() => clawbrowserReleaseAsset("darwin", "x64", "1.0.4"), /not available/);
  // Platform-suffixed releases use a "v"-prefixed tag (e.g. v1.0.6-windows).
  // The asset URL must keep that tag or the download 404s and the app wrongly
  // reports the platform asset as unavailable.
  assert.equal(
    clawbrowserReleaseAsset("darwin", "arm64", "1.0.6-windows").url,
    "https://github.com/clawbrowser/clawbrowser/releases/download/v1.0.6-windows/clawbrowser-macos-arm64.tar.gz",
  );
});

test("installs only explicitly confirmed updates or missing toolsets", () => {
  const status = {
    runtimes: [
      { runtime: "clawbrowser", status: "available" },
      { runtime: "camoufox", status: "not-installed" },
      { runtime: "dasbrowser", status: "up-to-date" },
    ],
  };
  assert.deepEqual(selectAvailableRuntimeUpdates(status, ["clawbrowser", "camoufox", "invented"]), [status.runtimes[0], status.runtimes[1]]);
  assert.deepEqual(selectAvailableRuntimeUpdates(status, []), []);
});

test("continues all confirmed toolset updates when one of three fails", async () => {
  const available = {
    runtimes: [
      { runtime: "clawbrowser", name: "Clawbrowser", latestVersion: "1.0.4", status: "available" },
      { runtime: "camoufox", name: "Camoufox", latestVersion: "0.5.5", status: "available" },
      { runtime: "dasbrowser", name: "DasBrowser", latestVersion: "144.32", status: "available" },
    ],
  };
  const calls = [];
  const statuses = [];
  let checks = 0;
  const result = await installSelectedRuntimeUpdates({
    requestedRuntimes: ["clawbrowser", "camoufox", "dasbrowser"],
    checkForUpdates: async () => { checks += 1; return available; },
    installRuntime: async (runtime) => {
      calls.push(runtime.runtime);
      if (runtime.runtime === "camoufox") throw new Error("Package mirror timed out");
    },
    onStatus: (status) => statuses.push(status),
  });

  assert.deepEqual(calls, ["clawbrowser", "camoufox", "dasbrowser"]);
  assert.equal(checks, 2);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.completed, ["clawbrowser", "dasbrowser"]);
  assert.deepEqual(result.errors, [{
    runtime: "camoufox",
    name: "Camoufox",
    releasePage: undefined,
    code: "UPDATE_NETWORK",
    category: "Connection problem",
    retryable: true,
    message: "Package mirror timed out",
    recovery: "Keep Nextbrowser open and check your internet connection, then retry.",
  }]);
  assert.equal(result.progress, 100);
  assert.equal(statuses.at(-1).message, "Some browser toolsets were updated, but others need attention.");
});

test("classifies recovery guidance without exposing an opaque raw failure", () => {
  assert.equal(classifyRuntimeUpdateFailure(new Error("ENOSPC: no space left on device")).code, "UPDATE_DISK_SPACE");
  assert.equal(classifyRuntimeUpdateFailure(new Error("EACCES permission denied")).code, "UPDATE_PERMISSION");
  assert.equal(classifyRuntimeUpdateFailure(new Error("runtime is locked by a running browser")).code, "UPDATE_RUNTIME_IN_USE");
  assert.equal(classifyRuntimeUpdateFailure(new Error("Clawbrowser is still running in: worker")).code, "UPDATE_RUNTIME_IN_USE");
  assert.equal(classifyRuntimeUpdateFailure(new Error("Clawbrowser session status is unavailable")).code, "UPDATE_RUNTIME_STATE_UNKNOWN");
  assert.equal(classifyRuntimeUpdateFailure(new Error("fetch failed: ETIMEDOUT")).code, "UPDATE_NETWORK");
  assert.equal(classifyRuntimeUpdateFailure(new Error("bad release payload")).code, "UPDATE_UNKNOWN");
  const throttle = classifyRuntimeUpdateFailure(new Error("Error: 403 Client Error: rate limit exceeded for url: https://api.github.com/repos/daijro/camoufox/releases/tags/v158.0.1-beta.41"));
  assert.equal(throttle.code, "UPDATE_GITHUB_RATE_LIMIT");
  assert.equal(throttle.retryable, true);
  assert.doesNotMatch(throttle.recovery, /disk/i);
  const python = classifyRuntimeUpdateFailure(new Error("CAMOUFOX_PYTHON_MISSING: Camoufox needs Python 3.11–3.13, and it could not be downloaded automatically. (create a venv with uv: fetch failed)"));
  assert.equal(python.code, "UPDATE_PYTHON_MISSING");
  assert.match(python.recovery, /python\.org \(on Windows, not the Microsoft Store version\)/);
});

function nextctlStatus(name, status, runtime = "clawbrowser", pid = "") {
  return {
    code: 0,
    stdout: JSON.stringify({ ok: true, data: { status, session: { name, runtime }, ...(pid ? { pid } : {}) } }),
  };
}

test("allows a Clawbrowser update only when every Clawbrowser session is stopped", async () => {
  const statuses = {
    default: nextctlStatus("default", "stopped", ""),
    research: nextctlStatus("research", "stopped"),
    firefox: nextctlStatus("firefox", "running", "camoufox"),
  };
  await assert.doesNotReject(assertClawbrowserSessionsStopped({
    sessionNames: ["research", "default", "firefox", "research"],
    statusSession: async (name) => statuses[name],
  }));
});

test("does not require nextctl status when there are no persisted sessions", async () => {
  await assert.doesNotReject(assertClawbrowserSessionsStopped({
    sessionNames: [],
    statusSession: async () => { throw new Error("should not run"); },
  }));
});

test("refuses a Clawbrowser update without silently stopping active profiles", async () => {
  const calls = [];
  await assert.rejects(assertClawbrowserSessionsStopped({
    sessionNames: ["worker", "default"],
    statusSession: async (name) => {
      calls.push(name);
      return nextctlStatus(name, name === "worker" ? "running" : "stopped", name === "worker" ? "" : "clawbrowser");
    },
  }), /Clawbrowser is still running in: worker.*did not close them automatically/);
  assert.deepEqual(calls.sort(), ["default", "worker"]);
});

test("refuses an update while a starting Clawbrowser process is alive but its endpoint is not ready", async () => {
  await assert.rejects(assertClawbrowserSessionsStopped({
    sessionNames: ["worker"],
    statusSession: async () => nextctlStatus("worker", "stopped", "clawbrowser", "4242"),
    processIsAlive: async (pid) => pid === 4242,
  }), /Clawbrowser is still running in: worker/);
});

test("fails closed when a persisted session status cannot be verified", async () => {
  await assert.rejects(assertClawbrowserSessionsStopped({
    sessionNames: ["worker"],
    statusSession: async () => ({ code: 1, stdout: "" }),
  }), /could not confirm these profiles are fully closed: worker/);
});

test("retries once when a CLI self-update completes before the browser runtime changes", async () => {
  let installs = 0;
  const installed = await installRuntimeUpdateWithVerification({
    label: "Clawbrowser",
    expectedVersion: "1.0.4",
    attempts: 2,
    install: async () => { installs += 1; },
    readInstalledVersion: async () => installs === 1 ? "1.0.3" : "1.0.4",
  });
  assert.equal(installed, "1.0.4");
  assert.equal(installs, 2);
});

test("does not report success when the installed runtime version stays stale", async () => {
  await assert.rejects(installRuntimeUpdateWithVerification({
    label: "Clawbrowser",
    expectedVersion: "1.0.4",
    attempts: 2,
    install: async () => undefined,
    readInstalledVersion: async () => "1.0.3",
  }), /installed runtime version is still 1\.0\.3/);
});

test("detects a Camoufox package in Unix site-packages", async (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "sessions", "_camoufox", "venv", "lib", "python3.13", "site-packages", "camoufox-0.5.4.dist-info"), { recursive: true });
  assert.equal(await installedCamoufoxVersion(root), "0.5.4");
});

test("reports camoucat as the installed version when the camoufox shim is present", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextbrowser-camoucat-version-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const site = path.join(root, "sessions", "_camoufox", "venv", "Lib", "site-packages");
  fs.mkdirSync(path.join(site, "camoufox-0.5.11.dist-info"), { recursive: true });
  fs.mkdirSync(path.join(site, "camoucat-0.5.12.dist-info"), { recursive: true });
  assert.equal(await installedCamoufoxVersion(root), "0.5.12");
});

test("keeps the legacy Camoufox version when camoucat metadata is present beside it", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextbrowser-legacy-camoufox-version-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const site = path.join(root, "sessions", "_camoufox", "venv", "Lib", "site-packages");
  fs.mkdirSync(path.join(site, "camoufox-0.5.9.dist-info"), { recursive: true });
  fs.mkdirSync(path.join(site, "camoucat-0.5.12.dist-info"), { recursive: true });
  assert.equal(await installedCamoufoxVersion(root), "0.5.9");
});

test("checks the Camoucat release on PyPI rather than the retired Camoufox wrapper", async () => {
  const urls = [];
  const version = await latestCamoufoxVersion(async (url) => {
    urls.push(url);
    return { ok: true, json: async () => ({ info: { version: "0.5.12" } }) };
  });
  assert.equal(version, "0.5.12");
  assert.deepEqual(urls, ["https://pypi.org/pypi/camoucat/json"]);
  await assert.rejects(latestCamoufoxVersion(async () => ({ ok: true, json: async () => ({ info: { version: "0.5.11" } }) })), /supported 0\.5\.12/);
});

test("a package error during deferred Stop is still actionable", async () => {
  const controller = new AbortController();
  const result = await installSelectedRuntimeUpdates({
    requestedRuntimes: ["camoufox"], signal: controller.signal,
    checkForUpdates: async () => ({ runtimes: [
      { runtime: "camoufox", name: "Camoufox", status: "available", latestVersion: "0.5.12" },
    ] }),
    installRuntime: async () => { controller.abort(); throw new Error("pip failed: disk full"); },
  });
  assert.equal(result.status, "failed");
  assert.match(result.errors[0].message, /disk full/);
});

test("a temporary Camoufox probe failure only blocks its own runtime", async (t) => {
  const result = await checkBrowserRuntimeUpdates({
    runtimeRoot: fixture(t), platform: "linux", arch: "x64",
    readCamoufoxExecutable: async () => { throw new Error("temporary Python failure"); },
    fetchImpl: async () => ({ ok: true, json: async () => ({ info: { version: "0.5.12" } }),
      text: async () => '<a href="https://cdn.dasbrowser.com/144.32/DasbrowserSetup.exe">Download</a>' }),
  });
  const item = result.runtimes.find(runtime => runtime.runtime === "camoufox");
  assert.equal(item.status, "error");
  assert.match(item.error, /temporary Python failure/);
  assert.equal(result.runtimes.find(runtime => runtime.runtime === "dasbrowser").status, "not-installed");
});

test("a stop requested during the last safe mutation does not mark it ready", async () => {
  const controller = new AbortController();
  let checks = 0;
  const result = await installSelectedRuntimeUpdates({
    requestedRuntimes: ["camoufox"],
    signal: controller.signal,
    checkForUpdates: async () => {
      checks += 1;
      return { status: "ready", runtimes: [
        { runtime: "camoufox", name: "Camoufox", status: "available", latestVersion: "0.5.12" },
      ] };
    },
    installRuntime: async () => { controller.abort(); },
  });
  assert.equal(result.status, "cancelled");
  assert.deepEqual(result.completed, ["camoufox"]);
  assert.equal(checks, 2, "the final version refresh should still run after cancellation");
});

test("marks only older installed runtimes as updateable", () => {
  const source = { runtime: "clawbrowser", name: "Clawbrowser", releasePage: "https://example.com" };
  assert.equal(runtimeResult(source, "1.0.3", "1.0.4").status, "available");
  assert.equal(runtimeResult(source, "1.0.4", "1.0.4").status, "up-to-date");
  assert.equal(runtimeResult(source, "", "1.0.4").status, "not-installed");
  assert.equal(runtimeResult(source, "", "1.0.4", "", true).status, "unknown");
  assert.equal(runtimeResult(source, "1.0.3", "1.0.4", "", false).status, "not-installed");
});

test("reads the selected external Clawbrowser installation, not stale managed metadata", async (t) => {
  const root = fixture(t);
  const managedRoot = path.join(root, "runtime", "data");
  const externalRoot = path.join(root, "external");
  const executable = path.join(externalRoot, "clawbrowser");
  fs.mkdirSync(managedRoot, { recursive: true });
  fs.mkdirSync(externalRoot, { recursive: true });
  fs.writeFileSync(executable, "");
  fs.writeFileSync(path.join(managedRoot, ".clawbrowser-browser-release.json"), JSON.stringify({ version: "1.0.3" }));
  fs.writeFileSync(path.join(externalRoot, ".clawbrowser-browser-release.json"), JSON.stringify({ version: "1.0.6", browser_path: executable }));

  assert.equal(await installedClawbrowserVersion(path.join(root, "runtime"), executable, "linux"), "1.0.6");
  fs.writeFileSync(path.join(externalRoot, ".clawbrowser-browser-release.json"), JSON.stringify({ version: "1.0.6", browser_path: path.join(root, "other", "clawbrowser") }));
  assert.equal(await installedClawbrowserVersion(path.join(root, "runtime"), executable, "linux"), "");
});

test("reads the version of a manually copied macOS Clawbrowser bundle", { skip: process.platform !== "darwin" }, async (t) => {
  const root = fixture(t);
  const bundle = path.join(root, "Clawbrowser.app");
  const executable = path.join(bundle, "Contents", "MacOS", "Clawbrowser");
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, "");
  fs.writeFileSync(path.join(bundle, "Contents", "Info.plist"), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.0.6</string></dict></plist>');
  assert.equal(await installedClawbrowserVersion(path.join(root, "runtime"), executable, "darwin"), "1.0.6");
});

test("does not prompt for an update when the selected Clawbrowser version is unknown", async (t) => {
  const root = fixture(t);
  const executable = path.join(root, "external", "clawbrowser");
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, "");
  const fetchImpl = async (url) => {
    if (url.includes("api.github.com")) return { ok: true, json: async () => ({ tag_name: "1.0.6", assets: [{ name: "clawbrowser-linux-x64.tar.gz" }] }) };
    if (url.includes("pypi.org")) return { ok: true, json: async () => ({ info: { version: "0.5.5" } }) };
    return { ok: true, text: async () => '<a href="https://cdn.dasbrowser.com/144.32/DasbrowserSetup.exe">Download</a>' };
  };
  const result = await checkBrowserRuntimeUpdates({
    fetchImpl, runtimeRoot: path.join(root, "runtime"), clawbrowserExecutable: executable,
    isRuntimeInstalled: { clawbrowser: true }, platform: "linux", arch: "x64",
  });
  assert.equal(result.runtimes[0].status, "unknown");
  assert.equal(result.runtimes[0].currentVersion, undefined);
  assert.equal(result.runtimes[0].latestVersion, "1.0.6");
  assert.deepEqual(selectAvailableRuntimeUpdates(result, ["clawbrowser"]), []);
});

test("offers the pinned desktop asset only to Windows x64 and accepts newer upstream builds", async (t) => {
  const runtimeRoot = fixture(t);
  const windowsClawbrowserBuild = { tag: "v0.2.90", version: "1.0.12.1", sha256: "ab".repeat(32) };
  let upstream = "1.0.12";
  const fetchImpl = async (url) => {
    if (!url.includes("github.com")) return { ok: false, status: 503 };
    if (!upstream) throw new Error("offline");
    return { ok: true, json: async () => ({
      tag_name: upstream,
      assets: [{ name: "clawbrowser-win-amd64.zip" }, { name: "clawbrowser-macos-arm64.tar.gz" }],
    }) };
  };
  async function check(platform, arch, build = windowsClawbrowserBuild) {
    const { runtimes } = await checkBrowserRuntimeUpdates({ runtimeRoot, fetchImpl, platform, arch, windowsClawbrowserBuild: build });
    return runtimes.find(item => item.runtime === "clawbrowser");
  }
  const selected = await check("win32", "x64");
  assert.equal(selected.latestVersion, windowsClawbrowserBuild.version);
  assert.equal(selected.digest, "sha256:" + windowsClawbrowserBuild.sha256);
  assert.equal(selected.downloadUrl, "https://github.com/nextbrowser-oss/nextbrowser-app/releases/download/v0.2.90/clawbrowser-win-amd64.zip");
  assert.equal((await check("darwin", "arm64")).latestVersion, upstream);
  upstream = "1.0.13";
  assert.equal((await check("win32", "x64")).latestVersion, upstream);
  upstream = undefined;
  assert.equal((await check("win32", "x64")).downloadUrl, selected.downloadUrl);
  assert.equal((await check("win32", "x64", { ...windowsClawbrowserBuild, sha256: "" })).status, "error");
});

test("checks every runtime independently and preserves partial results", async (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", ".clawbrowser-browser-release.json"), JSON.stringify({ version: "1.0.3" }));
  const fetchImpl = async (url) => {
    if (url.includes("api.github.com")) return { ok: true, json: async () => ({ tag_name: "1.0.4", assets: [{ name: "clawbrowser-linux-x64.tar.gz" }] }) };
    if (url.includes("pypi.org")) return { ok: false, status: 503 };
    return { ok: true, text: async () => '<a href="https://cdn.dasbrowser.com/144.32/DasbrowserSetup.exe">Download</a>' };
  };
  const result = await checkBrowserRuntimeUpdates({ fetchImpl, runtimeRoot: root, platform: "linux", arch: "x64", readDasbrowserVersion: async () => "144.31" });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.runtimes.map(({ runtime, status }) => [runtime, status]), [
    ["clawbrowser", "available"],
    ["camoufox", "error"],
    ["dasbrowser", "available"],
  ]);
});

test("does not offer a Linux update when the latest Clawbrowser release has only macOS and Windows assets", async (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", ".clawbrowser-browser-release.json"), JSON.stringify({ version: "1.0.3" }));
  const fetchImpl = async (url) => {
    if (url.includes("?per_page=")) return { ok: true, json: async () => [] };
    if (url.includes("api.github.com")) return { ok: true, json: async () => ({ tag_name: "1.0.4", assets: [{ name: "clawbrowser-macos-arm64.tar.gz" }, { name: "clawbrowser-win-amd64.zip" }] }) };
    if (url.includes("pypi.org")) return { ok: true, json: async () => ({ info: { version: "0.5.5" } }) };
    return { ok: true, text: async () => '<a href="https://cdn.dasbrowser.com/144.32/DasbrowserSetup.exe">Download</a>' };
  };
  const result = await checkBrowserRuntimeUpdates({ fetchImpl, runtimeRoot: root, platform: "linux", arch: "x64", readDasbrowserVersion: async () => "144.32" });
  assert.equal(result.runtimes[0].status, "unknown");
  assert.equal(result.runtimes[0].currentVersion, "1.0.3");
  assert.equal(result.runtimes[0].latestVersion, undefined);
  assert.equal(result.runtimes[0].installed, true);
  assert.match(result.runtimes[0].availabilityMessage, /Installed 1.0.3/);
});

test("falls back to the official latest-release redirect when GitHub API is rate limited", async (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", ".clawbrowser-browser-release.json"), JSON.stringify({ version: "1.0.4" }));
  const asset = "https://github.com/clawbrowser/clawbrowser/releases/download/1.0.4/clawbrowser-macos-arm64.tar.gz";
  const fetchImpl = async (url, options) => {
    if (url.includes("api.github.com")) return { ok: false, status: 403 };
    if (url.includes("github.com/clawbrowser/clawbrowser/releases/latest")) {
      return { ok: true, url: "https://github.com/clawbrowser/clawbrowser/releases/tag/1.0.4", text: async () => "" };
    }
    if (url === asset && options?.method === "HEAD") return { ok: true };
    if (url.includes("github.com")) throw new Error("Unexpected GitHub request: " + url);
    if (url.includes("pypi.org")) return { ok: true, json: async () => ({ info: { version: "0.5.5" } }) };
    return { ok: true, text: async () => '<a href="https://cdn.dasbrowser.com/144.32/DasbrowserSetup.exe">Download</a>' };
  };
  const result = await checkBrowserRuntimeUpdates({ fetchImpl, platform: "darwin", arch: "arm64", runtimeRoot: root, readDasbrowserVersion: async () => "144.32" });
  assert.equal(result.runtimes[0].status, "up-to-date");
  assert.equal(result.runtimes[0].latestVersion, "1.0.4");
});


test("fails closed on an error envelope even with a zero exit code", async () => {
  await assert.rejects(assertClawbrowserSessionsStopped({
    sessionNames: ["worker"],
    statusSession: async () => ({ code: 0, stdout: JSON.stringify({ ok: false, error: "unavailable", data: { status: "stopped" } }) }),
  }), /could not confirm/);
});

test("Windows stages the selected release and reads the mini-installer as data", async t => {
  const root = fixture(t);
  const setup = path.join(root, "setup.exe");
  fs.writeFileSync(setup, "");
  const source = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const fn = source.slice(source.indexOf("async function windowsReleaseBrowser("), source.indexOf("function setupBrowserExecutable("));
  const calls = [];
  const stage = require("node:vm").runInNewContext(fn + "\nwindowsReleaseBrowser", {
    fs: fs.promises, path, __dirname, app: { isPackaged: false }, process: { env: { SystemRoot: root } },
    findClawbrowserReleaseAsset: async () => null,
    run: async (file, args) => { calls.push({ file, args }); return { code: 0 }; },
  });
  assert.equal(await stage(root), path.join(root, "Chrome-bin", "clawbrowser.exe"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[calls[0].args.indexOf("-SetupPath") + 1], setup);
  assert.notEqual(calls[0].file, setup);
});
test("fails closed when process liveness cannot be checked", async () => {
  await assert.rejects(assertClawbrowserSessionsStopped({
    sessionNames: ["worker"],
    statusSession: async () => nextctlStatus("worker", "stopped", "clawbrowser", "4242"),
    processIsAlive: async () => { throw Object.assign(new Error("denied"), { code: "EPERM" }); },
  }), /could not confirm/);
});


test("runtime update refuses an in-flight app launch and releases the guard on failure", async () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const extract = (name, next) => source.slice(source.indexOf(`async function ${name}(`), source.indexOf(`\n${next}`, source.indexOf(`async function ${name}(`)));
  let release;
  const preparing = new Promise((_, reject) => { release = reject; });
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const context = vm.createContext({
    resolveOrInstallNextctl: async () => "nextctl",
    requestedBrowserRuntime: () => "clawbrowser",
    requiresBrowserRuntime: (args) => args[0] === "start",
    ensureClawbrowserRuntime: () => { entered(); return preparing; },
    clawbrowserRuntimeSessionNames: async () => [],
    assertClawbrowserSessionsStopped,
    run: async () => ({ code: 0 }),
    userError: require("./user-error.cjs").userError,
    process,
  });
  vm.runInContext(`let clawbrowserRuntimeUpdateActive = false; let clawbrowserRuntimeLaunches = 0;
    ${extract("executeNextctlRaw", "function sendControlResponse")}
    ${extract("stopClawbrowserRuntimeSessions", "async function updateClawbrowserRuntime")}`, context);
  const launch = vm.runInContext('executeNextctlRaw(["start"])', context);
  await started;
  await assert.rejects(vm.runInContext('assertClawbrowserRuntimeIdle("nextctl")', context), /still starting/);
  release(new Error("setup failed"));
  await assert.rejects(launch, /setup failed/);
  await vm.runInContext('assertClawbrowserRuntimeIdle("nextctl")', context);
  vm.runInContext('clawbrowserRuntimeUpdateActive = true', context);
  await assert.rejects(vm.runInContext('executeNextctlRaw(["start"])', context), /update is being installed/);
});

test("assertClawbrowserRuntimeIdle closes open profiles itself instead of failing", async () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const extract = (name, next) => source.slice(source.indexOf(`async function ${name}(`), source.indexOf(`\n${next}`, source.indexOf(`async function ${name}(`)));
  const calls = [];
  let stopped = false;
  const context = vm.createContext({
    clawbrowserRuntimeSessionNames: async () => ["worker"],
    assertClawbrowserSessionsStopped,
    clawbrowserSessionScanLimiter: (task) => task(),
    run: async (_bin, args) => {
      calls.push(args);
      if (args[0] === "stop") {
        stopped = true;
        return { code: 0, stdout: JSON.stringify({ ok: true, data: { stopped: true } }) };
      }
      return nextctlStatus("worker", stopped ? "stopped" : "running", "clawbrowser", stopped ? "" : "4242");
    },
    process,
  });
  vm.runInContext(`let clawbrowserRuntimeLaunches = 0;
    ${extract("stopClawbrowserRuntimeSessions", "async function updateClawbrowserRuntime")}`, context);
  await vm.runInContext('assertClawbrowserRuntimeIdle("nextctl")', context);
  assert.ok(calls.some((args) => args[0] === "stop" && args.includes("worker")), "expected a stop call for the open profile");
});

test("activeClawbrowserProfileNames lists only the profiles actually running", async () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const extract = (name, next) => source.slice(source.indexOf(`async function ${name}(`), source.indexOf(`\n${next}`, source.indexOf(`async function ${name}(`)));
  const context = vm.createContext({
    clawbrowserRuntimeSessionNames: async () => ["worker", "idle-one"],
    clawbrowserSessionScanLimiter: (task) => task(),
    run: async (_bin, args) => {
      const profile = args[args.indexOf("--profile") + 1];
      return nextctlStatus(profile, profile === "worker" ? "running" : "stopped", "clawbrowser");
    },
  });
  vm.runInContext(extract("activeClawbrowserProfileNames", "async function stopClawbrowserRuntimeSessions"), context);
  const active = await vm.runInContext('activeClawbrowserProfileNames("nextctl")', context);
  assert.deepEqual([...active], ["worker"]);
});

test("createConcurrencyLimiter caps how many tasks run at once", async () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const start = source.indexOf("function createConcurrencyLimiter(");
  const body = source.slice(start, source.indexOf("\nconst clawbrowserSessionScanLimiter", start));
  const context = vm.createContext({});
  vm.runInContext(body, context);
  const limit = vm.runInContext("createConcurrencyLimiter(2)", context);

  let inFlight = 0;
  let maxInFlight = 0;
  const task = () => new Promise((resolve) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    setTimeout(() => {
      inFlight -= 1;
      resolve(inFlight);
    }, 10);
  });
  await Promise.all(Array.from({ length: 6 }, () => limit(task)));
  assert.equal(maxInFlight, 2);
});
