const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { resolveMultiloginApp } = require("./multilogin-app.cjs");

const execFileAsync = promisify(execFile);

// WKWebView stores localStorage as SQLite ItemTable rows. Values are normally UTF-16LE,
// while older WebKit layouts can contain UTF-8 blobs. Keep the decoder defensive: a bad
// row must not become a session candidate.
const ORIGIN_PATTERN = /wails(?:\.localhost)?|app\.multilogin\.com/i;
const SESSION_FIELDS = ["idToken", "accessToken", "refreshToken", "LastAuthUser"];

function decodeWebKitValue(value) {
  if (typeof value === "string") return value;
  const buffer = Buffer.from(value || "");
  if (!buffer.length) return "";
  let utf16 = false;
  if (buffer.length % 2 === 0) {
    let zeroHighBytes = 0;
    for (let at = 1; at < buffer.length; at += 2) {
      if (buffer[at] === 0) zeroHighBytes += 1;
    }
    utf16 = zeroHighBytes >= Math.max(1, Math.floor(buffer.length / 4));
  }
  const text = utf16 ? buffer.toString("utf16le") : buffer.toString("utf8");
  return text.replace(/\0+$/, "");
}

function sessionField(key) {
  if (key === "token") return "apiToken";
  if (key === "refresh_token") return "apiRefreshToken";
  if (key === "email") return "email";
  if (!key.startsWith("CognitoIdentityServiceProvider.")) return null;
  return SESSION_FIELDS.find((field) => key.endsWith(`.${field}`)) || null;
}

async function storageFiles(root) {
  const found = [];
  async function walk(dir, depth) {
    if (depth > 12) return;
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(target, depth + 1);
      } else if (entry.isFile() && (entry.name === "localstorage.sqlite3" || entry.name.endsWith(".localstorage"))) {
        found.push(target);
      }
    }
  }
  await walk(root, 0);
  return found;
}

async function hasMultiloginOrigin(file) {
  // Modern WebKit keeps a binary origin sidecar next to LocalStorage. Older
  // .localstorage files encode the origin in their filename.
  const originPath = path.join(path.dirname(path.dirname(file)), "origin");
  try {
    const origin = await fs.readFile(originPath);
    return ORIGIN_PATTERN.test(origin.toString("latin1"));
  } catch (error) {
    if (error.code !== "ENOENT") return false;
  }
  if (path.basename(file).endsWith(".localstorage")) return ORIGIN_PATTERN.test(path.basename(file));
  // A bundle-specific root is already a Multilogin container; lack of an origin
  // sidecar is common in older WebKit versions.
  return true;
}

async function readWebKitDatabase(file) {
  const { DatabaseSync } = require("node:sqlite");
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-mlx-webkit-"));
  let db;
  try {
    const copy = path.join(temp, path.basename(file));
    await fs.copyFile(file, copy);
    for (const suffix of ["-wal", "-shm"]) {
      try { await fs.copyFile(`${file}${suffix}`, `${copy}${suffix}`); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    db = new DatabaseSync(copy, { readOnly: true, allowExtension: false });
    db.exec("PRAGMA trusted_schema=OFF");
    const scanned = {};
    for (const row of db.prepare("SELECT key, value FROM ItemTable").iterate()) {
      const field = sessionField(String(row.key || ""));
      if (!field) continue;
      const value = decodeWebKitValue(row.value);
      if (!value) continue;
      scanned[field] = [...(scanned[field] || []), value];
    }
    return Object.keys(scanned).length ? scanned : null;
  } catch {
    return null;
  } finally {
    db?.close();
    await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function readWebKitSession(root) {
  const scanned = {};
  for (const file of await storageFiles(root)) {
    if (!await hasMultiloginOrigin(file)) continue;
    const part = await readWebKitDatabase(file);
    if (!part) continue;
    for (const [field, values] of Object.entries(part)) {
      scanned[field] = [...(scanned[field] || []), ...values];
    }
  }
  return Object.keys(scanned).length ? scanned : null;
}

async function readBundleIdentifier(appPath) {
  const infoPath = path.join(appPath, "Contents", "Info.plist");
  let raw;
  try { raw = await fs.readFile(infoPath); }
  catch { return ""; }
  const xml = raw.toString("utf8");
  const match = xml.match(/<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/i);
  if (match) return match[1].trim();
  // Binary plists are read by the macOS plutil tool. XML fixtures and older
  // installations are handled by the expression above without a subprocess.
  try {
    const { stdout } = await execFileAsync(
      "plutil",
      ["-extract", "CFBundleIdentifier", "raw", "-o", "-", infoPath],
      { timeout: 4000 },
    );
    return String(stdout).trim();
  } catch {
    return "";
  }
}

async function findMultiloginWebKitSession({ homeDir, env = {} }) {
  const appPath = await resolveMultiloginApp({ platform: "darwin", homeDir, env });
  if (!appPath) return null;
  const bundleId = await readBundleIdentifier(appPath);
  const webkitRoot = path.join(homeDir, "Library", "WebKit");
  const roots = new Set([path.join(webkitRoot, "WebsiteData")]);
  if (bundleId) roots.add(path.join(webkitRoot, bundleId));
  if (!bundleId) {
    // If Info.plist cannot be read, only consider directories explicitly named
    // after Multilogin instead of scanning every application's WebKit data.
    let entries;
    try { entries = await fs.readdir(webkitRoot, { withFileTypes: true }); }
    catch { entries = []; }
    for (const entry of entries) {
      if (entry.isDirectory() && /multilogin|mlx/i.test(entry.name)) {
        roots.add(path.join(webkitRoot, entry.name));
      }
    }
  }
  const scanned = {};
  for (const root of roots) {
    const part = await readWebKitSession(root);
    if (!part) continue;
    for (const [field, values] of Object.entries(part)) {
      scanned[field] = [...(scanned[field] || []), ...values];
    }
  }
  return Object.keys(scanned).length ? scanned : null;
}

module.exports = {
  decodeWebKitValue,
  findMultiloginWebKitSession,
  readBundleIdentifier,
  readWebKitSession,
  sessionField,
  storageFiles,
};
