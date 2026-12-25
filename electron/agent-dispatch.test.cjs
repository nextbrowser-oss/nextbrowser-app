const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { runAgentProcess } = require("./agent-process.cjs");
const { BUILTIN_AGENT_ID } = require("./builtin-agent.cjs");
const { isStatusFollowUp, runBuiltinAgentTurn } = require("./builtin-agent-run.cjs");

// Exercise the real IPC handlers and runners without booting Electron, opening a
// socket or spawning a process. A status follow-up needs no external MCP tools.
const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
function mainFunction(name) {
  const start = main.indexOf(`async function ${name}(`);
  assert.notEqual(start, -1);
  return main.slice(start, main.indexOf("\n}", start) + 2);
}

function fakeChild(pid) {
  return Object.assign(new EventEmitter(), {
    pid, stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { end() {} },
  });
}

function gate() {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  return {
    wait() { entered.resolve(); return release.promise; },
    entered: entered.promise, release: release.resolve,
  };
}

function fixture(overrides = {}) {
  const calls = [];
  const done = [];
  const files = new Set();
  const scopes = [new Map(), new Map(), new Map()];
  const context = {
    AbortController, path, runAgentProcess, BUILTIN_AGENT_ID, isStatusFollowUp, runBuiltinAgentTurn,
    workspaceResetInProgress: false, appQuitting: false, userError: Error,
    randomUUID: require("node:crypto").randomUUID,
    agentControlScopes: scopes[0], agentControlArtifactScopes: scopes[1], activeChatProfileScopes: scopes[2],
    ensureAgentControlServer: async () => "control", nextbrowserRuntimeRoot: () => "fixture",
    desktopAgentContext: () => ({ desktopSettings: { effective: {} } }),
    mcpProfileScope: () => ({}), miniAppMcp: { turnContext: () => "" },
    fs: {
      mkdir: async () => {}, unlink: async file => files.delete(file),
      open: async file => {
        files.add(file);
        return { writeFile: async () => {}, close: async () => {} };
      },
    },
    builtinAgentSettings: () => ({ provider: "custom", model: "fixture", baseURL: "https://agent.invalid/v1" }),
    managedAgentEndpoint: async () => undefined, builtinAgentKeys: () => ({ load: async () => "" }),
    userMcp: () => ({ enabled: async () => [] }), userMcpDependencies: () => ({}),
    systemProxy: { fetch() { calls.push("fetch"); throw Error("Network disabled"); } },
    resolveBinary: () => "fixture", commandSpec: (file, args) => ({ file, args }), childEnv: () => ({}),
    ensureCodexTerminalProfile: async () => {}, resolveOrInstallNextctl: async () => "fixture",
    activeAutomationTraceFile: () => "", codexClawbrowserMCPArgs: () => [], codexUserMcp: () => ({ args: [] }),
    spawn() {
      calls.push("spawn");
      const child = fakeChild(1);
      queueMicrotask(() => child.emit("close", 0));
      return child;
    },
    reportBuiltinRun: ({ result }) => result, reportAgentResult: () => "",
    emit(channel, args) { if (channel === "agent:done") done.push([...args]); },
    ...overrides,
  };
  const invoke = vm.runInNewContext(`
    ${main.slice(main.indexOf("const children ="), main.indexOf("const terminals ="))}
    ${mainFunction("runBuiltinAgent")}
    ${mainFunction("invokeCommand")}
    invokeCommand
  `, context);
  return {
    calls, done,
    run: agentId => invoke("agent_run", { agentId, replyId: "guest", workspaceId: "local", chatTurn: { request: "now?" } }),
    stop: () => invoke("agent_terminate", { replyId: "guest" }),
    addProfile: () => invoke("workspace_profile_created", { workspaceId: "local", name: "test", runtime: "clawbrowser" }),
    assertClean() {
      assert.equal(files.size, 0);
      for (const scope of scopes) assert.equal(scope.size, 0);
    },
  };
}

for (const [agentId, setup, boundary] of [
  [BUILTIN_AGENT_ID, "ensureAgentControlServer", "fetch"],
  ["codex", "ensureAgentControlServer", "spawn"],
  ["codex", "resolveOrInstallNextctl", "spawn"],
  ["codex", "userMcp", "spawn"],
  [BUILTIN_AGENT_ID, "userMcp", "fetch"],
]) {
  test(`${agentId}: terminating during ${setup} prevents ${boundary}`, async () => {
    const pending = gate();
    const app = fixture(setup === "userMcp" ? { userMcp: () => ({ enabled: pending.wait }) } : { [setup]: pending.wait });
    const run = app.run(agentId);
    await pending.entered;
    assert.equal(await app.stop(), null);
    pending.release(setup === "userMcp" ? [] : "fixture");
    const result = await run;
    assert.deepEqual(app.calls, []);
    assert.equal(result.code, 130);
    assert.deepEqual(app.done.map(([id, code]) => [id, code]), [["guest", 130]]);
    app.assertClean();

    // Prove the same path reaches the boundary without a stop, and can reuse the ID.
    await app.run(agentId);
    assert.deepEqual(app.calls, [boundary]);
    app.assertClean();
  });
}

