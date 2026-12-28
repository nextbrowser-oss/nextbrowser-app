// Observe Camoufox's download callback without replacing its release selection,
// checksum checks, extraction, or activation. Older packages keep working with
// indeterminate progress if they do not expose the callback.
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const packPython = (source) => zlib.deflateSync(Buffer.from(source)).toString("base64");
const packedFallback = packPython(fs.readFileSync(path.join(__dirname, "camoufox-release-fallback.py"), "utf8"));
const packedWorker = packPython(fs.readFileSync(path.join(__dirname, "camoufox-progress-worker.py"), "utf8"));
const CAMOUFOX_FETCH_PROGRESS_SCRIPT =
  `import base64,zlib\nexec(zlib.decompress(base64.b64decode(${JSON.stringify(packedFallback)})))\n` +
  `exec(zlib.decompress(base64.b64decode(${JSON.stringify(packedWorker)})))\n`;

function camoufoxProgressReader(onProgress) {
  let pending = "";
  return (chunk) => {
    const lines = (pending + String(chunk)).split(/\r?\n/);
    pending = lines.pop().slice(-8192);
    for (const line of lines) {
      if (line.length > 8192 || !line.startsWith("NBC_CAMOUFOX_PROGRESS ")) continue;
      let data;
      try { data = JSON.parse(line.slice(21)); } catch { continue; }
      if (!data || (data.phase !== "downloading" && data.phase !== "installing")) continue;
      const item = data.item === "browser" || data.item === "geoip" ? data.item : undefined;
      const receivedBytes = Number.isSafeInteger(data.receivedBytes) && data.receivedBytes >= 0 ? data.receivedBytes : undefined;
      const totalBytes = Number.isSafeInteger(data.totalBytes) && data.totalBytes > 0 ? data.totalBytes : undefined;
      const label = item === "geoip" ? "GeoIP database" : "Camoufox browser";
      onProgress({ phase: data.phase, ...(item ? { item } : {}), canCancel: data.phase === "downloading" && data.canCancel === true,
        receivedBytes, totalBytes,
        percent: data.phase === "downloading" && receivedBytes !== undefined && totalBytes ? Math.min(100, Math.floor(receivedBytes / totalBytes * 100)) : undefined,
        message: data.phase === "downloading" ? `Downloading ${label}…` : `Verifying and installing ${label}…`,
      });
    }
  };
}

function stripCamoufoxProgress(output) {
  return String(output || "").split(/\r?\n/).filter((line) => !line.startsWith("NBC_CAMOUFOX_PROGRESS ")).join("\n");
}

module.exports = { CAMOUFOX_FETCH_PROGRESS_SCRIPT, camoufoxProgressReader, stripCamoufoxProgress };
