// A cloud phone's card preview. Its full-resolution PNG screenshot is 0.2–1.4 MB
// over a 70–170 KB/s link, and every nbc call signs in to Multilogin first. Once
// `nbc mobile adb connect` has authenticated ADB, a frame comes straight from adb
// instead: screenrecord encodes a small H.264 picture on the phone (3–9 KB),
// and the renderer decodes it.

const { spawn } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const { launchable, resolveBinary } = require("./binary-resolver.cjs");

// Cloud phones are reached over TCP; anything else is refused before adb runs.
const SERIAL = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?:\d{1,5}$/;
const FRAME_WIDTH = 240;
const MAX_FRAME_BYTES = 512 * 1024;
const FRAME_TIMEOUT_MS = 15_000;
const SIZE_TIMEOUT_MS = 10_000;

function validSerial(serial) {
  return typeof serial === "string" && SERIAL.test(serial) && Number(serial.split(":").pop()) <= 65535;
}

/** adb from MULTILOGIN_ADB_BIN (as nbc reads it), the Android SDK, or PATH. */
function resolveAdb({ env = process.env, homeDir = os.homedir(), platform = process.platform } = {}) {
  const name = platform === "win32" ? "adb.exe" : "adb";
  const candidates = [
    env.MULTILOGIN_ADB_BIN,
    ...[env.ANDROID_HOME, env.ANDROID_SDK_ROOT].filter(Boolean).map((root) => path.join(root, "platform-tools", name)),
    platform === "darwin" ? path.join(homeDir, "Library", "Android", "sdk", "platform-tools", name) : undefined,
    platform === "win32" && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", name) : undefined,
    platform === "linux" ? path.join(homeDir, "Android", "Sdk", "platform-tools", name) : undefined,
  ].filter(Boolean);
  return candidates.find((file) => launchable(file, platform)) ?? resolveBinary("adb", { env, homeDir, platform });
}

/** The phone's screen size from `wm size`; an override (a resized display) wins. */
function parseScreenSize(output) {
  const text = String(output || "");
  const match = text.match(/Override size:\s*(\d+)x(\d+)/) ?? text.match(/Physical size:\s*(\d+)x(\d+)/);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
}

/** A small frame in the screen's proportions; encoders want both sides in multiples of 16. */
function frameSize(screen) {
  const ratio = screen && screen.width > 0 && screen.height > 0 ? screen.height / screen.width : 2;
  return { width: FRAME_WIDTH, height: Math.max(16, Math.round(FRAME_WIDTH * ratio / 16) * 16) };
}

function frameArgs(serial, size) {
  if (!validSerial(serial)) throw new Error("Invalid cloud phone ADB address.");
  const command = `screenrecord --size ${size.width}x${size.height} --bit-rate 300000 --time-limit 1 --output-format=h264 -`;
  return ["-s", serial, "exec-out", command];
}

/** Runs adb and collects raw stdout bytes, bounded in size and time. */
function runAdb(adb, args, { spawnImpl = spawn, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(adb, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let size = 0;
    let stderr = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => { child.kill(); finish(new Error("adb did not answer in time.")); }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) { child.kill(); finish(new Error("adb returned too much data.")); return; }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.on("error", (error) => finish(error));
    child.on("close", (code) => {
      if (code === 0) finish(null, Buffer.concat(chunks));
      else finish(new Error(stderr.trim() || `adb exited with code ${code}.`));
    });
  });
}

function createCloudPhoneFrames({ adbPath = resolveAdb, spawnImpl = spawn } = {}) {
  const sizes = new Map();
  let adb;
  async function capture(serial) {
    if (!validSerial(serial)) throw new Error("Invalid cloud phone ADB address.");
    adb ??= typeof adbPath === "function" ? adbPath() : adbPath;
    if (!adb) throw new Error("adb is not installed.");
    if (!sizes.has(serial)) {
      const output = await runAdb(adb, ["-s", serial, "shell", "wm", "size"], { spawnImpl, timeoutMs: SIZE_TIMEOUT_MS, maxBytes: 4096 });
      sizes.set(serial, frameSize(parseScreenSize(output.toString("utf8"))));
    }
    const frame = await runAdb(adb, frameArgs(serial, sizes.get(serial)), { spawnImpl, timeoutMs: FRAME_TIMEOUT_MS, maxBytes: MAX_FRAME_BYTES });
    if (!frame.length) throw new Error("The phone returned an empty frame.");
    return frame;
  }
  return { capture, forget: (serial) => sizes.delete(serial) };
}

module.exports = { createCloudPhoneFrames, frameArgs, frameSize, parseScreenSize, resolveAdb, validSerial };