test("scope files use a private, exclusive name per run, independent of the stored reply ID", async () => {
  const created = [], removed = [];
  const app = fixture({ fs: {
    mkdir: async () => {},
    open: async (file, flags, mode) => {
      created.push(file);
      assert.equal(flags, "wx");
      assert.equal(mode, 0o600);
      return { writeFile: async () => {}, close: async () => {} };
    },
    unlink: async file => removed.push(file),
  } });
  await app.run("codex");
  await app.run("codex");
  assert.equal(new Set(created).size, 2);
  for (const file of created) {
    assert.equal(path.dirname(file), path.join("fixture", "chat-scopes"));
    assert.match(path.basename(file), /^[a-f0-9-]{36}\.json$/);
  }
  assert.deepEqual(removed, created);
});

test("a failed scope creation cannot delete an existing file", async () => {
  const removed = [];
  const fail = async () => { throw Object.assign(Error("exists"), { code: "EEXIST" }); };
  const app = fixture({ fs: { mkdir: async () => {}, open: fail, writeFile: fail, unlink: async file => removed.push(file) } });
  await assert.rejects(app.run("codex"), { code: "EEXIST" });
  assert.deepEqual(removed, []);
  assert.deepEqual(app.calls, []);
  app.assertClean();
});

test("a failed scope write closes and removes only the newly created file", async () => {
  const steps = [];
  const app = fixture({ fs: {
    mkdir: async () => {},
    open: async file => ({
      writeFile: async () => { throw Error("disk full"); },
      close: async () => steps.push(["close", file]),
    }),
    unlink: async file => steps.push(["remove", file]),
  } });
  await assert.rejects(app.run("codex"), /disk full/);
  assert.deepEqual(steps.map(([op]) => op), ["close", "remove"]);
  assert.equal(steps[0][1], steps[1][1]);
  assert.deepEqual(app.calls, []);
  app.assertClean();
});

test("failed setup releases the scope and reply ID without swallowing the error", async () => {
  const app = fixture({ resolveOrInstallNextctl: async () => { throw Error("setup failed"); } });
  await assert.rejects(app.run("codex"), /setup failed/);
  app.assertClean();
  assert.deepEqual(app.calls, []);
  await app.stop();
  await app.run("claude");
  assert.deepEqual(app.calls, ["spawn"]);
  app.assertClean();
});

test("a duplicate reply cannot replace the pending run or steal its stop", async () => {
  const pending = gate();
  const app = fixture({ resolveOrInstallNextctl: pending.wait });
  const first = app.run("codex");
  await pending.entered;
  await assert.rejects(app.run(BUILTIN_AGENT_ID), /already running/);
  await app.stop();
  pending.release("fixture");
  assert.equal((await first).code, 130);
  assert.deepEqual(app.calls, []);
  app.assertClean();
});

test("an in-flight scope update cannot restore control after a stop during setup", async () => {
  const pending = gate();
  const update = gate();
  const done = Promise.withResolvers();
  const app = fixture({
    resolveOrInstallNextctl: pending.wait, addChatWorkspaceProfile: update.wait,
    emit(channel) { if (channel === "agent:done") done.resolve(); },
  });
  const run = app.run("codex");
  await pending.entered;
  const adding = app.addProfile();
  await update.entered;
  await app.stop();
  pending.release("fixture");
  await done.promise;
  update.release(new Map());
  await Promise.all([run, adding]);
  app.assertClean();
});

test("a late termination cannot unregister a new CLI run reusing the reply ID", async () => {
  const stopped = [];
  const termination = Promise.withResolvers();
  let started = Promise.withResolvers();
  const app = fixture({
    spawn() {
      const child = fakeChild(stopped.length + 1);
      started.resolve(child);
      return child;
    },
    terminateProcessTree(pid) { stopped.push(pid); return termination.promise; },
  });
  const first = app.run("codex");
  const oldChild = await started.promise;
  const stop = app.stop();
  oldChild.emit("close", 1);
  await first;
  started = Promise.withResolvers();
  const second = app.run("codex");
  const child = await started.promise;
  termination.resolve();
  await stop;
  await app.stop();
  child.emit("close", 1);
  await second;
  assert.deepEqual(stopped, [1, 2]);
  app.assertClean();
});
