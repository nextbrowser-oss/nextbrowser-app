const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { userError } = require("./user-error.cjs");

const execFileAsync = promisify(execFile);

const RUNTIME_UPDATE_SOURCES = Object.freeze([
  {
    runtime: "clawbrowser",
    name: "Clawbrowser",
    releasePage: "https://github.com/clawbrowser/clawbrowser/releases/latest",
  },
  {
    runtime: "camoufox",
    name: "Camoufox",
    releasePage: "https://pypi.org/project/camoufox/",
  },
  {
    runtime: "dasbrowser",
    name: "DasBrowser",
    releasePage: "https://www.dasbrowser.com/download",
  },
]);

function normalizeVersion(value) {
  return String(value || "").trim().replace(/^v/i, "");
}

function assertRuntimeReleaseVersion(value) {
  const version = normalizeVersion(value);
  if (!/^\d+(?:\.\d+){1,3}(?:[-+.][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("The update source returned an invalid version.");
  }
  return version;
}

function selectAvailableRuntimeUpdates(status, requestedRuntimes, retryRuntimes = []) {
  const requested = new Set(Array.isArray(requestedRuntimes) ? requestedRuntimes.map(String) : []);
  const retry = new Set(retryRuntimes);
  return (status?.runtimes || []).filter((runtime) => (
    (runtime.status === "available" || runtime.status === "not-installed" || (runtime.status === "up-to-date" && retry.has(runtime.runtime)))
    && requested.has(runtime.runtime)
  ));
}

function conciseFailureMessage(error) {
  const message = String(error?.message || error || "The update process stopped unexpectedly.")
    .replace(/\s+/g, " ")
    .trim();
  return message.length > 240 ? `${message.slice(0, 237)}…` : message;
}

function classifyRuntimeUpdateFailure(error) {
  const message = conciseFailureMessage(error);
  const normalized = String(error?.message || error || "").toLowerCase();
  if (normalized.includes("github") && /rate limit|too many requests|\b429\b/.test(normalized)) {
    return { code: "UPDATE_GITHUB_RATE_LIMIT", category: "GitHub rate limit reached", retryable: true, message, recovery: "GitHub temporarily limited release requests. Try again later." };
  }
  // camoufox-python.cjs: no usable Python, and uv could not download one.
  if (/camoufox_python_missing/.test(normalized)) {
    return { code: "UPDATE_PYTHON_MISSING", category: "Python is missing", retryable: true, message, recovery: "Install Python 3.13 from python.org (on Windows, not the Microsoft Store version), then retry." };
  }
  if (/enospc|no space|disk full|not enough space/.test(normalized)) {
    return { code: "UPDATE_DISK_SPACE", category: "Not enough disk space", retryable: false, message, recovery: "Free up disk space, then try again." };
  }
  if (/eacces|eperm|permission denied|operation not permitted|administrator/.test(normalized)) {
    return { code: "UPDATE_PERMISSION", category: "Permission required", retryable: false, message, recovery: "Check that Nextbrowser can write to its application data, then try again." };
  }
  if (/could not confirm .*closed|could not verify .*session status|session status.*unavailable/.test(normalized)) {
    return { code: "UPDATE_RUNTIME_STATE_UNKNOWN", category: "Couldn't confirm profiles are closed", retryable: true, message, recovery: "Close every open Clawbrowser profile window, then try again." };
  }
  if (/ebusy|locked|in use|already running|still running|running browser|process.*running/.test(normalized)) {
    return { code: "UPDATE_RUNTIME_IN_USE", category: "Browser is still running", retryable: true, message, recovery: "Close this browser toolset completely, then retry." };
  }
  if (/timeout|timed out|fetch failed|network|econn|enotfound|eai_again|http\s*[45]\d\d|update source returned/.test(normalized)) {
    return { code: "UPDATE_NETWORK", category: "Connection problem", retryable: true, message, recovery: "Keep Nextbrowser open and check your internet connection, then retry." };
  }
  if (/invalid version|signature verification|release did not contain|installed version is still|not available for/.test(normalized)) {
    return { code: "UPDATE_RELEASE_VALIDATION", category: "Release verification failed", retryable: false, message, recovery: "Use the official manual update page below, or try again after a newer release is published." };
  }
  return { code: "UPDATE_UNKNOWN", category: "Update could not finish", retryable: true, message, recovery: "Keep Nextbrowser open, check disk space and your connection, then retry." };
}

function nextctlCommandData(result) {
  if (!result || Number(result.code) !== 0) return null;
  try {
    const parsed = JSON.parse(String(result.stdout || ""));
    if (parsed?.ok === false || parsed?.error) return null;
    return parsed?.data && typeof parsed.data === "object" ? parsed.data : parsed;
  } catch {
    return null;
  }
}

// Runtime replacement must fail closed when a persisted session cannot be
// classified. A missing runtime label is treated as Clawbrowser for active
// legacy sessions; stopped sessions and explicitly different runtimes are safe.
async function assertClawbrowserSessionsStopped({ sessionNames = [], statusSession, processIsAlive = async () => false }) {
  const names = [...new Set(sessionNames.map((name) => String(name || "").trim()).filter(Boolean))].sort();
  const active = [];
  const unavailable = [];
  await Promise.all(names.map(async (name) => {
    let data;
    try {
      data = nextctlCommandData(await statusSession(name));
    } catch {
      data = null;
    }
    const status = String(data?.status || "").trim().toLowerCase();
    if (!status || status === "unknown") {
      unavailable.push(name);
      return;
    }
    const runtime = String(data?.session?.runtime || "").trim().toLowerCase();
    if (runtime && runtime !== "clawbrowser") return;
    if (status !== "stopped") {
      active.push(name);
      return;
    }
    const pid = Number.parseInt(String(data?.pid || ""), 10);
    if (Number.isInteger(pid) && pid > 1) {
      try {
        if (await processIsAlive(pid)) active.push(name);
      } catch {
        unavailable.push(name);
      }
    }
  }));

  // The user closes these profiles and retries; both errors name profiles, so
  // they stay out of error reports.
  if (unavailable.length) {
    throw userError(`Nextbrowser could not confirm these profiles are fully closed: ${unavailable.sort().join(", ")}.`);
  }
  if (active.length) {
    throw userError(`Clawbrowser is still running in: ${active.sort().join(", ")}. Stop these profiles before installing the update; Nextbrowser did not close them automatically.`);
  }
}

function updateInstallMessage(completed, errors) {
  if (errors.length) {
    return completed.length
      ? "Some browser toolsets were updated, but others need attention."
      : "The browser toolset updates could not be installed.";
  }
  return `${completed.length === 1 ? "The browser toolset is" : "Browser toolsets are"} ready to use.`;
}

// Keep the multi-toolset update policy independent from Electron. This makes
// the important guarantee explicit: a failed runtime never prevents later,
// confirmed runtimes from being attempted.
async function installSelectedRuntimeUpdates({ requestedRuntimes, retryRuntimes = [], missingOnly = false, checkForUpdates, installRuntime, signal, onStatus = () => {} }) {
  const cancelled = (completed = [], runtimes = requestedRuntimes, errors = []) => {
    const result = { status: "cancelled", runtimes, completed, errors, canCancel: false, percent: undefined, currentRuntime: undefined, currentName: undefined, currentVersion: undefined, message: completed.length ? "Stopped. Completed updates were kept; remaining updates were cancelled." : "Update cancelled. You can try again from Settings." };
    onStatus(result);
    return result;
  };
  const fresh = await checkForUpdates();
  if (signal?.aborted) return cancelled();
  const updates = selectAvailableRuntimeUpdates(fresh, requestedRuntimes, retryRuntimes)
    .filter((update) => !missingOnly || update.status === "not-installed");
  if (!updates.length) {
    const requested = new Set(Array.isArray(requestedRuntimes) ? requestedRuntimes.map(String) : []);
    const failedChecks = (fresh?.runtimes || []).filter((runtime) => (
      requested.has(runtime.runtime) && ["error", "unavailable", "unknown"].includes(runtime.status)
    ));
    // A fresh check that failed is a real error, not a benign no-op. Surface it
    // so the renderer can offer retry instead of an "already up to date" notice.
    if (fresh?.status === "error" || failedChecks.length) {
      const result = {
        status: "failed",
        runtimes: failedChecks.length ? failedChecks.map((runtime) => runtime.runtime) : [...requested],
        completed: [],
        errors: failedChecks.map((runtime) => ({
          runtime: runtime.runtime,
          name: runtime.name,
          releasePage: runtime.releasePage,
          ...classifyRuntimeUpdateFailure(new Error(runtime.error || `Could not check ${runtime.name} for updates.`)),
        })),
        progress: 100,
        message: fresh?.message || "The selected browser toolsets could not be checked for updates.",
      };
      onStatus(result);
      return result;
    }
    // Nothing to install is a successful no-op, not a failure.
    const result = {
      status: "ready",
      runtimes: [],
      completed: [],
      errors: [],
      progress: 100,
      message: "The selected browser toolsets are already installed or up to date.",
    };
    onStatus(result);
    return result;
  }

  const runtimes = updates.map((runtime) => runtime.runtime);
  const completed = [];
  const requested = new Set(requestedRuntimes);
  const errors = (fresh?.runtimes || []).filter((runtime) => requested.has(runtime.runtime) && ["error", "unavailable", "unknown"].includes(runtime.status)).map((runtime) => ({
    runtime: runtime.runtime, name: runtime.name, releasePage: runtime.releasePage,
    ...classifyRuntimeUpdateFailure(new Error(runtime.error || runtime.availabilityMessage || `Could not check ${runtime.name} for updates.`)),
  }));
  onStatus({
    status: "installing",
    runtimes,
    completed: [],
    errors: [],
    currentRuntime: updates[0].runtime,
    currentName: updates[0].name,
    currentVersion: updates[0].latestVersion,
    total: updates.length,
    progress: 0,
    phase: "preparing",
    percent: undefined,
    canCancel: true,
    message: "Downloading the confirmed updates in the background.",
  });

  for (let index = 0; index < updates.length; index += 1) {
    if (signal?.aborted) break;
    const update = updates[index];
    const currentStatus = {
      status: "installing",
      runtimes,
      completed: [...completed],
      errors: [...errors],
      currentRuntime: update.runtime,
      currentName: update.name,
      currentVersion: update.latestVersion,
      total: updates.length,
      progress: Math.round((index / updates.length) * 100),
      phase: "preparing",
      percent: undefined,
      canCancel: true,
      message: `Installing ${update.name} ${update.latestVersion || "update"} in the background.`,
    };
    onStatus(currentStatus);
    try {
      await installRuntime(update, (patch) => onStatus({ ...currentStatus, ...patch }));
      completed.push(update.runtime);
    } catch (error) {
      if (signal?.aborted && (error?.name === "AbortError" || error?.code === "ABORT_ERR")) break;
      errors.push({
        runtime: update.runtime,
        name: update.name,
        releasePage: update.releasePage,
        ...classifyRuntimeUpdateFailure(error),
      });
    }
  }

  // A transient refresh failure must not turn completed updates into a failed
  // operation. The next hourly check will refresh the available versions.
  await checkForUpdates().catch(() => undefined);
  if (signal?.aborted && completed.length + errors.length < updates.length) return cancelled(completed, runtimes, errors);
  const result = {
    status: errors.length ? (completed.length ? "partial" : "failed") : "ready",
    runtimes,
    completed,
    errors,
    currentRuntime: undefined,
    currentName: undefined,
    currentVersion: undefined,
    total: updates.length,
    progress: 100,
    percent: undefined,
    canCancel: false,
    phase: undefined,
    message: updateInstallMessage(completed, errors),
  };
  onStatus(result);
  return result;
}

// Clawbrowser publishes platform-suffixed releases under a "v"-prefixed tag
// (e.g. v1.0.6-windows) while older plain versions use the bare tag (1.0.5).
// The asset URL must use the exact tag, but normalizeVersion strips the leading
// "v", which previously produced a 404 and a false "not available for this
// system" even though the platform asset existed.
function clawbrowserReleaseTag(version) {
  const release = assertRuntimeReleaseVersion(version);
  return /^\d+\.\d+(?:\.\d+)?-[a-z]/i.test(release) ? `v${release}` : release;
}

function clawbrowserReleaseAsset(platform, arch, version) {
  const release = assertRuntimeReleaseVersion(version);
  const tag = clawbrowserReleaseTag(release);
  let assetName = "";
  let kind = "tar";
  if (platform === "darwin" && arch === "arm64") assetName = "clawbrowser-macos-arm64.tar.gz";
  else if (platform === "linux" && arch === "x64") assetName = "clawbrowser-linux-x64.tar.gz";
  else if (platform === "linux" && arch === "arm64") assetName = "clawbrowser-linux-arm64.tar.gz";
  else if (platform === "win32" && arch === "x64") {
    assetName = "clawbrowser-win-amd64.zip";
    kind = "zip";
  }
  if (!assetName) throw new Error(`Clawbrowser updates are not available for ${platform}/${arch}.`);
  return {
    assetName,
    kind,
    url: `https://github.com/clawbrowser/clawbrowser/releases/download/${tag}/${assetName}`,
    version: release,
  };
}

async function installRuntimeUpdateWithVerification({ label, expectedVersion, attempts = 1, install, readInstalledVersion }) {
  const expected = assertRuntimeReleaseVersion(expectedVersion);
  let installed = "";
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await install(attempt);
    installed = normalizeVersion(await readInstalledVersion());
    if (installed && compareVersions(installed, expected) >= 0) return installed;
  }
  throw new Error(`${label} ${expected} downloaded, but the installed runtime version is still ${installed || "unknown"}.`);
}

function parsedVersion(value) {
  const normalized = normalizeVersion(value);
  const withoutBuild = normalized.split("+", 1)[0];
  const dash = withoutBuild.indexOf("-");
  const core = dash >= 0 ? withoutBuild.slice(0, dash) : withoutBuild;
  const prerelease = dash >= 0 ? withoutBuild.slice(dash + 1).split(".").filter(Boolean) : [];
  return {
    core: core.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease,
  };
}

function compareVersions(left, right) {
  const a = parsedVersion(left);
  const b = parsedVersion(right);
  const length = Math.max(a.core.length, b.core.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a.core[index] || 0) - (b.core[index] || 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  if (!a.prerelease.length && b.prerelease.length) return 1;
  if (a.prerelease.length && !b.prerelease.length) return -1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : null;
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : null;
    if (leftNumber !== null && rightNumber !== null) return leftNumber > rightNumber ? 1 : -1;
    if (leftNumber !== null) return -1;
    if (rightNumber !== null) return 1;
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

async function readJSON(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

// The Windows Clawbrowser installer (a Chromium mini_installer) reinstalls into
// the same folder without rewriting the release metadata, and different
// Clawbrowser releases can share one Chromium version. Its setup.exe copy is
// written on every install, so one newer than the metadata means the recorded
// version may be stale.
const WINDOWS_REINSTALL_SLACK_MS = 60_000;

async function windowsReinstalledAfterMetadata(installRoot, metadataRoot, metadata) {
  let recordedAt = Date.parse(metadata?.updated_at || "");
  if (!Number.isFinite(recordedAt)) {
    try {
      recordedAt = (await fs.stat(path.join(metadataRoot, ".clawbrowser-browser-release.json"))).mtimeMs;
    } catch {
      return false;
    }
  }
  let entries;
  try {
    entries = await fs.readdir(installRoot, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+(?:\.\d+){3}$/.test(entry.name)) continue;
    try {
      const { mtimeMs } = await fs.stat(path.join(installRoot, entry.name, "Installer", "setup.exe"));
      if (mtimeMs > recordedAt + WINDOWS_REINSTALL_SLACK_MS) return true;
    } catch {
      // This Chromium version folder has no installer copy.
    }
  }
  return false;
}

async function installedClawbrowserVersion(runtimeRoot, executablePath = "", platform = process.platform) {
  const managedRoot = path.join(runtimeRoot, "data");
  const managedMetadata = await readJSON(path.join(managedRoot, ".clawbrowser-browser-release.json"));
  // The installer verifies the managed copy before another runtime is selected.
  if (!executablePath) return normalizeVersion(managedMetadata?.version);

  const executable = path.resolve(executablePath);
  const macBundle = platform === "darwin" && executable.endsWith(`${path.sep}Contents${path.sep}MacOS${path.sep}Clawbrowser`)
    ? path.dirname(path.dirname(path.dirname(executable)))
    : "";
  const installRoot = macBundle ? path.dirname(macBundle) : path.dirname(executable);
  const roots = [...new Set([managedRoot, installRoot, path.dirname(installRoot)])];
  for (const root of roots) {
    const metadata = root === managedRoot ? managedMetadata : await readJSON(path.join(root, ".clawbrowser-browser-release.json"));
    const recordedPath = metadata?.browser_path ? path.resolve(metadata.browser_path) : "";
    const legacyManaged = !recordedPath && root === managedRoot && (installRoot === managedRoot || path.dirname(installRoot) === managedRoot);
    if (metadata?.version && (recordedPath === executable || (macBundle && recordedPath === macBundle) || legacyManaged)) {
      if (platform === "win32" && await windowsReinstalledAfterMetadata(installRoot, root, metadata)) return "";
      return normalizeVersion(metadata.version);
    }
  }

  // Manually copied macOS bundles may have no installer metadata. Their app
  // version is the Clawbrowser release; `--version` reports Chromium instead.
  if (macBundle) {
    try {
      const { stdout } = await execFileAsync("/usr/bin/plutil", [
        "-extract", "CFBundleShortVersionString", "raw", "-o", "-",
        path.join(macBundle, "Contents", "Info.plist"),
      ]);
      return normalizeVersion(stdout);
    } catch {
      // An unknown version must never be treated as an available update.
    }
  }
  return "";
}

async function installedCamoufoxVersion(runtimeRoot) {
  const venv = path.join(runtimeRoot, "sessions", "_camoufox", "venv");
  const candidates = [path.join(venv, "Lib", "site-packages")];
  try {
    const libEntries = await fs.readdir(path.join(venv, "lib"), { withFileTypes: true });
    for (const entry of libEntries) {
      if (entry.isDirectory() && /^python\d/i.test(entry.name)) {
        candidates.push(path.join(venv, "lib", entry.name, "site-packages"));
      }
    }
  } catch {
    // A missing venv means Camoufox has not been prepared on this machine.
  }
  for (const sitePackages of candidates) {
    try {
      const entries = await fs.readdir(sitePackages, { withFileTypes: true });
      const metadataDir = entries.find((entry) => entry.isDirectory() && /^camoufox-(.+)\.dist-info$/i.test(entry.name));
      const match = metadataDir?.name.match(/^camoufox-(.+)\.dist-info$/i);
      if (match) return normalizeVersion(match[1]);
    } catch {
      // Try the next platform-specific site-packages directory.
    }
  }
  return "";
}

async function fetchJSON(fetchImpl, url) {
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": "Nextbrowser-runtime-update-checker" },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Update source returned ${response.status}`);
  return response.json();
}

async function fetchText(fetchImpl, url) {
  const response = await fetchImpl(url, {
    headers: { Accept: "text/html", "User-Agent": "Nextbrowser-runtime-update-checker" },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Update source returned ${response.status}`);
  return response.text();
}

async function latestClawbrowserVersion(fetchImpl) {
  try {
    const release = await fetchJSON(fetchImpl, "https://api.github.com/repos/clawbrowser/clawbrowser/releases/latest");
    const version = normalizeVersion(release?.tag_name);
    if (version) return version;
  } catch {
    // The unauthenticated GitHub API is rate-limited per IP. The public latest
    // release redirect remains available and resolves to the same official tag.
  }
  const response = await fetchImpl("https://github.com/clawbrowser/clawbrowser/releases/latest", {
    headers: { Accept: "text/html", "User-Agent": "Nextbrowser-runtime-update-checker" },
    redirect: "follow",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Update source returned ${response.status}`);
  const finalTag = String(response.url || "").match(/\/releases\/tag\/([^/?#]+)/i)?.[1];
  const html = finalTag ? "" : await response.text();
  const htmlTag = html.match(/\/clawbrowser\/clawbrowser\/releases\/tag\/([^"'/?#]+)/i)?.[1];
  const version = normalizeVersion(decodeURIComponent(finalTag || htmlTag || ""));
  if (!version) throw new Error("Latest Clawbrowser release did not include a version");
  return version;
}

function clawbrowserPlatformAsset(platform, arch, version) {
  try {
    return clawbrowserReleaseAsset(platform, arch, version).assetName;
  } catch {
    return "";
  }
}

function missingClawbrowserAssetMessage(version, platform, arch) {
  return `Clawbrowser ${version} has no published download for ${platform}/${arch}. This app has no confirmed support date to show.`;
}

function compatibleClawbrowserRelease(release, platform, arch, latestVersion) {
  if (!release || release.draft || release.prerelease || !release.tag_name) return undefined;
  const version = assertRuntimeReleaseVersion(release.tag_name);
  const asset = clawbrowserReleaseAsset(platform, arch, version);
  const file = release.assets?.find((item) => item.name === asset.assetName);
  if (!file) return undefined;
  return {
    version,
    availability: "available",
    ...(file.digest ? { digest: file.digest } : {}),
    downloadUrl: `https://github.com/clawbrowser/clawbrowser/releases/download/${encodeURIComponent(release.tag_name)}/${asset.assetName}`,
    releasePage: `https://github.com/clawbrowser/clawbrowser/releases/tag/${encodeURIComponent(release.tag_name)}`,
    availabilityMessage: compareVersions(version, latestVersion) < 0
      ? `${version} is the latest published build for ${platform}/${arch}. Release ${latestVersion} does not include this platform.`
      : undefined,
  };
}

async function latestClawbrowserRelease(fetchImpl, platform, arch) {
  let release;
  let version = "";
  let tagName = "";
  try {
    release = await fetchJSON(fetchImpl, "https://api.github.com/repos/clawbrowser/clawbrowser/releases/latest");
    tagName = release?.tag_name || "";
    version = normalizeVersion(release?.tag_name);
    if (!version) throw new Error("Latest Clawbrowser release did not include a version");
  } catch {
    const response = await fetchImpl("https://github.com/clawbrowser/clawbrowser/releases/latest", {
      headers: { Accept: "text/html", "User-Agent": "Nextbrowser-runtime-update-checker" },
      redirect: "follow",
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error(`Update source returned ${response.status}`);
    const finalTag = String(response.url || "").match(/\/releases\/tag\/([^/?#]+)/i)?.[1];
    const html = finalTag ? "" : await response.text();
    const htmlTag = html.match(/\/clawbrowser\/clawbrowser\/releases\/tag\/([^"'/?#]+)/i)?.[1];
    tagName = decodeURIComponent(finalTag || htmlTag || "");
    version = normalizeVersion(tagName);
    if (!version) throw new Error("Latest Clawbrowser release did not include a version");
  }

  const assetName = clawbrowserPlatformAsset(platform, arch, version);
  if (!assetName) {
    return { version, availability: "unavailable", message: `Automatic Clawbrowser installation does not support ${platform}/${arch}. Supported: macOS Apple Silicon, Windows x64, Linux x64 and ARM64. This app has no confirmed support date to show.` };
  }
  if (Array.isArray(release?.assets)) {
    const current = compatibleClawbrowserRelease(release, platform, arch, version);
    if (current) return current;
    // Releases are not necessarily published for every supported OS. Search
    // stable releases instead of treating the global latest as an OS policy.
    for (let page = 1; page <= 3; page += 1) {
      const history = await fetchJSON(fetchImpl, `https://api.github.com/repos/clawbrowser/clawbrowser/releases?per_page=100&page=${page}`);
      if (!Array.isArray(history)) throw new Error("Could not check compatible Clawbrowser releases. Please retry.");
      const candidates = history.filter((item) => !item.draft && !item.prerelease)
        .sort((a, b) => compareVersions(b.tag_name, a.tag_name));
      for (const candidate of candidates) {
        const compatible = compatibleClawbrowserRelease(candidate, platform, arch, version);
        if (compatible) return compatible;
      }
      if (history.length < 100) break;
    }
    return { version, availability: "unavailable", message: `No compatible Clawbrowser build was found in published releases for ${platform}/${arch}. ${missingClawbrowserAssetMessage(version, platform, arch)}` };
  }

  // GitHub's release redirect does not expose assets. Confirm the exact archive
  // before offering an update so a rate-limited API cannot create a false Update
  // button for a platform omitted from this release.
  const archiveRelease = clawbrowserReleaseAsset(platform, arch, version);
  const downloadUrl = `https://github.com/clawbrowser/clawbrowser/releases/download/${encodeURIComponent(tagName)}/${archiveRelease.assetName}`;
  const response = await fetchImpl(downloadUrl, {
    method: "HEAD",
    headers: { Accept: "application/octet-stream", "User-Agent": "Nextbrowser-runtime-update-checker" },
    redirect: "follow",
    signal: AbortSignal.timeout(8_000),
  });
  if (response.ok) return { version, availability: "available", downloadUrl };
  if (response.status === 404) {
    // The API may be rate limited. The official release index and archive HEAD
    // requests still let us find a platform build without claiming it is absent.
    const html = await fetchText(fetchImpl, "https://github.com/clawbrowser/clawbrowser/releases");
    const tags = [...new Set([...html.matchAll(/\/clawbrowser\/clawbrowser\/releases\/tag\/([^"'/?#<>]+)/g)].map((match) => decodeURIComponent(match[1])))].slice(0, 20);
    for (const tag of tags) {
      if (!/^v?\d+(?:\.\d+){1,3}(?:[-+.][0-9A-Za-z.-]+)?$/.test(tag)) continue;
      const candidate = clawbrowserReleaseAsset(platform, arch, tag);
      const downloadUrl = `https://github.com/clawbrowser/clawbrowser/releases/download/${encodeURIComponent(tag)}/${candidate.assetName}`;
      const result = await fetchImpl(downloadUrl, { method: "HEAD", signal: AbortSignal.timeout(8_000) });
      if (result.ok) return { version: normalizeVersion(tag), availability: "available", downloadUrl, availabilityMessage: `${normalizeVersion(tag)} is the latest compatible build found for ${platform}/${arch}; release ${version} has no build for this platform.` };
      if (result.status !== 404) throw new Error(`Could not check compatible Clawbrowser download (${result.status}).`);
    }
    if (!tags.length) throw new Error("Could not read the Clawbrowser release history. Please retry.");
    return { version, availability: "unavailable", message: missingClawbrowserAssetMessage(version, platform, arch) };
  }
  throw new Error(`Update source could not verify the ${assetName} download (${response.status}).`);
}

async function latestCamoufoxVersion(fetchImpl) {
  const release = await fetchJSON(fetchImpl, "https://pypi.org/pypi/camoufox/json");
  const version = normalizeVersion(release?.info?.version);
  if (!version) throw new Error("Latest Camoufox package did not include a version");
  return version;
}

async function latestDasbrowserVersion(fetchImpl) {
  const html = await fetchText(fetchImpl, "https://www.dasbrowser.com/download");
  const versions = [...html.matchAll(/cdn\.dasbrowser\.com\/(\d+(?:\.\d+)+)\//gi)].map((match) => match[1]);
  if (!versions.length) throw new Error("DasBrowser download page did not include a release version");
  return versions.sort(compareVersions).at(-1);
}

function runtimeResult(source, currentVersion, latestVersion, error = "", installed = !!normalizeVersion(currentVersion)) {
  const current = installed ? normalizeVersion(currentVersion) : "";
  const latest = normalizeVersion(latestVersion);
  let status = installed ? "unknown" : "not-installed";
  if (error) status = "error";
  else if (current && latest) status = compareVersions(current, latest) < 0 ? "available" : "up-to-date";
  else if (current) status = "unknown";
  return {
    ...source,
    installed,
    status,
    currentVersion: current || undefined,
    latestVersion: latest || undefined,
    error: error || undefined,
  };
}

function missingDefaultBrowsers(check) {
  return (check.runtimes || []).filter((item) =>
    ["clawbrowser", "camoufox"].includes(item.runtime) &&
    (item.status === "not-installed" || (item.status === "error" && item.installed === false))
  ).map((item) => item.runtime);
}

async function clawbrowserReleaseForDesktop(fetchImpl, platform, arch, windowsBuild) {
  if (platform !== "win32" || arch !== "x64" || !windowsBuild) {
    return latestClawbrowserRelease(fetchImpl, platform, arch);
  }
  // The desktop installer pins the Windows engine published alongside it.
  // Offer a newer upstream engine as soon as it is available for Windows.
  const upstream = await latestClawbrowserRelease(fetchImpl, platform, arch).catch(() => undefined);
  const version = assertRuntimeReleaseVersion(windowsBuild.version);
  if (upstream?.availability === "available" && compareVersions(upstream.version, version) >= 0) return upstream;
  if (!/^v\d+\.\d+\.\d+$/.test(windowsBuild.tag) || !/^[a-f\d]{64}$/.test(windowsBuild.sha256)) {
    throw new Error("Invalid Windows Clawbrowser release metadata.");
  }
  const releases = "https://github.com/nextbrowser-oss/nextbrowser-app/releases";
  return {
    version, availability: "available", digest: `sha256:${windowsBuild.sha256}`,
    downloadUrl: `${releases}/download/${windowsBuild.tag}/clawbrowser-win-amd64.zip`,
    releasePage: `${releases}/tag/${windowsBuild.tag}`,
  };
}

async function checkBrowserRuntimeUpdates({ fetchImpl = fetch, runtimeRoot, clawbrowserExecutable = "", windowsClawbrowserBuild, readDasbrowserVersion = async () => "", isRuntimeInstalled = {}, platform = process.platform, arch = process.arch }) {
  const installed = {
    clawbrowser: await installedClawbrowserVersion(runtimeRoot, clawbrowserExecutable, platform),
    camoufox: await installedCamoufoxVersion(runtimeRoot),
    dasbrowser: normalizeVersion(await readDasbrowserVersion()),
  };
  const latestReaders = {
    clawbrowser: () => clawbrowserReleaseForDesktop(fetchImpl, platform, arch, windowsClawbrowserBuild),
    camoufox: () => latestCamoufoxVersion(fetchImpl),
    dasbrowser: () => latestDasbrowserVersion(fetchImpl),
  };
  const runtimes = await Promise.all(RUNTIME_UPDATE_SOURCES.map(async (source) => {
    try {
      const latest = await latestReaders[source.runtime]();
      if (source.runtime === "clawbrowser" && latest.availability === "unavailable") {
        const isInstalled = isRuntimeInstalled[source.runtime] ?? !!installed[source.runtime];
        return {
          ...runtimeResult(source, installed[source.runtime], "", "", isInstalled),
          status: isInstalled ? "unknown" : "unavailable",
          availabilityMessage: isInstalled ? `Installed${installed[source.runtime] ? ` ${installed[source.runtime]}` : ""}. ${latest.message}` : latest.message,
          installed: isInstalled,
        };
      }
      return {
        ...runtimeResult(source, installed[source.runtime], source.runtime === "clawbrowser" ? latest.version : latest, "", isRuntimeInstalled[source.runtime] ?? !!installed[source.runtime]),
        ...(source.runtime === "clawbrowser" ? { availabilityMessage: latest.availabilityMessage, downloadUrl: latest.downloadUrl, digest: latest.digest, releasePage: latest.releasePage || source.releasePage } : {}),
      };
    } catch (error) {
      return runtimeResult(source, installed[source.runtime], "", error?.message || String(error), isRuntimeInstalled[source.runtime] ?? !!installed[source.runtime]);
    }
  }));
  return {
    status: runtimes.some((runtime) => runtime.status === "error") ? "partial" : "ready",
    checkedAt: Date.now(),
    runtimes,
  };
}

module.exports = {
  RUNTIME_UPDATE_SOURCES,
  assertRuntimeReleaseVersion,
  assertClawbrowserSessionsStopped,
  checkBrowserRuntimeUpdates,
  clawbrowserReleaseAsset,
  classifyRuntimeUpdateFailure,
  compareVersions,
  compatibleClawbrowserRelease,
  installedCamoufoxVersion,
  installedClawbrowserVersion,
  installSelectedRuntimeUpdates,
  missingDefaultBrowsers,
  installRuntimeUpdateWithVerification,
  normalizeVersion,
  runtimeResult,
  selectAvailableRuntimeUpdates,
};
