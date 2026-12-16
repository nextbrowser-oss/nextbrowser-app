const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { openMeterPipe, prepareProxyMeter, profileNameForMeter } = require("./personal-proxy-meter.cjs");
const { createInventoryReporter } = require("./personal-proxy-inventory.cjs");

test("a list observation follows the captured account and preserves a reversal", async () => {
  const seen = [];
  const report = createInventoryReporter(async (account, snapshot) => { seen.push([account.apiKey, snapshot.count]); return true; });
  const first = { apiKey: "account-a", baseURL: "http://example.invalid" };
  const at = "2026-01-01T00:00:00Z";
  for (const count of [0,0,1,0]) report(first, at, count);
  report({ ...first, apiKey: "account-b" }, at, 0);
  assert.deepEqual(seen, [["account-a",0],["account-a",1],["account-a",0],["account-b",0]]);
  assert.equal(profileNameForMeter(["--profile","p","--runtime","clawbrowser","start","--format","json"]), "p");
  assert.equal(profileNameForMeter(["status","--profile","p"]), undefined);
  assert.equal(profileNameForMeter(["start","--profile","p","--","--log-net-log=x"]), undefined);
  assert.equal(profileNameForMeter(["start","--profile","p","--backend","docker"]), undefined);
});

test("offline totals survive a restart and only replay to their own account", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nb-proxy-outbox-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { createObservationOutbox } = require("./personal-proxy-outbox.cjs");
  const a = { apiKey: "first", baseURL: "https://example.invalid" };
  const b = { apiKey: "second", baseURL: a.baseURL };
  const observation = { day: new Date().toISOString().slice(0,10), stream_id: "stream", received_bytes: 7, sent_bytes: 11 };
  const offline = createObservationOutbox(dir, async () => false);
  await offline.write(a, observation);
  await offline.replay(a);
  const seen = [];
  const restarted = createObservationOutbox(dir, async (account, body) => {
    seen.push([account.apiKey, body.received_bytes]);
    if (body.received_bytes === 7) await restarted.write(a, { ...observation, received_bytes: 8 });
    return true;
  });
  await restarted.replay(b);
  await restarted.replay(a);
  await restarted.replay(a);
  await restarted.replay(a);
  assert.deepEqual(seen, [["first",7],["first",8]]);
});

