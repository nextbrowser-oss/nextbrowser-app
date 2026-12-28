// Builds the Python environment (venv) the Camoufox runtime runs in, the
// same way nbc does (nextctl cmd/nbc/camoufox_runtime.go).
//
// A Python's own "success" is not enough. On Windows the Microsoft Store
// Python runs as a packaged app, and Windows redirects what it creates under
// AppData to that app's private folder: its `python -m venv` exits 0, but the
// venv is invisible to everyone else, so Scripts\python.exe "cannot be found".
// So a Store Python is never used, and a venv counts only once its own
// interpreter exists and starts. Without a usable Python, uv downloads its
// own Python 3.13 (only-managed: uv must not fall back to the same system
// Python).

// Prints where the interpreter really lives (the py launcher and the Store's
// aliases are only stubs) and exits 0 only for Python 3.11–3.13.
const CAMOUFOX_PYTHON_PROBE = "import sys; print('executable=' + sys.executable); print('prefix=' + sys.base_prefix); raise SystemExit(0 if (3, 11) <= sys.version_info[:2] < (3, 14) else 1)";

function camoufoxPythonCandidates(platform) {
  const candidates = [["python3.13"], ["python3.12"], ["python3.11"], ["python3"]];
  if (platform === "win32") candidates.push(["python"], ["py", "-3.13"], ["py", "-3.12"], ["py", "-3.11"]);
  return candidates;
}

function parseCamoufoxPythonProbe(stdout) {
  let executable = "";
  let prefix = "";
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const text = line.trim();
    if (text.startsWith("executable=")) executable = text.slice("executable=".length);
    else if (text.startsWith("prefix=")) prefix = text.slice("prefix=".length);
  }
  return { executable, prefix };
}

