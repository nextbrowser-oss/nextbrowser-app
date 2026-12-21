const fs = require("node:fs/promises");
const { writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { missingCamoufoxBase } = require("./camoufox-python.cjs");
const { assertRuntimeReleaseVersion, compareVersions } = require("./browser-runtime-updates.cjs");
const { CAMOUFOX_FETCH_PROGRESS_SCRIPT, camoufoxProgressReader, stripCamoufoxProgress } = require("./camoufox-progress.cjs");

const MIN_CAMOUFOX_SHIM_VERSION = "0.5.11";
const MIN_CAMOUCAT_VERSION = "0.5.12";

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = signal.reason instanceof Error ? signal.reason : new Error("Command cancelled.");
  if (error.name === "Error") error.name = "AbortError";
  throw error;
}

async function runCamoufoxFetch({ python, run, signal, onProgress = () => {} }) {
  throwIfAborted(signal);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-camoufox-fetch-"));
  const marker = path.join(directory, "stop");
  // Stderr can lag behind extraction. Only the worker knows when it is safe
  // to stop; neither Stop nor the deadline should terminate the process tree.
  const requestStop = () => {
    try { writeFileSync(marker, ""); }
    catch { /* If unavailable, wait for the worker and honor Stop on return. */ }
  };
  let timedOut = false;
  const deadline = setTimeout(() => { timedOut = true; requestStop(); }, 30 * 60 * 1000);
  signal?.addEventListener("abort", requestStop, { once: true });
  try {
    throwIfAborted(signal);
    onProgress({ phase: "downloading", percent: undefined, canCancel: true, message: "Checking and repairing Camoufox browser data…" });
    throwIfAborted(signal);
    const result = await run(python, ["-I", "-B", "-u", "-c", CAMOUFOX_FETCH_PROGRESS_SCRIPT],
      { NEXTBROWSER_CAMOUFOX_CANCEL_FILE: marker }, { onStderr: camoufoxProgressReader(onProgress) });
    // The worker acknowledges Stop with exit 130. A simultaneous real failure
    // (e.g. verification or activation) must still reach the coordinator.
    if (result.code === 130 || result.code === 0) {
      throwIfAborted(signal);
      if (timedOut) throw new Error("Camoufox download timed out.");
    }
    return { ...result, stderr: stripCamoufoxProgress(result.stderr) };
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", requestStop);
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function parseCamoufoxProbe(stdout) {
  const lines = String(stdout || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let data;
  try { data = JSON.parse(lines.at(-1) || ""); }
  catch { throw new Error("Camoufox Python probe did not return valid JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      typeof data.packages !== "boolean" || typeof data.browser !== "string" || typeof data.geoip !== "boolean" ||
      (data.upgradeForBrowser !== undefined && typeof data.upgradeForBrowser !== "boolean") ||
      (data.browser && !path.isAbsolute(data.browser))) {
    throw new Error("Camoufox Python probe returned an invalid setup status.");
  }
  return { packages: data.packages, browser: data.browser, geoip: data.geoip,
    ...(data.upgradeForBrowser ? { upgradeForBrowser: true } : {}) };
}

async function probeCamoufox({ python, readProbe, run, signal, platform = process.platform, stat }) {
  throwIfAborted(signal);
  const source = await readProbe();
  if (typeof source !== "string" || !source.trim()) throw new Error("Camoufox Python probe is missing or empty.");
  throwIfAborted(signal);
  const result = await run(python, ["-I", "-B", "-c", source], { timeoutMs: 30_000, signal });
  throwIfAborted(signal);
  if (!result || result.code !== 0) {
    if (await missingCamoufoxBase(result, platform, stat)) {
      return { packages: false, browser: "", geoip: false };
    }
    const detail = String(result?.stderr || result?.stdout || "").trim();
    throw new Error(`Camoufox Python probe failed${detail ? `: ${detail}` : ` (exit ${result?.code ?? "unknown"})`}.`);
  }
  return parseCamoufoxProbe(result.stdout);
}

async function readyCamoufoxExecutable(options) {
  const state = await probeCamoufox(options);
  return state.packages && state.browser && state.geoip ? state.browser : null;
}

async function ensureCamoufoxSetup({
  python,
  latestVersion,
  currentVersion = "",
  missingOnly = false,
  ensureVenv,
  readProbe,
  run,
  fetchBrowser,
  signal,
  onProgress = () => {},
}) {
  throwIfAborted(signal);
  const latest = assertRuntimeReleaseVersion(latestVersion);
  if (compareVersions(latest, MIN_CAMOUCAT_VERSION) < 0) {
    throw new Error(`Camoucat ${latest} is older than the supported ${MIN_CAMOUCAT_VERSION} release.`);
  }
  if (ensureVenv) python = await ensureVenv({ signal });
  throwIfAborted(signal);
  if (typeof python !== "string" || !python) throw new Error("Camoufox Python environment is unavailable.");

  let state = await probeCamoufox({ python, readProbe, run, signal });
  const installed = String(currentVersion || "").trim();
  // A launch-time database repair must not migrate a working legacy browser.
  const keepBrowser = missingOnly && state.packages && state.browser && installed;
  const needsPackages = !state.packages || state.upgradeForBrowser || !installed || (!keepBrowser && compareVersions(installed, latest) < 0);
  if (needsPackages) {
    throwIfAborted(signal);
    onProgress({ phase: "installing", percent: undefined, canCancel: false, message: "Installing the Camoufox Python packages. This step will finish before stopping." });
    const install = await run(python, [
      "-m", "pip", "install", "--disable-pip-version-check", "--upgrade",
      `camoufox[geoip]>=${MIN_CAMOUFOX_SHIM_VERSION}`,
      `camoucat[geoip]>=${latest}`,
    ], { timeoutMs: 30 * 60 * 1000 });
    if (install?.code !== 0) throw new Error(String(install?.stderr || install?.stdout || "Camoufox Python package installation failed.").trim());
    throwIfAborted(signal);
    state = await probeCamoufox({ python, readProbe, run, signal });
  }

  if (!state.packages) throw new Error("Camoufox package installation finished without the required imports and GeoIP extra.");
  if (state.upgradeForBrowser) throw new Error("Camoufox browser repair requires an updated package manager.");
  if (!state.browser || !state.geoip) {
    throwIfAborted(signal);
    const result = await fetchBrowser(python, { signal, onProgress });
    if (result?.code !== 0) throw new Error(String(result?.stderr || result?.stdout || "Camoufox browser data repair failed.").trim());
    throwIfAborted(signal);
    state = await probeCamoufox({ python, readProbe, run, signal });
  }
  if (!state.packages || !state.browser || !state.geoip) {
    throw new Error("Camoufox setup finished with missing package or browser data.");
  }
  return { python, state, targetVersion: keepBrowser ? installed : latest };
}

module.exports = {
  MIN_CAMOUFOX_SHIM_VERSION,
  MIN_CAMOUCAT_VERSION,
  runCamoufoxFetch,
  ensureCamoufoxSetup,
  parseCamoufoxProbe,
  probeCamoufox,
  readyCamoufoxExecutable,
};
