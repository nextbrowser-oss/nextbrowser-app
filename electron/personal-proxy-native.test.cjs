const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { prepareProxyMeter } = require("./personal-proxy-meter.cjs");
const { createNativeProxyMeters } = require("./personal-proxy-native.cjs");
const { createObservationOutbox } = require("./personal-proxy-outbox.cjs");

test("authenticated SOCKS checkpoints survive restarts and only reach the launch account", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nb-meter-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const account = { apiKey: "one", baseURL: "https://example.invalid" };
  const other = { ...account, apiKey: "two" };
  const posted = [];
  const outbox = createObservationOutbox(path.join(root, "outbox"), async (actor, row) => {
    posted.push([actor, row]); return true;
  });
  const reader = createNativeProxyMeters(outbox, root);
  const owner = spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe","ignore","ignore"], windowsHide: true });
  const ended = once(owner, "exit");
  t.after(() => owner.stdin.end());
  await fs.mkdir(path.join(root, "profiles"));
  await fs.writeFile(path.join(root, "profiles/p.json"), JSON.stringify({
    name: "p", proxy_mode: "manual", manual_proxy: { scheme: "socks5", host: "127.0.0.1", port: 3838, username: "fixture" },
  }));
  const args = ["--profile", "p", "--runtime", "clawbrowser", "start"];
  const meter = await prepareProxyMeter({ args, profileRoot: root, accountForLaunch: async () => account, nativeProxyMeters: reader });
  assert.deepEqual(meter.args.slice(0, -1), [...args, "--"]);
  const token = meter.args.at(-1).split("=")[1];
  const stream = randomUUID();
  const day = Math.floor(Date.now() / 86_400_000);
  const bucket = path.join(root, "nb-proxy-count-" + token, [stream, owner.pid, day, "counts"].join("."));
  const words = Buffer.alloc(16);
  await fs.writeFile(bucket, words);
  await reader.resume(account);
  await outbox.replay(account);
  assert.deepEqual(posted, []);
  const restarted = createNativeProxyMeters(outbox, root);
  words.writeBigUInt64LE(123n, 0);
  words.writeBigUInt64LE(88n, 8);
  await fs.writeFile(bucket, words);
  await restarted.resume(other);
  await outbox.replay(other);
  assert.deepEqual(posted, []);
  await restarted.resume(account);
  await outbox.replay(account);
  assert.deepEqual(posted[0], [account, { day: new Date(day * 86_400_000).toISOString().slice(0,10),
    stream_id: stream, received_bytes: 123, sent_bytes: 88 }]);
  await restarted.resume(account);
  await outbox.replay(account);
  assert.equal(posted.length, 1);
  words.writeBigUInt64LE(125n, 0);
  await fs.writeFile(bucket, words);
  owner.stdin.end();
  await ended;
  await restarted.resume(account);
  await outbox.replay(account);
  assert.equal(posted.length, 2);
  assert.equal(posted[1][1].received_bytes, 125);
  await assert.rejects(fs.stat(bucket), { code: "ENOENT" });
  meter.close();
});