/** True for a path inside a Microsoft Store app, where the Store's Python lives. */
function isWindowsStorePython(file) {
  return String(file || "").replace(/\//g, "\\").toLowerCase().includes("\\windowsapps\\");
}

/** A failure the user fixes by installing Python (nbc's CAMOUFOX_PYTHON_MISSING). */
class CamoufoxPythonMissingError extends Error {
  constructor(causes) {
    super(`CAMOUFOX_PYTHON_MISSING: Camoufox needs Python 3.11–3.13, and it could not be downloaded automatically. Install Python 3.13 from https://www.python.org/downloads/ (on Windows, not the Microsoft Store version), or check that this computer can reach github.com, then try again. (${causes.join("; ")})`);
    this.name = "CamoufoxPythonMissingError";
    this.code = "CAMOUFOX_PYTHON_MISSING";
  }
}

function outputOf(result) {
  return String(result?.stderr || result?.stdout || "").trim().slice(0, 300);
}

// A Windows venv contains a redirector, not the interpreter itself. It can
// remain on disk after Python is uninstalled. Do not rebuild on generic errors.
async function missingCamoufoxBase(result, platform, stat = require("node:fs/promises").stat) {
  if (platform !== "win32" || result?.code !== 103) return false;
  // The Windows error suffix is localized. Only a confirmed missing local
  // Python executable is grounds to replace the environment.
  const match = /^(?:did not find executable at|no python at) ['"]([a-z]:[\\/][^"\r\n]*?python\.exe)['"]/i.exec(outputOf(result));
  if (!match) return false;
  try { await stat(match[1]); return false; }
  catch (error) { return error?.code === "ENOENT"; }
}

/**
 * Ensures the venv interpreter at `venvPython` is usable, preserving an
 * existing working interpreter and replacing a missing or known unsupported
 * one. Programs are reached only through the arguments, so tests can play a
 * Windows machine with a Store Python or no network.
 *
 * run(file, args, { timeoutMs }) resolves to { code, stdout, stderr };
 * exists(file) tells whether a file is there; remove(dir) deletes a folder;
 * uvVenv(args, { signal }) downloads uv if needed and runs it with these arguments.
 */
function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = signal.reason instanceof Error ? signal.reason : new Error("Command cancelled.");
  if (error.name === "Error") error.name = "AbortError";
  throw error;
}

async function createCamoufoxVenv({ platform, venv, venvPython, run, exists, remove, uvVenv, signal, stat }) {
  const causes = [];
  const interpreterProbe = async () => {
    if (!(await exists(venvPython))) return { present: false };
    try {
      return { present: true, result: await run(venvPython, ["-c", CAMOUFOX_PYTHON_PROBE], { timeoutMs: 30_000, signal }) };
    } catch (error) {
      return { present: true, error };
    }
  };
  const unsupported = (result) => {
    if (result?.code !== 1) return false;
    const parsed = parseCamoufoxPythonProbe(result.stdout);
    return !!parsed.executable && !!parsed.prefix;
  };
  const existing = await interpreterProbe();
  throwIfAborted(signal);
  if (existing.present) {
    if (existing.result?.code === 0) return;
    if (existing.error || (!unsupported(existing.result) && !(await missingCamoufoxBase(existing.result, platform, stat)))) {
      const detail = outputOf(existing.result) || String(existing.error?.message || `exit ${existing.result?.code ?? "unknown"}`);
      throw new Error(`Could not verify the existing Camoufox Python interpreter: ${detail}`);
    }
    // A Python version probe prints its executable and prefix before exiting 1
    // for a known unsupported version. Other failures can be transient; keep
    // the user's working environment intact.
  }
  throwIfAborted(signal);
  await remove(venv);

  // A venv-making command counts only when its interpreter starts.
  const makeVenv = async (label, attempt) => {
    const result = await attempt().catch((error) => ({ code: -1, stderr: String(error?.message || error) }));
    if (signal?.aborted) {
      if (result.code !== 0) await remove(venv);
      throwIfAborted(signal);
    }
    const interpreter = result.code === 0 ? await interpreterProbe() : null;
    if (interpreter?.present && (interpreter.error || ![0, 1].includes(interpreter.result?.code) ||
        (interpreter.result?.code === 1 && !unsupported(interpreter.result)))) {
      const detail = outputOf(interpreter.result) || String(interpreter.error?.message || `exit ${interpreter.result?.code ?? "unknown"}`);
      throw new Error(`Could not verify the created Camoufox Python interpreter: ${detail}`);
    }
    if (interpreter?.result?.code === 0) {
      throwIfAborted(signal);
      return true;
    }
    causes.push(result.code === 0
      ? `${label} created a venv, but ${venvPython} is missing or does not start`
      : `create a venv with ${label}: ${outputOf(result) || `exit ${result.code}`}`);
    await remove(venv);
    throwIfAborted(signal);
    return false;
  };

  let skippedStore = false;
  let base = "";
  for (const [command, ...prefixArgs] of camoufoxPythonCandidates(platform)) {
    throwIfAborted(signal);
    const probe = await run(command, [...prefixArgs, "-c", CAMOUFOX_PYTHON_PROBE], { timeoutMs: 30_000, signal }).catch(() => null);
    throwIfAborted(signal);
    if (!probe || probe.code !== 0) continue;
    const { executable, prefix } = parseCamoufoxPythonProbe(probe.stdout);
    if (!executable) continue;
    if (platform === "win32" && (isWindowsStorePython(executable) || isWindowsStorePython(prefix))) {
      skippedStore = true;
      continue;
    }
    base = executable;
    break;
  }
  if (base) {
    if (await makeVenv(base, () => run(base, ["-m", "venv", venv], { timeoutMs: 120_000 }))) return;
  } else {
    causes.push(skippedStore
      ? "only a Microsoft Store Python 3.11–3.13 is installed, and a venv it creates cannot be used"
      : "Python 3.11–3.13 is not installed");
  }
  if (await makeVenv("uv", () => uvVenv(["venv", "--seed", "--python", "3.13", "--python-preference", "only-managed", venv], { signal }))) return;
  throwIfAborted(signal);
  throw new CamoufoxPythonMissingError(causes);
}

module.exports = {
  CAMOUFOX_PYTHON_PROBE,
  CamoufoxPythonMissingError,
  camoufoxPythonCandidates,
  createCamoufoxVenv,
  missingCamoufoxBase,
  isWindowsStorePython,
  parseCamoufoxPythonProbe,
};
