const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");

function createObservationOutbox(root, post) {
  const writers = new Map();
  const replays = new Set();
  const folder = account => path.join(root,
    createHash("sha256").update(account.baseURL + "\0" + account.apiKey).digest("hex"));
  function edit(file, work) {
    const task = (writers.get(file) ?? Promise.resolve()).catch(() => {}).then(work);
    writers.set(file, task);
    const done = () => { if (writers.get(file) === task) writers.delete(file); };
    task.then(done, done);
    return task;
  }
  function write(account, body) {
    const dir = folder(account);
    const id = body.stream_id ? body.day + "-" + body.stream_id : body.observed_at.replace(/:/g, "-");
    const file = path.join(dir, id + ".json");
    return edit(file, async () => {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(file + ".tmp", JSON.stringify(body), { mode: 0o600 });
      await fs.rename(file + ".tmp", file);
      return true;
    });
  }
  async function replay(account) {
    if (!account?.apiKey) return;
    const dir = folder(account);
    if (replays.has(dir)) return;
    replays.add(dir);
    try {
      const files = await fs.readdir(dir).catch(() => []);
      for (const name of files.filter(name => name.endsWith(".json")).sort().slice(0, 100)) {
        const file = path.join(dir, name);
        const data = await fs.readFile(file, "utf8");
        const body = JSON.parse(data);
        if (Date.parse(body.day || body.observed_at) >= Date.now() - 31 * 86400_000) {
          if (!await post(account, body)) break;
        }
        // A newer checkpoint may have arrived while its predecessor was in flight.
        await edit(file, async () => {
          if (await fs.readFile(file, "utf8") === data) await fs.unlink(file);
        });
      }
    } finally { replays.delete(dir); }
  }
  return { write, replay, nativeLaunches: account => path.join(folder(account), "native-launches") };
}
module.exports = { createObservationOutbox };

