const fs = require("node:fs/promises");
const { createReadStream, createWriteStream } = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { join } = require("node:path");
const { pipeline } = require("node:stream/promises");
const { windowsClawbrowserBuild: pin } = require("../package.json");

async function verify(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex") !== pin.sha256) throw Error("Clawbrowser archive SHA-256 mismatch");
}

module.exports = async function prepareWindowsInstaller(context) {
  if (context.electronPlatformName !== "win32" || !context.targets.some(target => target.name === "nsis")) return;
  const folder = join(context.packager.projectDir, "build", "windows-runtime");
  await fs.mkdir(folder, { recursive: true });
  const target = join(folder, "clawbrowser-win-amd64.zip");
  try { await verify(target); return; } catch { /* Fetch a fresh verified copy. */ }
  const temp = target + "." + randomUUID();
  try {
    if (process.env.NEXTBROWSER_BUILD_CLAWBROWSER_ARCHIVE) {
      await fs.copyFile(process.env.NEXTBROWSER_BUILD_CLAWBROWSER_ARCHIVE, temp);
    } else {
      const url = "https://github.com/nextbrowser-oss/nextbrowser-app/releases/download/" + pin.tag + "/clawbrowser-win-amd64.zip";
      const response = await fetch(url, { signal: AbortSignal.timeout(600000) });
      if (!response.ok) throw Error("Clawbrowser download failed (HTTP " + response.status + ")");
      await pipeline(response.body, createWriteStream(temp, { flags: "wx" }));
    }
    await verify(temp);
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, { force: true });
  }
};
