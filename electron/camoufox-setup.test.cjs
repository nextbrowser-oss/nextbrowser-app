const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { runCamoufoxFetch, ensureCamoufoxSetup, readyCamoufoxExecutable } = require("./camoufox-setup.cjs");

test("startup requires GeoIP and packages, even when the executable is present", async () => {
  for (const state of [probe({ geoip: false }), probe({ packages: false }), probe({ browserPath: "" })]) {
    const f = fixture({ state });
    assert.equal(await readyCamoufoxExecutable(f.options), null);
    assert.equal(f.calls.length, 1);
  }
  assert.equal(await readyCamoufoxExecutable(fixture().options), browser);
  await assert.rejects(readyCamoufoxExecutable(fixture({ probeFailure: true }).options), /temporary probe failure/);
});

const browser = `${process.cwd()}\\runtime\\camoufox.exe`;
function probe({ packages = true, browserPath = browser, geoip = true } = {}) {
  return { packages, browser: browserPath, geoip };
}

function fixture({ state = probe(), afterInstall, afterFetch, probeFailure, currentVersion = "0.5.12" } = {}) {
  const calls = [];
  const reports = [];
  return {
    calls,
    reports,
    options: {
      python: `${process.cwd()}\\venv\\python.exe`,
      latestVersion: "0.5.12",
      currentVersion,
      readProbe: async () => "# synthetic probe",
      run: async (file, args, options) => {
        calls.push(["run", file, args, options]);
        if (args[0] === "-I") {
          if (probeFailure) return { code: 1, stdout: "", stderr: "temporary probe failure" };
          return { code: 0, stdout: `${JSON.stringify(state)}\n`, stderr: "" };
        }
        if (args[0] === "-m" && args[1] === "pip") {
          calls.push(["pip", ...args.slice(5)]);
          if (afterInstall) Object.assign(state, afterInstall);
          return { code: 0, stdout: "", stderr: "" };
        }
        throw new Error(`unexpected command ${args.join(" ")}`);
      },
      fetchBrowser: async (_python, options) => {
        calls.push(["fetch", options]);
        if (afterFetch) Object.assign(state, afterFetch);
        return { code: 0, stdout: "", stderr: "" };
      },
      onProgress: (progress) => reports.push(progress),
    },
  };
}

test("startup recognizes a removed Windows base interpreter but not a locked one", async () => {
  const options = { ...fixture().options, platform: "win32" };
  const missing = { code: 103, stderr: "did not find executable at 'C:\\missing\\python.exe': The system cannot find the path specified." };
  options.run = async () => missing;
  options.stat = async () => { throw Object.assign(new Error("not found"), { code: "ENOENT" }); };
  assert.equal(await readyCamoufoxExecutable(options), null);
  options.stat = async () => { throw Object.assign(new Error("locked"), { code: "EACCES" }); };
  await assert.rejects(readyCamoufoxExecutable(options), /probe failed/);
  options.stat = async () => ({});
  await assert.rejects(readyCamoufoxExecutable(options), /probe failed/);
});

test("uses the shared isolated probe and skips pip and fetch when every component is healthy", async () => {
  const f = fixture();
  const result = await ensureCamoufoxSetup(f.options);
  assert.deepEqual(result.state, probe());
  const probeCall = f.calls.find((call) => call[0] === "run");
  assert.deepEqual(probeCall[2].slice(0, 3), ["-I", "-B", "-c"]);
  assert.equal(f.calls.some(([kind]) => kind === "pip" || kind === "fetch"), false);
});

test("installs the shim and target Camoucat release, then repairs only missing browser data", async () => {
  const f = fixture({ state: probe({ packages: false, browserPath: "", geoip: false }), afterInstall: { packages: true }, afterFetch: { browser, geoip: true } });
  await ensureCamoufoxSetup(f.options);
  const pip = f.calls.find(([kind]) => kind === "pip");
  assert.deepEqual(pip.slice(1), ["camoufox[geoip]>=0.5.11", "camoucat[geoip]>=0.5.12"]);
  assert.equal(f.calls.filter(([kind]) => kind === "fetch").length, 1);
});

test("a legacy fetcher cannot replace Camoucat if pip fails to migrate the broken runtime", async () => {
  const f = fixture({ state: { ...probe({ browserPath: "" }), upgradeForBrowser: true }, currentVersion: "0.5.4" });
  await assert.rejects(ensureCamoufoxSetup(f.options), /browser repair requires/i);
  assert.equal(f.calls.filter(([kind]) => kind === "pip").length, 1);
  assert.equal(f.calls.some(([kind]) => kind === "fetch"), false);
});

test("a failed probe stops setup without falling through to pip or a download", async () => {
  const f = fixture({ probeFailure: true, currentVersion: "0.5.9" });
  await assert.rejects(ensureCamoufoxSetup(f.options), /probe/i);
  assert.equal(f.calls.some(([kind]) => kind === "pip" || kind === "fetch"), false);
});

