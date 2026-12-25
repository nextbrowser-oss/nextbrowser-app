const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const { createLiveWindowManager, managedBrowserPID, nativeLayout, macLayout } = require("./live-window.cjs");

test("native Live accepts only matching local managed sessions", () => {
  const session = { source: "state_file", runtime: "clawbrowser", endpoint: "http://127.0.0.1:9222" };
  const status = { status: "running", pid: "1234", session };
  assert.equal(managedBrowserPID(status), 1234);
  assert.equal(managedBrowserPID({ ...status, status: "stopped" }), null);
  assert.equal(managedBrowserPID({ ...status, pid: "1234.5" }), null);
  assert.equal(managedBrowserPID({ ...status, session: { ...session, runtime: "dasbrowser" } }), null);
  assert.equal(managedBrowserPID({ ...status, session: { ...session, runtime: "chromium" } }, "dasbrowser"), 1234);
  assert.equal(managedBrowserPID({ ...status, session: { ...session, runtime: "camoufox" } }, "camoufox"), 1234);
  assert.equal(managedBrowserPID({ ...status, session: { ...session, runtime: "chromium" } }, "camoufox"), null);
  assert.equal(managedBrowserPID({ ...status, session: { ...session, runtime: "multilogin" } }, "multilogin"), null);
  assert.equal(managedBrowserPID({ ...status, session: { ...session, source: "explicit" } }), null);
  assert.equal(managedBrowserPID({ ...status, session: { ...session, endpoint: "http://example.com:9222" } }), null);
});

test("native coordinates follow desktop zoom and hidden views expose no native area", () => {
  const bounds = { x: 0, y: 40, width: 800, height: 600 };
  const hole = { x: 10, y: 520, width: 40, height: 40, radius: 20 };
  assert.deepEqual(nativeLayout({ bounds, holes: [hole, { ...hole, x: Infinity }], fill: true }, 1.25), {
    bounds: { x: 0, y: 50, width: 1000, height: 750 },
    holes: [{ x: 13, y: 650, width: 50, height: 50, radius: 25 }],
    fill: true,
  });
  assert.deepEqual(nativeLayout({ bounds, hidden: true }, 1), { hidden: true });
});

test("macOS layout moves the panel and its controls into host window points", () => {
  const bounds = { x: 100, y: 40, width: 600, height: 800 };
  const button = { x: 116, y: 784, width: 40, height: 40, radius: 20 };
  assert.deepEqual(macLayout({ bounds, holes: [button] }, 1.25, { x: 0, y: 28 }), {
    bounds: { x: 125, y: 78, width: 750, height: 1000 },
    controls: [{ x: 145, y: 1008, width: 50, height: 50 }],
  });
  assert.deepEqual(macLayout({ bounds, hidden: true }, 1), { hidden: true });
});

// Windows cannot execute a shebang script directly. Only change how this
// fixture starts; use real child pipes and the normal Live IPC protocol.
function nodeHelper(t, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-window-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const helperPath = path.join(dir, "helper.cjs");
  fs.writeFileSync(helperPath, script);
  const { spawn } = childProcess;
  t.mock.method(childProcess, "spawn", (file, args, options) => file === helperPath
    ? spawn(process.execPath, [file, ...args], options)
    : spawn(file, args, options));
  return helperPath;
}

test("macOS replies repeat the placement the renderer may have missed", async t => {
  // Like the real helper, it reports the placement before it answers.
  const helperPath = nodeHelper(t, `
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { operation, recover } = JSON.parse(line);
  if (operation === "attach" || recover) console.log(JSON.stringify({ event: "browser-visible", visible: true }));
  else if (operation === "layout") console.log(JSON.stringify({ event: "browser-visible", visible: false }));
  console.log(JSON.stringify({ attached: true, available: true }));
});`);
  const box = { x: 0, y: 0, width: 900, height: 700 };
  const window = {
    webContents: { getZoomFactor: () => 1, send() {} }, isDestroyed: () => false, isMinimized: () => false, isVisible: () => true,
    isFullScreen: () => false, setFullScreenable() {}, setHasShadow() {}, setIgnoreMouseEvents() {}, setShape() {},
    getBounds: () => box, getContentBounds: () => box, getMediaSourceId: () => "window:7:0",
  };
  const manager = createLiveWindowManager({ helperPath, platform: "darwin", sessionPID: async () => 1, browserExecutable: async () => "/browser" });
  t.after(() => manager.close(window));
  const layout = { bounds: { x: 0, y: 40, width: 800, height: 600 } };
  const started = await manager.handle(window, { operation: "start", profile: "a", runtime: "clawbrowser", layout });
  assert.equal(started.visible, true);
  const call = operation => manager.handle(window, { operation, id: started.id, layout });
  assert.equal((await call("layout")).visible, false);
  assert.equal((await call("status")).visible, false);
  assert.equal((await call("recover")).visible, true);
});

test("macOS sends the final host bounds when moves arrive during helper IPC", async t => {
  const helper = nodeHelper(t, `
const fs = require('node:fs');
const log = require('node:path').join(__dirname, 'requests');
require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  const request = JSON.parse(line);
  fs.appendFileSync(log, line + '\\n');
  setTimeout(() => console.log(JSON.stringify({available: true, attached: true})), request.operation === 'layout' ? 100 : 0);
});
`);
  const log = path.join(path.dirname(helper), "requests");
  let x = 0;
  const window = {
    webContents: { getZoomFactor: () => 1, send() {} },
    getBounds: () => ({ x, y: 0, width: 900, height: 700 }),
    getContentBounds: () => ({ x, y: 0, width: 900, height: 700 }),
    getMediaSourceId: () => "window:42:0",
    isMinimized: () => false, isVisible: () => true, isDestroyed: () => false,
    isFullScreen: () => false, setFullScreenable() {}, setHasShadow() {}, setIgnoreMouseEvents() {},
  };
  const manager = createLiveWindowManager({ helperPath: helper, sessionPID: async () => 123, browserExecutable: async () => "/browser", platform: "darwin" });
  try {
    const session = await manager.handle(window, { operation: "start", runtime: "clawbrowser", layout: { bounds: { x: 10, y: 20, width: 500, height: 400 } } });
    assert.ok(session?.attached);
    x = 10;
    manager.syncBounds(window);
    await new Promise(resolve => setTimeout(resolve, 30));
    x = 25; manager.syncBounds(window);
    x = 60; manager.syncBounds(window);
    await new Promise(resolve => setTimeout(resolve, 300));
    const layouts = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse).filter(request => request.operation === "layout");
    assert.equal(layouts.at(-1).layout.host.x, 60);
    // Continuous move events must not monopolize the serialized helper queue.
    const moves = setInterval(() => { x += 1; manager.syncBounds(window); }, 10);
    try {
      await new Promise(resolve => setTimeout(resolve, 30));
      const status = manager.handle(window, { operation: "status", id: session.id });
      const result = await Promise.race([status, new Promise(resolve => setTimeout(() => resolve("timeout"), 500))]);
      assert.notEqual(result, "timeout", "status must run while resize events continue");
      assert.equal(result?.id, session.id);
    } finally { clearInterval(moves); }
  } finally {
    await manager.close(window);
  }
});
