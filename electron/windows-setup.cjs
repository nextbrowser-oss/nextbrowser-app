const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const { createHash } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");

const runtimes = ["clawbrowser", "camoufox", "dasbrowser"];
const preferencesFile = "windows-setup.json";

function sessionDirectory(argv, temp = os.tmpdir()) {
  const id = argv.find(arg => /^--windows-setup=[0-9a-f]{32}$/i.test(arg));
  return id && path.join(temp, "nextbrowser-setup-" + id.split("=")[1]);
}

async function verifyArchive(file, expected) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (digest.digest("hex") !== expected) throw Error("Clawbrowser archive SHA-256 mismatch");
}

async function testBrowser(runtime, executable) {
  if (!executable) throw Error("Browser executable was not found");
  const { chromium, firefox } = require("playwright-core");
  const engine = runtime === "camoufox" ? firefox : chromium;
  const browser = await engine.launch({
    executablePath: executable, headless: true, timeout: 30000,
    ...(engine === chromium ? { chromiumSandbox: true } : {}),
  });
  try {
    const page = await browser.newPage();
    await page.goto("data:text/html,<title>Nextbrowser</title><main>Ready</main>", { timeout: 10000 });
    if (await page.locator("main").innerText({ timeout: 5000 }) !== "Ready") throw Error("Test page did not render");
  } finally {
    await browser.close();
  }
}
async function writeJson(file, value) {
  await fs.writeFile(file + ".new", JSON.stringify(value), "utf8");
  await fs.rename(file + ".new", file);
}

async function runSetup({ folder, userData, setConsent, install, resolve, test = testBrowser, progress }) {
  const options = JSON.parse((await fs.readFile(path.join(folder, "options.json"), "utf8")).replace(/^\uFEFF/, ""));
  if (!Array.isArray(options.runtimes) || !options.runtimes.every(id => runtimes.includes(id)) ||
      (typeof options.diagnostics !== "boolean" && options.diagnostics !== null)) throw Error("Invalid setup options");
  const selected = [...new Set(["clawbrowser", ...options.runtimes])];
  if (options.diagnostics !== null) setConsent(options.diagnostics);
  await fs.mkdir(userData, { recursive: true });
  // Save the required browser and the optional choices before installation starts.
  await writeJson(path.join(userData, preferencesFile), { runtimes: selected });
  const status = path.join(folder, "status.json");
  const checks = [];
  const failed = new Map();
  for (const [index, id] of selected.entries()) {
    const report = percent => writeJson(status, { stage: "install", id, index, count: selected.length, percent });
    await report(null);
    // Serialize status writes with the next phase and with each other.
    let pending = Promise.resolve();
    let last = null;
    const timer = setInterval(() => {
      const percent = progress(id);
      if (Number.isFinite(percent) && percent !== last) {
        last = percent;
        pending = pending.then(() => report(percent)).catch(() => {});
      }
    }, 400);
    try { await install(id, options.retry?.includes(id) === true); }
    catch (error) { failed.set(id, error.message); }
    finally { clearInterval(timer); await pending; }
  }
  for (const id of selected) {
    await writeJson(status, { stage: "test", id, checks, count: selected.length });
    try {
      if (failed.has(id)) throw Error(failed.get(id));
      await test(id, await resolve(id));
      checks.push({ id, ok: true });
    } catch (error) {
      checks.push({ id, ok: false, phase: failed.has(id) ? "install" : "test", message: String(error.message).slice(0, 800) });
    }
  }
  const ok = checks.every(check => check.ok);
  await writeJson(status, { stage: ok ? "done" : "failed", checks });
  return ok;
}
module.exports = { preferencesFile, sessionDirectory, verifyArchive, testBrowser, runSetup };