test("a stop requested during pip waits for the mutation and starts no later fetch", async () => {
  const controller = new AbortController();
  const f = fixture({
    state: probe({ packages: false, browserPath: "", geoip: false }),
    afterInstall: { packages: true },
  });
  const run = f.options.run;
  f.options.run = async (...args) => {
    const result = await run(...args);
    if (args[1][0] === "-m") controller.abort();
    return result;
  };
  f.options.signal = controller.signal;
  await assert.rejects(ensureCamoufoxSetup(f.options), { name: "AbortError" });
  assert.equal(f.calls.some(([kind]) => kind === "fetch"), false);
});

test("automatic data repair does not turn a working legacy browser into a package upgrade", async () => {
  const f = fixture({ currentVersion: "0.5.9", state: probe({ geoip: false }), afterFetch: { geoip: true } });
  const result = await ensureCamoufoxSetup({ ...f.options, missingOnly: true });
  assert.equal(f.calls.some(([kind]) => kind === "pip"), false);
  assert.equal(result.targetVersion, "0.5.9");
  assert.equal(result.state.geoip, true);
  await ensureCamoufoxSetup(f.options);
  assert.equal(f.calls.filter(([kind]) => kind === "pip").length, 1, "a confirmed update still upgrades legacy packages");
});

test("current packages with missing GeoIP data run repair without pip", async () => {
  const f = fixture({ state: probe({ browserPath: "", geoip: false }), afterFetch: { browser, geoip: true } });
  await ensureCamoufoxSetup(f.options);
  assert.equal(f.calls.some(([kind]) => kind === "pip"), false);
  assert.equal(f.calls.filter(([kind]) => kind === "fetch").length, 1);
});

test("package repair keeps a Camoucat newer than the release check target", async () => {
  const f = fixture({ state: probe({ packages: false }), currentVersion: "0.5.13", afterInstall: { packages: true } });
  await ensureCamoufoxSetup(f.options);
  const pip = f.calls.find(([kind]) => kind === "pip");
  assert.deepEqual(pip.slice(1), ["camoufox[geoip]>=0.5.11", "camoucat[geoip]>=0.5.12"]);
  assert.equal(f.calls.some(([kind]) => kind === "fetch"), false);
});

test("Stop marks only this fetch, never kills it on stale progress, and waits for it to finish", async () => {
  const markers = new Set();
  for (const phase of ["downloading", "installing"]) {
    const controller = new AbortController();
    const reports = [];
    let finished = false;
    const run = async (_python, _args, env, options) => {
      assert.equal(options.signal, undefined);
      const marker = env.NEXTBROWSER_CAMOUFOX_CANCEL_FILE;
      assert.ok(path.isAbsolute(marker));
      assert.equal(fs.existsSync(marker), false);
      markers.add(marker);
      options.onStderr(`NBC_CAMOUFOX_PROGRESS ${JSON.stringify({ phase, canCancel: phase === "downloading" })}\n`);
      controller.abort(); // Stderr may still say downloading even after extraction starts.
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(fs.existsSync(marker));
      finished = true;
      return { code: phase === "downloading" ? 130 : 0, stderr: "" };
    };
    await assert.rejects(runCamoufoxFetch({ python: "python", run, signal: controller.signal, onProgress: (p) => reports.push(p) }), { name: "AbortError" });
    assert.equal(finished, true);
    assert.equal(reports.at(-1).canCancel, phase === "downloading");
    for (const marker of markers) assert.equal(fs.existsSync(path.dirname(marker)), false);
  }
  assert.equal(markers.size, 2);
});

test("Stop does not hide an unrelated installation failure", async () => {
  const controller = new AbortController();
  const f = fixture({ state: probe({ geoip: false }) });
  const run = async () => {
    controller.abort();
    return { code: 1, stderr: "Checksum verification failed." };
  };
  f.options.signal = controller.signal;
  f.options.fetchBrowser = (python, options) => runCamoufoxFetch({ python, run, ...options });
  await assert.rejects(ensureCamoufoxSetup(f.options), /Checksum verification failed/);
});

test("fetch cleans its private cancellation directory on success and errors", async () => {
  for (const fail of [false, true]) {
    let directory;
    const run = async (_python, _args, env) => {
      directory = path.dirname(env.NEXTBROWSER_CAMOUFOX_CANCEL_FILE);
      assert.ok(fs.existsSync(directory));
      if (fail) throw new Error("spawn failed");
      return { code: 0, stderr: 'NBC_CAMOUFOX_PROGRESS {"phase":"installing"}\n' };
    };
    const fetch = runCamoufoxFetch({ python: "python", run });
    if (fail) await assert.rejects(fetch, /spawn failed/);
    else assert.equal((await fetch).stderr, "");
    assert.equal(fs.existsSync(directory), false);
  }
});