for (const scheme of ["http", "socks5"]) test("Chromium byte counts match the personal " + scheme + " peer", { timeout: 90000 }, async t => {
  const executable = process.env.NEXTBROWSER_METER_TEST_CHROMIUM || (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : process.platform === "win32" ? path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe") : "/usr/bin/chromium");
  try { await fs.access(executable); } catch { return t.skip("No local Chromium fixture available"); }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nb-proxy-fixture-"));
  let proxiedRequest = false;
  const proxy = scheme === "socks5" ? net.createServer(socket => {
    // A loopback fixture serves one fixed response after the greeting.
    // It never opens a connection on behalf of the test browser.
    socket.on("error", () => {});
    socket.once("data", () => {
      socket.write(Buffer.from([5, 0]));
      socket.once("data", () => {
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 1]));
        socket.once("data", request => {
          if (/^GET \/via-proxy HTTP\/1\.[01]\r\n/i.test(request.toString("latin1"))) {
            proxiedRequest = true;
            socket.end("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 34000\r\n\r\n" + "p".repeat(34000));
          } else socket.end();
        });
      });
    });
  }) : http.createServer((req, res) => {
    res.setHeader("connection","close");
    if (req.url !== "http://meter-test.invalid/via-proxy") {
      return res.destroy();
    }
    proxiedRequest = true;
    res.end("p".repeat(34000));
  });
  proxy.on("connect", (_req, socket) => socket.end());
  let upstreamRead = 0, upstreamWrote = 0;
  const sockets = new Set();
  proxy.on("connection", socket => {
    socket.on("error", () => {});
    sockets.add(socket);
    socket.on("close", () => { upstreamRead += socket.bytesRead; upstreamWrote += socket.bytesWritten; sockets.delete(socket); });
  });
  let directRead = false;
  const direct = http.createServer((req, res) => {
    if (req.url === "/fixture.pac") {
      res.setHeader("Content-Type", "application/x-ns-proxy-autoconfig");
      res.end('function FindProxyForURL(url,host){if(host==="meter-test.invalid")return "' +
        (scheme === "http" ? "PROXY " : "SOCKS5 ") + '127.0.0.1:' + proxyPort +
        '";if(host==="127.0.0.1")return "DIRECT";return "PROXY 127.0.0.1:1";}');
      return;
    }
    if (req.url === "/direct") directRead = true;
    res.end("d".repeat(400000));
  });
  const listen = async server => { server.listen(0, "127.0.0.1"); await once(server, "listening"); return server.address().port; };
  const proxyPort = await listen(proxy);
  const directPort = await listen(direct);
  let child, meter, ws;
  t.after(async () => {
    ws?.close(); child?.kill(); meter?.close();
    for (const socket of sockets) socket.destroy();
    proxy.closeAllConnections?.(); direct.closeAllConnections(); proxy.close(); direct.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
  });
  await fs.mkdir(path.join(dir,"profiles"));
  await fs.writeFile(path.join(dir,"profiles","test.json"), JSON.stringify({ name: "test", proxy_mode: "manual",
    manual_proxy: { scheme, host: "127.0.0.1", port: proxyPort } }));
  let latest, pipe, streamSize = 0, ended = false;
  meter = await prepareProxyMeter({ args: ["start","--profile","test"], profileRoot: dir,
    openPipe: async (read, end) => {
      pipe = await openMeterPipe(chunk => { streamSize += chunk.length; read(chunk); }, () => { ended = true; end(); });
      return pipe;
    },
    accountForLaunch: async () => ({ apiKey:"fixture" }), writeTotals: async (_a, sample) => { latest = sample; return true; } });
  assert.ok(meter);
  assert.equal(meter.token, pipe.token);
  const profile = path.join(dir,"browser");
  child = spawn(executable, ["--headless=new","--disable-background-networking","--disable-sync","--disable-default-apps",
    "--no-first-run","--remote-debugging-port=0","--user-data-dir="+profile,
    "--proxy-pac-url=http://127.0.0.1:"+directPort+"/fixture.pac",
    "--log-net-log="+pipe.endpoint,"about:blank"], { stdio: "ignore", windowsHide: true });
  const exited = once(child,"exit");
  const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
  async function until(read, stage, timeout = 9000) {
    const deadline = Date.now() + timeout;
    do {
      const value = await read();
      if (value) return value;
      await wait(75);
    } while (Date.now() < deadline);
    throw new Error("Timed out waiting for " + stage + ". direct=" + directRead + " proxy rx=" + upstreamRead + " tx=" + upstreamWrote + " reported=" + Boolean(latest) + " streamSize=" + streamSize + " EOF=" + ended);
  }
  const port = await until(async () => {
    if (child.exitCode !== null || child.signalCode) throw new Error("Chromium exited during startup: " + (child.signalCode ?? child.exitCode));
    return (await fs.readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0].trim();
  }, "Chromium startup", 60000);
  const version = await (await fetch("http://127.0.0.1:"+port+"/json/version")).json();
  ws = new WebSocket(version.webSocketDebuggerUrl); await once(ws,"open");
  ws.send(JSON.stringify({id:1,method:"Target.createTarget",params:{url:"http://meter-test.invalid/via-proxy"}}));
  ws.send(JSON.stringify({id:2,method:"Target.createTarget",params:{url:"http://127.0.0.1:"+directPort+"/direct"}}));
  await until(() => directRead && proxiedRequest && upstreamWrote > 34000, "the two local HTTP responses");
  await wait(250);
  ws.send(JSON.stringify({id:3,method:"Browser.close"}));
  await exited;
  await until(() => latest && !sockets.size, "the final proxy counters");
  assert.deepEqual([latest.received_bytes, latest.sent_bytes],[upstreamWrote,upstreamRead]);
  assert.deepEqual(Object.keys(latest).sort(), ["day","received_bytes","sent_bytes","stream_id"]);
});

