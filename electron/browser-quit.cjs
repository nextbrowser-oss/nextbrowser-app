const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");

// Browsers nextctl starts on this computer. "chromium" is how it stores
// DasBrowser. CDP, AdsPower and Multilogin sessions belong to other programs.
const LOCAL_RUNTIMES = new Set(["clawbrowser", "camoufox", "chromium"]);

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

// Sessions whose recorded process still exists. The pid may have been reused,
// so this only saves asking nextctl about profiles that are surely closed.
async function liveLocalSessions(stateRoot, isAlive = processAlive) {
  const entries = await fs.readdir(stateRoot, { withFileTypes: true }).catch(() => []);
  const sessions = await Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => {
    const text = await fs.readFile(path.join(stateRoot, entry.name, "state.env"), "utf8").catch(() => "");
    const value = key => text.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1].trim() || "";
    const pid = Number(value("pid"));
    const runtime = value("runtime") || "clawbrowser";
    if (!LOCAL_RUNTIMES.has(runtime) || !Number.isInteger(pid) || pid <= 1 || !isAlive(pid)) return null;
    return { profile: value("session_name") || entry.name, runtime };
  }));
  return sessions.filter(Boolean);
}

// The browser processes that use a profile directory inside sessionsRoot,
// without the helper processes they own.
function browsersUsing(sessionsRoot, psOutput) {
  const markers = ["--user-data-dir=", "--profile-dir ", "-profile "].map(flag => ` ${flag}${sessionsRoot}${path.sep}`);
  const found = String(psOutput).split("\n").flatMap(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    return match && markers.some(marker => match[3].includes(marker)) ? [{ pid: Number(match[1]), ppid: Number(match[2]) }] : [];
  });
  const pids = new Set(found.map(item => item.pid));
  return found.filter(item => !pids.has(item.ppid)).map(item => item.pid);
}

function listProcesses() {
  return new Promise(resolve => {
    execFile("ps", ["-axww", "-o", "pid=,ppid=,command="], { maxBuffer: 32 * 1024 * 1024, timeout: 2_000 },
      (error, stdout) => resolve(error ? "" : stdout));
  });
}

function signal(pid, name) {
  try { process.kill(pid, name); } catch { /* Already closed. */ }
}

// A launch cancelled halfway has a browser but no state file yet, and a hung
// browser no longer answers nextctl. Both are found by their profile directory.
async function closeLeftovers(sessionsRoot, graceMs) {
  const pids = browsersUsing(sessionsRoot, await listProcesses());
  for (const pid of pids) signal(pid, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (pids.some(processAlive) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (!pids.some(processAlive)) return;
  const remaining = new Set(browsersUsing(sessionsRoot, await listProcesses()));
  for (const pid of pids) if (remaining.has(pid)) signal(pid, "SIGKILL");
}

/**
 * Closes every local browser of this Nextbrowser data folder. Never rejects,
 * and always settles, so a stuck browser or CLI cannot keep the app open.
 * `nextctl(args, timeoutMs)` runs the CLI and resolves with { code, stdout }.
 */
async function stopLocalBrowsers({
  runtimeRoot, nextctl, isAlive, platform = process.platform, warn = console.warn,
  stopTimeoutMs = 8_000, graceMs = 2_000,
}) {
  const stopSession = async ({ profile, runtime }) => {
    const target = ["--profile", profile, "--runtime", runtime, "--format", "json"];
    const status = await nextctl(["status", ...target], 5_000);
    // `nextctl stop` signals the recorded pid unchecked; it must be our browser.
    if (status.code !== 0 || JSON.parse(status.stdout).data?.status !== "running") return;
    const result = await nextctl(["stop", ...target], stopTimeoutMs);
    if (result.code !== 0) throw new Error(`nextctl stop exited with code ${result.code}`);
  };
  let timer;
  try {
    const sessions = await liveLocalSessions(path.join(runtimeRoot, "state"), isAlive);
    const stopping = Promise.all(sessions.map(session => stopSession(session)
      .catch(error => warn("[quit] could not stop a browser", error.message))));
    await Promise.race([stopping, new Promise(resolve => { timer = setTimeout(resolve, stopTimeoutMs); })]);
    if (platform !== "win32") await closeLeftovers(path.join(runtimeRoot, "sessions"), graceMs);
  } catch (error) {
    warn("[quit] could not stop browsers", error.message);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { browsersUsing, liveLocalSessions, stopLocalBrowsers };
