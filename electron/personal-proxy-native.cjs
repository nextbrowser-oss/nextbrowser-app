const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const startupGrace = 120_000;
const dayMs = 86_400_000;

function parseBucket(name) {
  const fields = name.split(".");
  if (fields.length !== 4 || fields[3] !== "counts" || !uuid.test(fields[0])) return;
  if (!/^[1-9]\d{0,9}$/.test(fields[1]) || !/^\d{1,6}$/.test(fields[2])) return;
  const pid = Number(fields[1]), day = Number(fields[2]);
  if (pid > 0xffffffff || day > Math.floor(Date.now() / dayMs) + 1) return;
  return { stream_id: fields[0], day: new Date(day * dayMs).toISOString().slice(0, 10), pid };
}

function exited(pid) {
  try { process.kill(pid, 0); } catch (error) { return error.code === "ESRCH"; }
  return false;
}

function createNativeProxyMeters(outbox, temp = os.tmpdir()) {
  const active = new Map();

  function watch(account, token) {
    const marker = path.join(outbox.nativeLaunches(account), token);
    if (active.has(marker)) return active.get(marker);
    const dir = path.join(temp, "nb-proxy-count-" + token);
    const sent = new Map();
    let timer, running;
    async function forget() {
      await fs.unlink(marker).catch(error => { if (error.code !== "ENOENT") throw error; });
      clearInterval(timer);
      active.delete(marker);
    }
    async function collect() {
      let folder;
      try { folder = await fs.lstat(dir); }
      catch (error) { if (error.code === "ENOENT") return forget(); throw error; }
      if (!folder.isDirectory() || folder.isSymbolicLink()) return forget();
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const bucket = parseBucket(entry.name);
        if (!entry.isFile() || !bucket) continue;
        const file = path.join(dir, entry.name);
        // Once the owner exits, the OS still holds the final mapped counters.
        // Check liveness before reading so the last update cannot be lost.
        const final = exited(bucket.pid);
        const handle = await fs.open(file, "r");
        const bytes = Buffer.alloc(16);
        try {
          if ((await handle.stat()).size !== bytes.length) continue;
          if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) continue;
        } finally { await handle.close(); }
        const received = Number(bytes.readBigUInt64LE(0)), sentBytes = Number(bytes.readBigUInt64LE(8));
        if (![received, sentBytes].every(Number.isSafeInteger)) continue;
        const previous = sent.get(entry.name);
        if ((received || sentBytes) && (!previous || previous.received !== received || previous.sent !== sentBytes)) {
          if (!await outbox.write(account, { day: bucket.day, stream_id: bucket.stream_id,
            received_bytes: received, sent_bytes: sentBytes })) return;
          sent.set(entry.name, { received, sent: sentBytes });
        }
        if (final) {
          await fs.unlink(file);
          sent.delete(entry.name);
        }
      }
      // Older browsers ignore the switch. Give a starting browser time to
      // create its first checkpoint before retiring the empty launch.
      if (Date.now() - folder.mtimeMs > startupGrace) await removeEmpty();
    }
    async function removeEmpty() {
      try { await fs.rmdir(dir); }
      catch (error) {
        if (["ENOTEMPTY", "EEXIST"].includes(error.code)) return;
        if (error.code !== "ENOENT") throw error;
      }
      await forget();
    }
    function poll() {
      if (!running) running = collect().finally(() => { running = undefined; });
      return running;
    }
    timer = setInterval(() => { void poll().catch(() => {}); }, 5000);
    timer.unref();
    const watcher = { poll, close: () => { void poll().then(removeEmpty).catch(() => {}); } };
    active.set(marker, watcher);
    return watcher;
  }

  async function resume(account) {
    if (!account?.apiKey) return;
    let markers;
    try { markers = await fs.readdir(outbox.nativeLaunches(account), { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const marker of markers) {
      if (marker.isFile() && uuid.test(marker.name)) await watch(account, marker.name).poll();
    }
  }

  async function prepare(args, account) {
    const token = randomUUID();
    const dir = path.join(temp, "nb-proxy-count-" + token);
    const launches = outbox.nativeLaunches(account);
    await fs.mkdir(launches, { recursive: true, mode: 0o700 });
    await fs.mkdir(dir, { mode: 0o700 });
    try { await fs.writeFile(path.join(launches, token), "", { flag: "wx", mode: 0o600 }); }
    catch (error) { await fs.rmdir(dir); throw error; }
    const watcher = watch(account, token);
    return { args: [...args, ...(args.includes("--") ? [] : ["--"]), "--personal-proxy-counter=" + token],
      close: watcher.close };
  }
  return { prepare, resume };
}

module.exports = { createNativeProxyMeters };

