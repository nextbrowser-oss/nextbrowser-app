const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { browsersUsing, liveLocalSessions, stopLocalBrowsers } = require("./browser-quit.cjs");

function runtimeWith(t, sessions) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "browser-quit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [slug, state] of Object.entries(sessions)) {
    fs.mkdirSync(path.join(root, "state", slug), { recursive: true });
    fs.writeFileSync(path.join(root, "state", slug, "state.env"), state);
  }
  return root;
}
const running = { code: 0, stdout: JSON.stringify({ data: { status: "running" } }) };
const stopped = { code: 0, stdout: JSON.stringify({ data: { status: "stopped" } }) };

test("finds live local sessions under their real profile name", async t => {
  const root = runtimeWith(t, {
    "My-work": "session_name=My work\npid=101\n",
    fox: "session_name=fox\nruntime=camoufox\npid=102\n",
    das: "session_name=das\nruntime=chromium\npid=103\n",
    closed: "session_name=closed\npid=104\n",
    cloud: "session_name=cloud\nruntime=multilogin\npid=105\n",
    attached: "session_name=attached\nruntime=cdp\n",
  });
  fs.mkdirSync(path.join(root, "state", "verification-locks"));
  const sessions = await liveLocalSessions(path.join(root, "state"), pid => pid !== 104);
  assert.deepEqual(sessions.sort((a, b) => a.profile.localeCompare(b.profile)), [
    { profile: "das", runtime: "chromium" },
    { profile: "fox", runtime: "camoufox" },
    { profile: "My work", runtime: "clawbrowser" },
  ]);
});

test("stops every running session and leaves a reused pid alone", async t => {
  const root = runtimeWith(t, { a: "session_name=a\npid=1001\n", b: "session_name=b\npid=1002\n", reused: "session_name=reused\npid=1003\n" });
  const stops = [];
  await stopLocalBrowsers({
    runtimeRoot: root, platform: "win32", isAlive: () => true,
    nextctl: async args => {
      const profile = args[args.indexOf("--profile") + 1];
      if (args[0] === "stop") stops.push(profile);
      return profile === "reused" ? stopped : running;
    },
  });
  assert.deepEqual(stops.sort(), ["a", "b"]);
});

test("one failing or stuck stop neither rejects nor holds up the others", async t => {
  const root = runtimeWith(t, { a: "session_name=a\npid=1001\n", bad: "session_name=bad\npid=1002\n", stuck: "session_name=stuck\npid=1003\n" });
  const stops = [], warnings = [];
  const startedAt = Date.now();
  await stopLocalBrowsers({
    runtimeRoot: root, platform: "win32", isAlive: () => true, stopTimeoutMs: 100, warn: (...args) => warnings.push(args),
    nextctl: async args => {
      if (args[0] === "status") return running;
      const profile = args[args.indexOf("--profile") + 1];
      if (profile === "stuck") return new Promise(() => {});
      if (profile === "bad") return { code: 1, stdout: "" };
      stops.push(profile);
      return { code: 0, stdout: "{}" };
    },
  });
  assert.ok(Date.now() - startedAt < 2_000);
  assert.deepEqual(stops, ["a"]);
  assert.equal(warnings.length, 1);
});

test("does nothing when no profile was ever started", async t => {
  const root = runtimeWith(t, {});
  await stopLocalBrowsers({ runtimeRoot: root, platform: "win32", nextctl: async () => assert.fail("must not run nextctl") });
});

test("recognises only browsers of this data folder, without their helpers", { skip: process.platform === "win32" }, () => {
  const root = "/Users/me/.nextbrowser/runtime/sessions";
  assert.deepEqual(browsersUsing(root, [
    `  10     1 /Apps/Clawbrowser --no-first-run --user-data-dir=${root}/My-work/config --x`,
    `  11    10 /Apps/Helper --type=gpu --user-data-dir=${root}/My-work/config`,
    `  12     1 python bridge.py --port 1 --profile-dir ${root}/fox/camoufox-profile`,
    "  13     1 /Apps/Clawbrowser --user-data-dir=/Users/me/.local/state/clawbrowser/a",
    "  14     1 /Apps/Google Chrome --user-data-dir=/Users/me/.nextbrowser/runtime/sessions-old/a",
    `  15     1 tail -f ${root}/My-work/log`,
  ].join("\n")), [10, 12]);
});

