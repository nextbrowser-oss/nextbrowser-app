const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  cancelAllCommands,
  cancelCommand,
  runCommand,
  terminateCommandTree,
} = require("./command-runner.cjs");

test.afterEach(() => cancelAllCommands());

test("streams progress before exit while preserving buffered output and isolating observer failures", async () => {
  const stdout = [];
  const stderr = [];
  const result = await runCommand(process.execPath, ["-e", "process.stdout.write('download');process.stderr.write('50%');setTimeout(()=>process.stdout.write('done'),30)"], {
    onStdout: (chunk) => { stdout.push(chunk); throw new Error("ignored observer failure"); },
    onStderr: (chunk) => stderr.push(chunk),
  });
  assert.equal(stdout.join(""), "downloaddone");
  assert.equal(stderr.join(""), "50%");
  assert.deepEqual(result, { stdout: "downloaddone", stderr: "50%", code: 0 });
});

test("returns stdout for a completed command", async () => {
  const result = await runCommand(
    process.execPath,
    ["-e", "process.stdout.write('ok')"],
    { timeoutMs: 2_000 },
  );

  assert.deepEqual(result, { stdout: "ok", stderr: "", code: 0 });
});

test("stops a command when its timeout expires", async () => {
  const result = await runCommand(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { timeoutMs: 1_000 },
  );

  assert.equal(result.code, -1);
  assert.match(result.stderr, /timed out after 1 seconds/i);
});

test("cancels a running command by request id", async () => {
  const resultPromise = runCommand(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { requestId: "profile-create-test", timeoutMs: 5_000 },
  );

  assert.equal(cancelCommand("profile-create-test"), true);
  const result = await resultPromise;

  assert.equal(result.code, -1);
  assert.match(result.stderr, /command cancelled/i);
  assert.equal(cancelCommand("profile-create-test"), false);
});

test("an AbortSignal cancels the command promptly", async () => {
  const controller = new AbortController();
  let announceStarted;
  const started = new Promise((resolve) => { announceStarted = resolve; });
  const pending = runCommand(process.execPath, ["-e", "process.stdout.write('ready');setInterval(()=>{},1000)"], {
    signal: controller.signal,
    timeoutMs: 5_000,
    onStdout: (chunk) => { if (chunk.includes("ready")) announceStarted(); },
  });
  await started;
  controller.abort();
  const result = await pending;
  assert.equal(result.code, -1);
  assert.match(result.stderr, /command cancelled/i);
});

test("cancels only the requested command's subprocess tree", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextbrowser-command-tree-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const startedMarker = path.join(root, "started");
  const marker = path.join(root, "survived");
  let announceStarted;
  const started = new Promise((resolve) => { announceStarted = resolve; });
  const childSource = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(startedMarker)},'yes');setTimeout(()=>fs.writeFileSync(${JSON.stringify(marker)},'alive'),700)`;
  const parentSource = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(childSource)}],{stdio:'ignore'});process.stdout.write('spawned');setInterval(()=>{},1000)`;
  const pending = runCommand(process.execPath, ["-e", parentSource], {
    requestId: "tree-cancel-test",
    timeoutMs: 5_000,
    onStdout: (chunk) => { if (chunk.includes("spawned")) announceStarted(); },
  });
  await started;
  const deadline = Date.now() + 2_000;
  while (!fs.existsSync(startedMarker) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fs.existsSync(startedMarker), true, "the descendant did not start before cancellation");
  assert.equal(cancelCommand("tree-cancel-test"), true);
  const result = await pending;
  assert.equal(result.code, -1);
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(fs.existsSync(marker), false, "the requested command's descendant was still running");
});

test("targets the requested process group on POSIX and PID subtree on Windows", () => {
  const calls = [];
  const child = { pid: 4321, kill: (signal) => calls.push(["child", signal]) };
  assert.equal(terminateCommandTree(child, { platform: "linux", kill: (...args) => calls.push(["kill", ...args]) }), true);
  assert.deepEqual(calls, [["kill", -4321, "SIGTERM"]]);
  calls.length = 0;
  assert.equal(terminateCommandTree(child, {
    platform: "win32",
    spawnProcess: (...args) => { calls.push(["spawn", ...args]); return { unref() {} }; },
  }), true);
  assert.equal(calls[0][0], "spawn");
  assert.match(calls[0][1], /taskkill/i);
  assert.deepEqual(calls[0][2], ["/PID", "4321", "/T", "/F"]);
  assert.equal(calls.length, 1, "taskkill must see the parent alive to enumerate its children");
});

test("a pre-aborted command never starts", async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await runCommand("not-installed-preaborted-command", [], { signal: controller.signal });
  assert.equal(result.code, -1);
  assert.equal(result.stderr, "Command cancelled.");
});

test("finishes after exit when a detached descendant keeps stdout open", async () => {
  const startedAt = Date.now();
  const result = await runCommand(
    process.execPath,
    ["-e", "const {spawn}=require('child_process'); spawn(process.execPath,['-e','setTimeout(()=>{},1500)'],{detached:true,stdio:['ignore',1,2]}).unref(); process.stdout.write('ready');"],
    { timeoutMs: 2_000 },
  );

  assert.equal(result.code, 0);
  assert.equal(result.stdout, "ready");
  assert.ok(Date.now() - startedAt < 1_000, "runner waited for the detached descendant");
});

test("tells an observer how the command ended without changing the result", async () => {
  const outcomes = [];
  const onSettled = (outcome) => outcomes.push(outcome);
  const ok = await runCommand(process.execPath, ["-e", "process.stdout.write('ok')"], { timeoutMs: 2_000, onSettled });
  assert.deepEqual(ok, { stdout: "ok", stderr: "", code: 0 });
  await runCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 1_000, onSettled });
  const cancelled = runCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { requestId: "observed-cancel", timeoutMs: 5_000, onSettled });
  cancelCommand("observed-cancel");
  await cancelled;
  const missing = await runCommand("/definitely/not/a/binary", [], { onSettled: () => { throw new Error("observer"); } });
  await runCommand("/definitely/not/a/binary", [], { onSettled });

  assert.deepEqual(outcomes[0], { cancelled: false, timedOut: false, spawnError: false, signal: null });
  assert.equal(outcomes[1].timedOut, true);
  assert.equal(outcomes[1].cancelled, false);
  assert.equal(outcomes[2].cancelled, true);
  assert.equal(missing.code, -1, "a throwing observer does not affect the command");
  assert.equal(outcomes[3].spawnError, true);
});
