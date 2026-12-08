const crypto = require("node:crypto");
const dns = require("node:dns").promises;
const net = require("node:net");
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { execFile: exec, spawn } = require("node:child_process");
const execFile = promisify(exec);
const { nextctlCommandName } = require("./browser-runtime.cjs");
const { createSocketCounter } = require("./personal-proxy-bytes.cjs");

// Chromium writes its diagnostic stream to a private pipe; only aggregate
// counters leave this reader. Never pass a regular file to --log-net-log.
async function openMeterPipe(onData, onEnd) {
  let close, endpoint;
  let timer;
  let accepted = false;
  const receive = socket => {
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      if (!accepted) { accepted = true; clearTimeout(timer); }
      onData(chunk);
    });
    socket.on("error", () => {});
    socket.once("close", () => { close(); onEnd(); });
  };
  if (process.platform === "win32") {
    endpoint = "\\\\.\\pipe\\nb-proxy-" + crypto.randomUUID();
    let reader;
    const server = net.createServer(socket => {
      if (reader) { socket.destroy(); return; }
      reader = socket;
      server.close();
      receive(socket);
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(endpoint, resolve); });
    close = () => { clearTimeout(timer); if (server.listening) server.close(); reader?.destroy(); };
    server.unref();
  } else {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "nb-proxy-"));
    endpoint = path.join(dir, "counter");
    let child;
    close = () => {
      clearTimeout(timer);
      process.removeListener("exit", close);
      if (child && child.exitCode === null && !child.killed) child.kill();
      try { fs.unlinkSync(endpoint); } catch {}
      try { fs.rmdirSync(dir); } catch {}
    };
    try {
      await execFile("/usr/bin/mkfifo", ["-m", "600", endpoint], { timeout: 3000 });
      // A blocking FIFO reader runs outside Electron. Its stdout has standard
      // stream EOF semantics on Darwin as well as Linux.
      child = spawn("/bin/cat", [endpoint], { stdio: ["ignore", "pipe", "ignore"] });
      child.on("error", close);
      receive(child.stdout);
      process.once("exit", close);
    } catch (error) { close(); throw error; }
  }
  timer = setTimeout(close, 120_000);
  timer.unref();
  return { endpoint, close };
}

function profileNameForMeter(args) {
  if (!["start", "rotate"].includes(nextctlCommandName(args)) || args.some(v => /^--(?:personal-proxy-counter|log-net-log|net-log-|backend|image|runtime-bin|runtime-root|browser-bin|cdp|proxy-server|proxy-pac-url|no-proxy-server)/.test(v))) return;
  const index = args.indexOf("--profile");
  const name = index < 0 ? undefined : args[index + 1];
  if (typeof name === "string" && name.length && !name.startsWith("-")) return name;
}

async function prepareProxyMeter({ args, profileRoot, accountForLaunch, writeTotals, nativeProxyMeters, openPipe = openMeterPipe }) {
  const name = profileNameForMeter(args);
  if (!name) return;
  const slug = name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "default";
  const profile = JSON.parse(await fsp.readFile(path.join(profileRoot, "profiles", slug + ".json"), "utf8"));
  const proxy = profile.manual_proxy;
  if (profile.name !== name || (profile.proxy_mode && profile.proxy_mode !== "manual") || !proxy?.host || !Number.isInteger(proxy.port)) return;
  const scheme = proxy.scheme || "http";
  if (!["http","socks5"].includes(scheme)) return;
  const account = await accountForLaunch();
  if (!account.apiKey) return;
  if (scheme === "socks5" && proxy.username) {
    // The persisted profile holds the username. nextctl manages the password.
    return nativeProxyMeters?.prepare(args, account);
  }
  const host = proxy.host.replace(/^\[(.*)\]$/, "$1");
  const addresses = new Set(net.isIP(host) ? [host] : []);
  if (!addresses.size) {
    // DNS is best effort. It must never hold a profile launch waiting for a lookup.
    const lookup = dns.lookup(host, { all: true }).then(found => found.forEach(({address}) => addresses.add(address)));
    let deadline;
    try { await Promise.race([lookup, new Promise(resolve => { deadline = setTimeout(resolve, 400); })]); }
    finally { clearTimeout(deadline); }
    if (!addresses.size) return;
  }
  const stream = crypto.randomUUID();
  const totals = new Map();
  function flush() {
    for (const [day, value] of totals) {
      if (!value.dirty) continue;
      value.dirty = false;
      Promise.resolve(writeTotals(account, { day, stream_id: stream, received_bytes: value.received, sent_bytes: value.sent }))
        .then(ok => { if (!ok) value.dirty = true; }).catch(() => { value.dirty = true; });
    }
  }
  const counter = createSocketCounter({ addresses: [...addresses], port: proxy.port, scheme, observe(day, received, sent) {
    const value = totals.get(day) ?? { received: 0, sent: 0 };
    value.received += received; value.sent += sent; value.dirty = true;
    totals.set(day, value);
  }});
  let interval;
  const pipe = await openPipe(chunk => {
    counter(chunk);
    if (!interval) { interval = setInterval(flush, 30_000); interval.unref(); }
  }, () => { clearInterval(interval); flush(); });
  return { args: [...args, ...(args.includes("--") ? [] : ["--"]), "--log-net-log=" + pipe.endpoint], close: pipe.close };
}
module.exports = { prepareProxyMeter, openMeterPipe, profileNameForMeter };