test("closes a browser whose launch was cancelled before it was recorded, even if it ignores SIGTERM", { skip: process.platform === "win32" }, async t => {
  const root = runtimeWith(t, {});
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)", "--", `--user-data-dir=${root}/sessions/a/config`], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => child.kill("SIGKILL"));
  const closed = new Promise(resolve => child.once("exit", (_code, name) => resolve(name)));
  await new Promise(resolve => child.stdout.once("data", resolve));
  await stopLocalBrowsers({ runtimeRoot: root, nextctl: async () => stopped, graceMs: 200 });
  assert.equal(await closed, "SIGKILL");
});

test("main stops the browsers before quitting, updating and handing over to schedules", () => {
  const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const quit = main.slice(main.indexOf('app.on("before-quit", (event) => {'), main.indexOf('app.on("will-quit", () => {'));
  // A second copy of the app quits at once and must not touch the first one's browsers.
  assert.match(quit, /if \(gotLock && !browsersStopped\) \{\s*event\.preventDefault\(\);/);
  // The app window stays, with its Live browser attached, until they are closed.
  assert.ok(quit.indexOf("stopBrowsersForQuit()") < quit.indexOf("liveWindows.close(window)"));
  assert.doesNotMatch(quit, /\.hide\(\)/);
  const update = main.slice(main.indexOf('case "app_install_update": {'), main.indexOf('case "multilogin_status"'));
  assert.match(update, /await stopBrowsersForQuit\(\);[\s\S]*quitAndInstall/);
});

// Runs the real window close handler of main.cjs for one platform.
function closeHandler(platform, { stopping = false, stopped = false, windows = 1 } = {}) {
  const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const start = main.indexOf('(event) => {', main.indexOf('window.on("close", (event) => {'));
  const source = main.slice(start, main.lastIndexOf(");", main.indexOf('window.on("unresponsive"', start)));
  const calls = [];
  const window = { isDestroyed: () => false, close: () => calls.push("close window") };
  const all = [window, ...Array.from({ length: windows - 1 }, () => ({}))];
  const handler = vm.runInNewContext(`let nativeWindowCloseReady = false, nativeWindowClosing = false, appQuitting = ${stopping || stopped},
    scheduleQuitPrepared, scheduleQuitPreparation, restartForSchedules = false; (${source})`, {
    window, process: { platform }, console, chromeWindows: new Set(all), BrowserWindow: { getAllWindows: () => all },
    browserStopPromise: stopping || stopped ? Promise.resolve() : null, browsersStopped: stopped,
    allowedWindowClose: new Set(), checkingWindowClose: new Set(), prepareScheduleQuit: async () => {},
    liveWindows: { hasWork: () => !stopped, close: async () => { calls.push("detach browser"); } },
    app: { quit: () => calls.push("quit") },
  });
  return async () => {
    let prevented = false;
    handler({ preventDefault: () => { prevented = true; } });
    await new Promise(resolve => setImmediate(resolve));
    return { prevented, calls };
  };
}

test("on Windows and Linux closing the last window quits without detaching the Live browser first", async () => {
  for (const platform of ["win32", "linux"]) {
    assert.deepEqual(await closeHandler(platform)(), { prevented: true, calls: ["quit"] });
  }
});

test("closing one of several windows, or the macOS window, only releases its Live browser", async () => {
  const released = { prevented: true, calls: ["detach browser", "close window"] };
  assert.deepEqual(await closeHandler("win32", { windows: 2 })(), released);
  assert.deepEqual(await closeHandler("darwin")(), released);
});

test("the window stays until the browsers are closed, then closes", async () => {
  for (const platform of ["win32", "darwin"]) {
    assert.deepEqual(await closeHandler(platform, { stopping: true })(), { prevented: true, calls: [] });
    assert.deepEqual(await closeHandler(platform, { stopped: true })(), { prevented: false, calls: [] });
  }
});
