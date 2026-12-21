const { spawn } = require("node:child_process");

const activeCommands = new Map();
const DEFAULT_MAX_BUFFER = 32 * 1024 * 1024;
const MIN_TIMEOUT_MS = 1_000;
// `nextctl update` and `nextctl install` download the browser (150 MB on
// Windows) and legitimately need up to fifteen minutes on slow networks; the
// store requests that budget explicitly, so the cap must not clamp it.
const MAX_TIMEOUT_MS = 15 * 60 * 1_000;
const EXIT_DRAIN_MS = 100;

function normalizedRequestId(value) {
  const id = String(value || "").trim();
  return id ? id.slice(0, 128) : "";
}

function normalizedTimeout(value) {
  const timeout = Number(value);
  if (!Number.isFinite(timeout) || timeout <= 0) return undefined;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(timeout)));
}

function terminateCommandTree(child, { platform = process.platform, kill = process.kill, spawnProcess = spawn, signal = "SIGTERM" } = {}) {
  if (!child?.pid || child.pid <= 1) {
    try { return child?.kill(signal) ?? false; } catch { return false; }
  }
  if (platform === "win32") {
    try {
      const killer = spawnProcess("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      // Keep the parent alive until taskkill has enumerated its descendants.
      // Only fall back to terminating the parent if the tree kill fails.
      const fallback = () => {
        if (child.exitCode != null || child.signalCode != null || child.killed) return;
        try { child.kill(signal); } catch { /* already exited */ }
      };
      killer.once?.("error", fallback);
      killer.once?.("exit", (code) => { if (code !== 0) fallback(); });
      killer.unref?.();
      return true;
    } catch {
      try { return child.kill(signal); } catch { return false; }
    }
  }
  try {
    kill(-child.pid, signal);
    return true;
  } catch {
    try { return child.kill(signal); } catch { return false; }
  }
}

function cancelCommand(requestId) {
  const id = normalizedRequestId(requestId);
  const active = activeCommands.get(id);
  if (!active || active.cancelled || active.timedOut) return false;
  active.cancelled = true;
  terminateCommandTree(active.child);
  return true;
}

function cancelAllCommands() {
  for (const id of activeCommands.keys()) cancelCommand(id);
}

function runCommand(file, args, options = {}) {
  const requestId = normalizedRequestId(options.requestId);
  const timeoutMs = normalizedTimeout(options.timeoutMs);
  if (options.signal?.aborted) {
    return Promise.resolve({ code: -1, stdout: "", stderr: "Command cancelled." });
  }
  if (requestId) cancelCommand(requestId);

  return new Promise((resolve) => {
    const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
    const active = { child: null, cancelled: false, timedOut: false };
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: options.windowsHide ?? true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    active.child = child;
    if (requestId) activeCommands.set(requestId, active);
    let stdout = "";
    let stderr = "";
    let settled = false;
    let spawnError = false;
    let exitSignal = null;
    let exitTimer;
    let timeoutTimer;
    const abortListener = () => {
      if (settled || active.cancelled || active.timedOut) return;
      active.cancelled = true;
      terminateCommandTree(child);
    };
    const append = (current, chunk) => {
      const next = current + chunk.toString();
      if (Buffer.byteLength(next) <= maxBuffer) return next;
      if (active.cancelled || active.timedOut) return current;
      active.cancelled = true;
      terminateCommandTree(child);
      return next.slice(-maxBuffer);
    };
    const finish = (code, errorMessage = "") => {
      if (settled) return;
      settled = true;
      if (exitTimer) clearTimeout(exitTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      options.signal?.removeEventListener("abort", abortListener);
      if (requestId && activeCommands.get(requestId) === active) activeCommands.delete(requestId);
      let detail = errorMessage || stderr;
      if (active.timedOut && timeoutMs) detail = `Command timed out after ${Math.ceil(timeoutMs / 1_000)} seconds.`;
      else if (active.cancelled) detail = detail || "Command cancelled.";
      // The result shape is unchanged; how the process ended goes to an
      // optional observer (error reporting tells a cancel from a crash).
      try {
        options.onSettled?.({ cancelled: active.cancelled && !active.timedOut, timedOut: active.timedOut, spawnError, signal: exitSignal });
      } catch { /* an observer must not affect the command */ }
      resolve({ stdout, stderr: detail, code: active.cancelled || active.timedOut ? -1 : code });
    };
    child.stdout.on("data", (chunk) => {
      if (settled) return;
      stdout = append(stdout, chunk);
      try { options.onStdout?.(chunk.toString()); } catch { /* observers do not affect the command */ }
    });
    child.stderr.on("data", (chunk) => {
      if (settled) return;
      stderr = append(stderr, chunk);
      try { options.onStderr?.(chunk.toString()); } catch { /* observers do not affect the command */ }
    });
    child.once("error", (error) => {
      spawnError = true;
      finish(-1, error.message);
    });
    child.once("exit", (code, signal) => {
      exitSignal = signal || null;
      // Detached browser/streaming children may inherit stdout. Waiting for
      // their pipes to close leaves an already-finished profile launch stuck
      // on Starting, so drain only the direct child's final output briefly.
      exitTimer = setTimeout(() => finish(code ?? -1), EXIT_DRAIN_MS);
    });
    child.once("close", (code) => finish(code ?? -1));
    if (options.signal) {
      options.signal.addEventListener("abort", abortListener, { once: true });
      if (options.signal.aborted) abortListener();
    }
    if (timeoutMs) {
      timeoutTimer = setTimeout(() => {
        if (active.cancelled || settled) return;
        active.timedOut = true;
        terminateCommandTree(child);
      }, timeoutMs);
    }
  });
}

module.exports = {
  cancelAllCommands,
  cancelCommand,
  runCommand,
  terminateCommandTree,
};
