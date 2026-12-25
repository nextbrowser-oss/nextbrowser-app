import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("./electronBridge", () => ({
  invoke: bridge.invoke,
  listen: bridge.listen,
  filePathForFile: () => "",
}));

vi.mock("./lib/analytics", () => ({
  setAnalyticsUserId: vi.fn(),
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
  trackTiming: vi.fn(),
}));

const reporting = vi.hoisted(() => ({ reportUserFacingError: vi.fn(), reportUserFacingMessage: vi.fn() }));
vi.mock("./lib/errorReporting", () => reporting);

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, String(value)); },
  };
}

function jsonResult(data: unknown) {
  return {
    stdout: JSON.stringify({ ok: true, data }),
    stderr: "",
    code: 0,
  };
}

function mockDesktop(identityValid: boolean, options?: { ownerId?: string; appData?: Record<string, string> }) {
  const ownerId = options?.ownerId ?? "owner-1";
  const appData = options?.appData ?? {};
  bridge.listen.mockResolvedValue(() => {});
  bridge.invoke.mockImplementation(async (command: string, payload?: { args?: string[]; name?: string; content?: string }) => {
    switch (command) {
      case "local_home_sessions":
        if (payload?.content !== undefined) appData["local/sessions.json"] = payload.content;
        return appData["local/sessions.json"] ?? null;
      case "app_data_read":
        return appData[payload?.name ?? ""] ?? null;
      case "app_data_write":
        appData[payload?.name ?? ""] = payload?.content ?? "";
        return undefined;
      case "working_directory":
        return "";
      case "nextctl_resolve":
        return "/tmp/nextctl";
      case "nextctl_version":
        return "nextctl 1.0.0";
      case "nextctl_supports_skill":
        return true;
      case "nextctl_install_status":
        return { status: "idle" };
      case "account_logout":
        return null;
      case "agent_authorize":
        throw new Error("agent unavailable in test");
      case "nextctl_run": {
        const args = payload?.args ?? [];
        if (args[0] === "identity") {
          return jsonResult({
            identity: {
              valid: identityValid,
              key_id: identityValid ? "key-1" : undefined,
              owner_id: identityValid ? ownerId : undefined,
              email: identityValid ? "person@example.com" : undefined,
              name: identityValid ? "QA Person" : undefined,
            },
          });
        }
        if (args[0] === "proxy-traffic") {
          return jsonResult({
            proxy_traffic: {
              limited: false,
              used_bytes: 0,
              state: "ok",
            },
          });
        }
        if (args[0] === "profiles") return jsonResult({ profiles: [] });
        if (args[0] === "status") return jsonResult({ status: "stopped" });
        if (args[0] === "skill") return jsonResult({ categories: [] });
        return { stdout: "", stderr: "", code: 0 };
      }
      default:
        throw new Error(`Unexpected bridge command: ${command}`);
    }
  });
}

// The longest the splash waits for a first run to set up the CLI.
const BOOTSTRAP_CLI_SETUP_WAIT_MS = 180_000;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", memoryStorage());
  bridge.invoke.mockReset();
  bridge.listen.mockReset();
  reporting.reportUserFacingError.mockClear();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("desktop account bootstrap", () => {
  it("restores a connected account only from a valid identity", async () => {
    mockDesktop(true);
    const { useStore } = await import("./store");

    await useStore.getState().bootstrap();

    expect(useStore.getState()).toMatchObject({
      authed: true,
      accountEmail: "person@example.com",
      accountName: "QA Person",
      nextctlAvailable: true,
    });
  });

  it("keeps the account disconnected when the stored identity is invalid", async () => {
    mockDesktop(false);
    const { useStore } = await import("./store");

    await useStore.getState().bootstrap();

    expect(useStore.getState()).toMatchObject({
      authed: false,
      accountEmail: undefined,
      nextctlAvailable: true,
    });
    const nextctlCalls = bridge.invoke.mock.calls
      .filter(([command]) => command === "nextctl_run")
      .map(([, payload]) => payload.args as string[]);
    expect(nextctlCalls.some((args) => args[0] === "proxy-traffic")).toBe(false);
  });

  it("persists guest chats in the installation and restores them only after leaving the account", async () => {
    const appData: Record<string, string> = {};
    mockDesktop(false, { appData });
    const { useStore } = await import("./store");
    await useStore.getState().bootstrap();
    const id = useStore.getState().createProject("Local draft", "chat", "codex");
    await vi.waitFor(() => expect(appData["local/sessions.json"]).toContain(id));
    expect(appData["conversations.json"]).toBeUndefined();
    vi.resetModules();
    const second = (await import("./store")).useStore;
    await second.getState().bootstrap();
    expect(second.getState().conversations.map(c => c.id)).toEqual([id]);
    mockDesktop(true, { appData });
    await second.getState().login("test-key");
    expect(second.getState().authed).toBe(true);
    expect(second.getState().conversations).toEqual([]);
    expect(appData["conversations.json"] ?? "").not.toContain(id);
    expect(bridge.invoke.mock.calls.some(([cmd]) => cmd === "project_put")).toBe(false);
    await second.getState().logout();
    expect(second.getState().conversations.map(c => c.id)).toEqual([id]);
  });

  it("clears the saved credential before disconnecting the account", async () => {
    bridge.invoke.mockResolvedValue(null);
    const { useStore } = await import("./store");
    useStore.setState({
      authed: true,
      accountEmail: "person@example.com",
      accountName: "Previous user",
      accountOwnerId: "previous-owner",
      profiles: [{ name: "work" }],
      selectedProfile: "work",
    });

    await useStore.getState().logout();

    expect(bridge.invoke).toHaveBeenCalledWith("account_logout");
    expect(useStore.getState()).toMatchObject({
      authed: false,
      accountEmail: undefined,
      accountName: undefined,
      accountOwnerId: undefined,
      profiles: [],
      selectedProfile: undefined,
    });
  });

  it("keeps the local agent connection across Nextbrowser account logout", async () => {
    bridge.invoke.mockResolvedValue(null);
    const { useStore } = await import("./store");
    useStore.setState((state) => ({
      authed: true,
      runtime: {
        ...state.runtime,
        codex: { ...state.runtime.codex, ready: true, loggedIn: true, version: "1.2.3" },
      },
      agentId: "codex",
    }));
    await useStore.getState().logout();
    expect(useStore.getState().authed).toBe(false);
    expect(useStore.getState().agentReady()).toBe(true);
    expect(useStore.getState().runtime.codex.version).toBe("1.2.3");
    expect(useStore.getState().runtime.codex.queue).toEqual([]);
  });

  it("signs out when cloud sync fails and restores the pending work only to its owner", async () => {
    const workspace = {
      id: "offline-ws", name: "Offline work", profileNames: [], profileToolsets: {}, profileProxyIds: {},
      createdAt: 1_800_000_000_000, updatedAt: 1_800_000_000_000,
    };
    const chat = {
      id: "offline-chat", title: "Offline draft", workspaceId: workspace.id, agent: "codex",
      messages: [], createdAt: workspace.createdAt, updatedAt: workspace.updatedAt,
    };
    const appData: Record<string, string> = {
      "workspaces.json": JSON.stringify([workspace]), "conversations.json": JSON.stringify([chat]),
    };
    mockDesktop(true, { appData });
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    const { useStore } = await import("./store");
    const syncProjects = vi.fn().mockResolvedValue(undefined);
    useStore.setState({ syncProjects });
    await useStore.getState().bootstrap();
    useStore.setState({ projectRevisions: { [chat.id]: 4 }, workspaceRevisions: { [workspace.id]: 3 } });

    syncProjects.mockRejectedValueOnce(new Error("Project sync failed (401)"));
    await useStore.getState().logout();
    expect(bridge.invoke).toHaveBeenCalledWith("account_logout");
    expect(useStore.getState()).toMatchObject({ authed: false, tab: "account", workspaces: [], conversations: [] });
    expect(JSON.parse(appData["conversations.json"])).toEqual([]);

    mockDesktop(true, { appData, ownerId: "owner-2" });
    await useStore.getState().login("other-test-key");
    expect(useStore.getState()).toMatchObject({ authed: true, workspaces: [], conversations: [] });
    await useStore.getState().logout();

    mockDesktop(true, { appData });
    await useStore.getState().login("original-test-key");
    expect(useStore.getState()).toMatchObject({
      authed: true, workspaces: [workspace], conversations: [chat], activeWorkspaceId: workspace.id,
      projectRevisions: { [chat.id]: 4 }, workspaceRevisions: { [workspace.id]: 3 },
    });
    expect(JSON.parse(appData["conversations.json"])).toMatchObject([{ id: chat.id }]);
  });

  it("retains the credential and draft if the offline copy cannot be written", async () => {
    const workspace = { id: "draft", name: "Draft", profileNames: [], profileToolsets: {}, createdAt: 1, updatedAt: 2 };
    bridge.invoke.mockImplementation(async (command: string) => {
      if (command === "app_data_write") throw new Error("disk full");
      return null;
    });
    const { useStore } = await import("./store");
    useStore.setState({
      authed: true, accountOwnerId: "owner-1", workspaces: [workspace],
      syncProjects: vi.fn().mockRejectedValue(new Error("Offline")),
    });
    await expect(useStore.getState().logout()).rejects.toThrow("disk full");
    expect(bridge.invoke).not.toHaveBeenCalledWith("account_logout");
    expect(useStore.getState()).toMatchObject({ authed: true, loggingOut: false, workspaces: [workspace] });
  });

  it("restores local schedules after signing out and back into the same account", async () => {
    const scheduledRun = {
      id: "qa-schedule", title: "QA schedule", prompt: "Check status", agent: "codex",
      hour: 12, minute: 0, weekdays: [2], enabled: false, workspaceId: "qa-workspace",
    };
    const appData = { "scheduled-runs.json": JSON.stringify([scheduledRun]) };
    mockDesktop(true, { appData });
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    const { useStore } = await import("./store");
    useStore.setState({ syncProjects: vi.fn().mockResolvedValue(undefined) });

    await useStore.getState().bootstrap();
    expect(useStore.getState().scheduledRuns.map((run) => run.id)).toEqual(["qa-schedule"]);

    await useStore.getState().logout();
    expect(useStore.getState().scheduledRuns).toEqual([]);
    expect(JSON.parse(appData["scheduled-runs.json"])).toEqual([]);

    await useStore.getState().login("qa-key");
    expect(useStore.getState().scheduledRuns.map((run) => run.id)).toEqual(["qa-schedule"]);
  });

  it("restores editable private scripts after sign-out", async () => {
    const script = {
      id: "qa-script", title: "Private QA script", domain: "", instructions: "Do nothing",
      createdAt: 1, updatedAt: 2, serverSlug: "private-qa-script",
    };
    const skill = {
      id: "qa-skill", title: "Private QA skill", domain: "example.com", task: "Open example.com",
      instructions: "Open example.com", actions: [], capability: "navigation",
      parametersSchema: { type: "object", properties: {} }, outputSchema: { type: "object", properties: {} },
      recipe: { version: 1, capability: "navigation", actions: [] }, createdAt: 1, updatedAt: 2,
    };
    const appData: Record<string, string> = {
      "custom-scripts.json": JSON.stringify([script]),
      "local-skills.json": JSON.stringify([skill]),
    };
    mockDesktop(true, { appData });
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    const { useStore } = await import("./store");
    useStore.setState({ syncProjects: vi.fn().mockResolvedValue(undefined) });

    await useStore.getState().bootstrap();
    await useStore.getState().logout();
    expect(useStore.getState().customScripts).toEqual([]);
    await useStore.getState().login("qa-key");
    expect(useStore.getState().customScripts.map((item) => item.title)).toEqual(["Private QA script"]);
    expect(useStore.getState().localSkills.map((item) => item.title)).toEqual(["Private QA skill"]);

    const archive = JSON.parse(appData["authored-content-by-account.json"]);
    expect(archive["owner-1"].scripts).toHaveLength(1);
    expect(archive["owner-1"].skills).toHaveLength(1);
    expect(archive["owner-2"]).toBeUndefined();
  });

  it("does not restore another account's editable scripts or workflow skills", async () => {
    const appData = {
      "authored-content-by-account.json": JSON.stringify({
        "owner-1": {
          scripts: [{ id: "foreign-script", title: "Private", domain: "", instructions: "Do nothing", createdAt: 1, updatedAt: 1 }],
          skills: [{ id: "foreign-skill", title: "Private skill", instructions: "Do nothing", createdAt: 1, updatedAt: 1 }],
        },
      }),
    };
    mockDesktop(true, { ownerId: "owner-2", appData });
    const { useStore } = await import("./store");

    await useStore.getState().bootstrap();
    expect(useStore.getState().customScripts).toEqual([]);
    expect(useStore.getState().localSkills).toEqual([]);
  });

  it("does not resurrect a deleted script on a same-account restart", async () => {
    mockDesktop(true, {
      appData: {
        "custom-scripts.json": "[]",
        "authored-content-by-account.json": JSON.stringify({
          "owner-1": {
            scripts: [{ id: "deleted-script", title: "Deleted", domain: "", instructions: "Do nothing", createdAt: 1, updatedAt: 1 }],
            skills: [],
          },
        }),
      },
    });
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    const { useStore } = await import("./store");

    await useStore.getState().bootstrap();
    expect(useStore.getState().customScripts).toEqual([]);
  });

  it("does not restore another account's archived schedules", async () => {
    const appData = {
      "scheduled-runs-by-account.json": JSON.stringify({
        "owner-1": [{ id: "foreign-run", title: "Private", prompt: "Private", agent: "codex", hour: 12, minute: 0, weekdays: [2], enabled: false }],
      }),
    };
    mockDesktop(true, { ownerId: "owner-2", appData });
    const { useStore } = await import("./store");

    await useStore.getState().bootstrap();
    expect(useStore.getState().scheduledRuns).toEqual([]);
  });

  it("does not resurrect a deleted schedule on a same-account restart", async () => {
    const oldRun = { id: "deleted-run", title: "Old", prompt: "Old", agent: "codex", hour: 12, minute: 0, weekdays: [2], enabled: false };
    mockDesktop(true, {
      appData: {
        "scheduled-runs.json": "[]",
        "scheduled-runs-by-account.json": JSON.stringify({ "owner-1": [oldRun] }),
      },
    });
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    const { useStore } = await import("./store");

    await useStore.getState().bootstrap();
    expect(useStore.getState().scheduledRuns).toEqual([]);
  });

  it("stays connected when the saved credential cannot be cleared", async () => {
    const appData: Record<string, string> = {};
    bridge.invoke.mockImplementation(async (command, payload) => {
      if (command === "account_logout") throw new Error("permission denied");
      if (command === "app_data_write") appData[payload.name] = payload.content;
      return null;
    });
    const { useStore } = await import("./store");
    useStore.setState({
      authed: true, accountEmail: "person@example.com", accountOwnerId: "owner-1",
      workspaces: [{ id: "draft", name: "Draft", profileNames: [], profileToolsets: {}, createdAt: 1, updatedAt: 2 }],
      syncProjects: vi.fn().mockRejectedValue(new Error("Offline")),
    });

    await expect(useStore.getState().logout()).rejects.toThrow("permission denied");

    expect(useStore.getState()).toMatchObject({
      authed: true,
      accountEmail: "person@example.com",
      workspaces: [{ id: "draft" }],
    });
    const recoveryFile = Object.keys(appData).find(name => name.startsWith("pending-projects-"))!;
    expect(appData[recoveryFile]).toBe("null");
  });

  it("flags loggingOut only while logout is actually waiting on sync, and always clears it", async () => {
    // Background sync stays silent (App.tsx only shows the sync-status UI
    // while loggingOut is true); a sync that blocks the account switch is
    // the one case worth surfacing.
    bridge.invoke.mockResolvedValue(null);
    const { useStore } = await import("./store");
    let releaseSync!: () => void;
    const sync = new Promise<void>((resolve) => { releaseSync = resolve; });
    useStore.setState({
      authed: true,
      accountEmail: "person@example.com",
      syncProjects: vi.fn(() => sync),
    });
    expect(useStore.getState().loggingOut).toBe(false);

    const logoutPromise = useStore.getState().logout();
    await vi.waitFor(() => expect(useStore.getState().loggingOut).toBe(true));

    releaseSync();
    await logoutPromise;

    expect(useStore.getState().loggingOut).toBe(false);
  });

  it("clears loggingOut even when logout fails", async () => {
    bridge.invoke.mockRejectedValue(new Error("permission denied"));
    const { useStore } = await import("./store");
    useStore.setState({ authed: true, accountEmail: "person@example.com" });

    await expect(useStore.getState().logout()).rejects.toThrow("permission denied");

    expect(useStore.getState().loggingOut).toBe(false);
  });
});

const chat = (id: string, messages: object[] = []) => ({
  id, title: id, agent: "codex", messages, createdAt: 1_800_000_000_000, updatedAt: 1_800_000_000_000,
});

async function launchDesktop() {
  vi.resetModules();
  const { useStore } = await import("./store");
  const syncProjects = vi.fn(async () => {});
  useStore.setState({ syncProjects, refreshAll: vi.fn(async () => {}), authorizeAgent: vi.fn(async () => {}) });
  await useStore.getState().bootstrap();
  expect(useStore.getState().startupError).toBeUndefined();
  return useStore;
}

describe("installation-local sessions", () => {
  it("never dispatches the guest request or its title before a durable streaming checkpoint", async () => {
    const appData: Record<string, string> = {};
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    store.setState(s => ({ agentId: "codex", recheckLogin: vi.fn(async () => {}),
      runtime: { ...s.runtime, codex: { ...s.runtime.codex, ready: true, loggedIn: true } } }));
    const normal = bridge.invoke.getMockImplementation()!;
    let diskFull = true;
    const dispatch = vi.fn();
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" && diskFull && payload?.content?.includes("streaming")) throw Error("disk full");
      if (cmd === "agent_run" || cmd === "workflow_author_run") {
        dispatch(cmd);
        return { code: 0, stdout: "finished", stderr: "" };
      }
      return normal(cmd, payload);
    });
    store.getState().enqueue("Not delivered");
    await vi.waitFor(() => expect(store.getState().activeConversation()?.messages[1]).toMatchObject({
      status: "failed", text: expect.stringContaining("not sent"),
    }));
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().anyAgentRunning()).toBe(false);
    diskFull = false;
    await store.getState().retryLocalSessions();
    expect(dispatch).not.toHaveBeenCalled();
    store.getState().enqueue("Explicit resend");
    await vi.waitFor(() => expect(appData["local/sessions.json"]).toContain("finished"));
    expect(dispatch.mock.calls.filter(([cmd]) => cmd === "agent_run")).toHaveLength(1);
    expect(JSON.parse(appData["local/sessions.json"])[0].messages[1].status).toBe("failed");
  });

  it("stops account jobs before clearing the cache and ignores late events while guest history loads", async () => {
    const appData: Record<string, string> = { "local/sessions.json": JSON.stringify([chat("guest")]) };
    mockDesktop(true, { appData });
    const store = await launchDesktop();
    store.setState(s => ({ agentId: "codex", recheckLogin: vi.fn(async () => {}),
      runtime: { ...s.runtime, codex: { ...s.runtime.codex, ready: true, loggedIn: true } } }));
    const normal = bridge.invoke.getMockImplementation()!;
    let release!: () => void, finish!: () => void;
    const loading = new Promise<void>(resolve => { release = resolve; });
    const order: string[] = [];
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "agent_run") return new Promise(resolve => { finish = () => resolve({ code: 0, stdout: "late", stderr: "" }); });
      if (cmd === "agent_terminate") return order.push(`stop:${payload.replyId}`);
      if (cmd === "app_data_write" && payload.name === "conversations.json" && payload.content === "[]") order.push("clear");
      if (cmd === "local_home_sessions") { order.push("read"); await loading; }
      return normal(cmd, payload);
    });
    const running = store.getState().enqueue("account secret");
    await vi.waitFor(() => expect(finish).toBeDefined());
    const cid = store.getState().activeConversation()!.id;
    store.getState().enqueue("queued secret");
    const logout = store.getState().logout();
    await vi.waitFor(() => expect(order).toContain("read"));
    expect(localStorage.getItem("cachedAccountOwnerId")).toBeNull();
    const emit = (event: string, ...args: unknown[]) => bridge.listen.mock.calls.find(([cmd]) => cmd === event)![1]({ payload: [running, ...args] });
    emit("agent:chunk", "late chunk");
    emit("agent:report", { plan: ["late report"] });
    emit("agent:done", 0, "", "late result");
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect.soft(appData["conversations.json"]).toBe("[]");
    expect.soft(order).toEqual([`stop:${running}`, "clear", "read"]);
    expect.soft(store.getState().enqueue("late prompt", undefined, cid)).toBeUndefined();
    store.getState().appendToMessage(cid, running!, "late edit");
    release();
    await logout;
    await vi.advanceTimersByTimeAsync(0);
    expect(appData["conversations.json"]).toBe("[]");
    expect(store.getState()).toMatchObject({ authed: false, loggingOut: false, conversations: [{ id: "guest" }],
      runtime: { codex: { ready: true, isConsuming: false, queue: [] } } });
    mockDesktop(false, { appData });
    expect((await launchDesktop()).getState().conversations.map(c => c.id)).toEqual(["guest"]);
  });

  it("reconciles stale streaming and queued replies once on logout, before a guest can resume them", async () => {
    const appData = { "local/sessions.json": JSON.stringify([chat("on-disk", [
      { id: "interrupted", role: "assistant", text: "partial", status: "streaming", createdAt: 1 },
      { id: "user", role: "user", text: "only once", status: "done", createdAt: 2 },
      { id: "waiting", role: "assistant", text: "", status: "queued", createdAt: 3 },
    ])]) };
    mockDesktop(true, { appData });
    const store = await launchDesktop();
    const normal = bridge.invoke.getMockImplementation()!;
    const dispatch = vi.fn();
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "agent_run") {
        dispatch(payload.replyId, JSON.parse(appData["local/sessions.json"])[0].messages[2].status);
        return { code: 0, stdout: "finished", stderr: "" };
      }
      return normal(cmd, payload);
    });
    let release!: () => void;
    const checking = new Promise<void>(resolve => { release = resolve; });
    const check = vi.fn(() => checking);
    store.setState(s => ({ agentId: "codex", recheckLogin: check,
      runtime: { ...s.runtime, codex: { ...s.runtime.codex, ready: true, loggedIn: true } } }));
    await store.getState().logout();
    expect(store.getState().conversations[0].messages[0]).toMatchObject({ status: "cancelled", text: "partial\n[stopped]" });
    store.getState().reconcileQueues();
    expect(check).toHaveBeenCalledOnce();
    release();
    await vi.waitFor(() => expect(appData["local/sessions.json"]).toContain("finished"));
    expect(dispatch.mock.calls).toEqual([["waiting", "streaming"]]);
    mockDesktop(false, { appData });
    const restarted = await launchDesktop();
    expect(restarted.getState().conversations[0].messages[2].status).toBe("done");
    expect(restarted.getState().runtime.codex.queue).toEqual([]);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it("terminates a guest turn and cancels its queue on login without a late result interrupting the account", async () => {
    const appData: Record<string, string> = {};
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    store.setState(s => ({ agentId: "codex", recheckLogin: vi.fn(async () => {}),
      runtime: { ...s.runtime, codex: { ...s.runtime.codex, ready: true, loggedIn: true } } }));
    mockDesktop(true, { appData });
    const normal = bridge.invoke.getMockImplementation()!;
    const turns: { replyId: string; finish: () => void; reject: () => void }[] = [];
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "agent_run") return new Promise((resolve, reject) => turns.push({
        replyId: payload.replyId, finish: () => resolve({ code: 0, stdout: "done", stderr: "" }),
        reject: () => reject(Error("terminated")),
      }));
      if (cmd === "agent_terminate") return null;
      return normal(cmd, payload);
    });
    const running = store.getState().enqueue("Guest running");
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const chunk = bridge.listen.mock.calls.find(([cmd]) => cmd === "agent:chunk")![1];
    chunk({ payload: [running, "partial"] });
    const queued = store.getState().enqueue("Guest queued");
    await store.getState().login("test-key");
    expect(bridge.invoke.mock.calls.filter(([cmd]) => cmd === "agent_terminate")).toEqual([["agent_terminate", { replyId: running }]]);
    expect(store.getState()).toMatchObject({ authed: true, conversations: [], runtime: { codex: {
      ready: true, loggedIn: true, queue: [], isConsuming: false, pendingStop: false,
    } } });
    expect(store.getState().anyAgentRunning()).toBe(false);
    const account = store.getState().enqueue("Account only");
    await vi.waitFor(() => expect(turns.map(t => t.replyId)).toEqual([running, account]));
    turns[0].reject();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().runtime.codex).toMatchObject({ runningReplyId: account, isConsuming: true });
    expect(appData["conversations.json"]).not.toContain("Guest");
    turns[1].finish();
    await vi.waitFor(() => expect(store.getState().anyAgentRunning()).toBe(false));
    await store.getState().logout();
    chunk({ payload: [running, "late"] });
    store.getState().reconcileQueues();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().conversations[0].messages).toMatchObject([
      { text: "Guest running" }, { id: running, status: "cancelled", text: "partial\n[stopped]" },
      { text: "Guest queued" }, { id: queued, status: "cancelled" },
    ]);
    expect(turns).toHaveLength(2);
    expect(store.getState().runtime.codex.queue).toEqual([]);
    expect(appData["local/sessions.json"]).not.toContain("Account only");
  });

  it("retries deleting the last local session without sending a project deletion to an account", async () => {
    const appData = { "local/sessions.json": JSON.stringify([chat("only")]) };
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" && payload?.content) throw Error("no space");
      return normal(cmd, payload);
    });
    await store.getState().deleteConversation("only");
    await vi.waitFor(() => expect(store.getState().localSessions).toBe("write-error"));
    mockDesktop(false, { appData });
    await store.getState().retryLocalSessions();
    expect(appData["local/sessions.json"]).toBe("[]");
    expect(bridge.invoke.mock.calls.some(([cmd]) => cmd === "project_delete")).toBe(false);
  });

  it("retains the last guest edit when a second write fails while login drains the first", async () => {
    const appData: Record<string, string> = {};
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    mockDesktop(true, { appData });
    const normal = bridge.invoke.getMockImplementation()!;
    let release!: () => void;
    const firstWrite = new Promise<void>(resolve => { release = resolve; });
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" && payload?.content) {
        if (payload.content.includes("Last draft")) throw Error("no space");
        await firstWrite;
      }
      return normal(cmd, payload);
    });
    const id = store.getState().createProject("First draft", "chat", "codex");
    const login = store.getState().login("test-key");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().accountOwnerId).toBe("owner-1");
    store.getState().renameConversation(id, "Last draft");
    release();
    await login;
    expect(store.getState()).toMatchObject({ authed: true, conversations: [] });
    mockDesktop(false, { appData });
    await store.getState().logout();
    expect(store.getState().conversations).toMatchObject([{ id, title: "Last draft" }]);
    expect(appData["local/sessions.json"]).toContain("Last draft");
  });

  it("restores an unchanged history when the first read after logout failed", async () => {
    const appData = { "local/sessions.json": JSON.stringify([chat("previous")]) };
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    mockDesktop(true, { appData });
    await store.getState().login("test-key");
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions") throw Error("read failed");
      return normal(cmd, payload);
    });
    await store.getState().logout();
    expect(store.getState().localSessions).toBe("read-error");
    mockDesktop(false, { appData });
    await store.getState().retryLocalSessions();
    expect(store.getState().conversations.map(c => c.id)).toEqual(["previous"]);
    expect(JSON.parse(appData["local/sessions.json"])).toEqual([chat("previous")]);
  });

  it("replays only the failed edit on retry, not unchanged rows updated or deleted on disk", async () => {
    const appData = { "local/sessions.json": JSON.stringify([chat("a"), chat("b"), chat("c")]) };
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" && payload?.content) throw Error("disk full");
      return normal(cmd, payload);
    });
    store.getState().renameConversation("a", "Unsaved");
    await vi.waitFor(() => expect(store.getState().localSessions).toBe("write-error"));
    mockDesktop(false, { appData });
    appData["local/sessions.json"] = JSON.stringify([chat("a"), { ...chat("b"), title: "Newer", updatedAt: chat("b").updatedAt + 1000 }]);
    await store.getState().retryLocalSessions();
    const expected = [{ id: "a", title: "Unsaved" }, { id: "b", title: "Newer" }];
    expect(store.getState().conversations).toMatchObject(expected);
    expect(JSON.parse(appData["local/sessions.json"])).toMatchObject(expected);
  });

  it("does not overwrite a damaged installation file on retry or discard edits when the file is repaired", async () => {
    const appData = { "local/sessions.json": JSON.stringify([chat("original")]) };
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" && payload?.content) throw Error("no space");
      return normal(cmd, payload);
    });
    store.getState().renameConversation("original", "New name");
    await vi.waitFor(() => expect(store.getState().localSessions).toBe("write-error"));
    mockDesktop(false, { appData });
    appData["local/sessions.json"] = "[invalid";
    await store.getState().retryLocalSessions();
    expect(appData["local/sessions.json"]).toBe("[invalid");
    expect(store.getState().localSessions).toBe("read-error");
    appData["local/sessions.json"] = JSON.stringify([chat("original"), chat("recovered")]);
    await store.getState().retryLocalSessions();
    expect(JSON.parse(appData["local/sessions.json"])).toMatchObject([{ id: "original", title: "New name" }, { id: "recovered" }]);
  });

  it.each(["read", "write"])("keeps unsaved work across login and logout on a local %s failure, then retries", async failure => {
    const appData: Record<string, string> = { "local/sessions.json": JSON.stringify([chat("original")]) };
    function offline(signedIn: boolean) {
      mockDesktop(signedIn, { appData });
      const normal = bridge.invoke.getMockImplementation()!;
      bridge.invoke.mockImplementation(async (cmd, payload) => {
        if (cmd === "local_home_sessions" && (payload?.content == null ? "read" : "write") === failure) throw Error("disk offline");
        return normal(cmd, payload);
      });
    }
    offline(false);
    const store = await launchDesktop();
    const id = store.getState().createProject("New draft", "chat", "codex");
    store.getState().renameConversation(id, "Unsaved edit");
    await vi.waitFor(() => expect(store.getState().localSessions).toBe(`${failure}-error`));
    offline(true);
    await store.getState().login("test-key");
    expect(store.getState()).toMatchObject({ authed: true, loginError: undefined, conversations: [], localSessions: undefined });
    // A guest failure must not poison the account's own durability boundary.
    await store.getState().logout();
    expect(store.getState().conversations.find(c => c.id === id)?.title).toBe("Unsaved edit");
    expect(store.getState().localSessions).toBe(`${failure}-error`);
    expect(appData["conversations.json"]).not.toContain(id);
    expect(JSON.parse(appData["local/sessions.json"])).toEqual([chat("original")]);
    mockDesktop(false, { appData });
    await store.getState().retryLocalSessions();
    expect(store.getState().localSessions).toBe("ready");
    const restarted = await launchDesktop();
    expect(restarted.getState().conversations).toMatchObject([{ id: "original" }, { id, title: "Unsaved edit" }]);
  });

  it("switches from guest to the verified owner's history before publishing auth after CLI repair", async () => {
    const appData = { "conversations.json": JSON.stringify([chat("account")]), "local/sessions.json": JSON.stringify([chat("guest")]) };
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    store.setState({ nextctlCompatibilityError: "VERIFY_REQUIRED", nextctlAvailable: false, runtime: {} });
    expect(store.getState().conversations.map(c => c.id)).toEqual(["guest"]);
    mockDesktop(true, { appData });
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => cmd === "nextctl_reinstall" ? true : normal(cmd, payload));
    const mixed = vi.fn();
    const unsubscribe = store.subscribe(s => { if (s.authed && s.localSessions) mixed(); });
    await expect(store.getState().checkNextctlUpdate()).resolves.toBe(true);
    unsubscribe();
    expect(mixed).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({ authed: true, localSessions: undefined, conversations: [{ id: "account" }] });
    await store.getState().logout();
    expect(store.getState().conversations.map(c => c.id)).toEqual(["guest"]);
  });

  it("leaves a stamped account draft untouched while signed out and creates no empty installation file", async () => {
    const appData = { "conversations.json": JSON.stringify([chat("account-only")]) };
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState()).toMatchObject({ localSessions: "ready", conversations: [] });
    expect(bridge.invoke.mock.calls.filter(([cmd, args]) => cmd === "local_home_sessions" && args?.content)).toEqual([]);
    mockDesktop(true, { appData });
    await store.getState().login("test-key");
    expect(store.getState().conversations.map(c => c.id)).toEqual(["account-only"]);
  });

  it("preserves newer installed history on retry when legacy sessions were available before the first read", async () => {
    const legacy = chat("overlap");
    const installed = { ...legacy, title: "Edited on this device", updatedAt: legacy.updatedAt + 1000,
      messages: [{ id: "question", role: "user", text: "Keep this", status: "done", createdAt: 1 }] };
    const appData = { "conversations.json": JSON.stringify([legacy]), "local/sessions.json": "broken" };
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    expect(store.getState()).toMatchObject({ localSessions: "read-error", conversations: [{ id: legacy.id }] });
    expect(JSON.parse(appData["conversations.json"])).toEqual([legacy]);
    appData["local/sessions.json"] = JSON.stringify([installed]);
    await store.getState().retryLocalSessions();
    expect(JSON.parse(appData["local/sessions.json"])).toMatchObject([{ title: installed.title, messages: [{ text: "Keep this" }] }]);
    expect(JSON.parse(appData["conversations.json"])).toEqual([]);
  });

  it("does not replace account records added to the shared file during a failed installation write", async () => {
    const guest = chat("legacy");
    const account = { ...chat("account"), workspaceId: "owned" };
    const appData = { "conversations.json": JSON.stringify([guest]) };
    mockDesktop(true, { appData });
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" && payload?.content) {
        appData["conversations.json"] = JSON.stringify([guest, account]);
        throw Error("read only");
      }
      return normal(cmd, payload);
    });
    const store = await launchDesktop();
    expect(store.getState().authed).toBe(true);
    expect(JSON.parse(appData["conversations.json"])).toEqual(expect.arrayContaining([account, expect.objectContaining(guest)]));
    mockDesktop(true, { appData });
    const next = await launchDesktop();
    expect(next.getState().conversations.map(c => c.id)).toEqual([account.id]);
  });

  it("does not stamp an inaccessible foreign cache or drop the guest when clearing fails", async () => {
    const appData = { "conversations.json": JSON.stringify([chat("owner-1-only")]), "local/sessions.json": JSON.stringify([chat("guest")]) };
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    mockDesktop(false, { appData });
    const store = await launchDesktop();
    mockDesktop(true, { appData, ownerId: "owner-2" });
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "app_data_write" && payload.name === "conversations.json") throw Error("shared cache locked");
      return normal(cmd, payload);
    });
    await store.getState().login("other-key");
    expect(store.getState()).toMatchObject({ authed: false, accountOwnerId: undefined, loginError: expect.any(String),
      localSessions: "ready", conversations: [{ id: "guest" }] });
    expect(localStorage.getItem("cachedAccountOwnerId")).toBe("owner-1");
    mockDesktop(true, { appData });
    await store.getState().login("test-key");
    expect(store.getState()).toMatchObject({ authed: true, accountOwnerId: "owner-1", conversations: [{ id: "owner-1-only" }] });
  });

  it("falls back to the guest at boot when neither migration nor marking can finish", async () => {
    const appData: Record<string, string> = { "conversations.json": JSON.stringify([chat("legacy")]) };
    mockDesktop(true, { appData });
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" || (cmd === "app_data_write" && payload.name === "conversations.json")) throw Error("unavailable");
      return normal(cmd, payload);
    });
    const store = await launchDesktop();
    expect(store.getState()).toMatchObject({ authed: false, accountOwnerId: undefined, checking: false, loginError: expect.any(String),
      localSessions: "read-error", conversations: [{ id: "legacy" }] });
    expect(store.getState().syncProjects).not.toHaveBeenCalled();
    expect(localStorage.getItem("cachedAccountOwnerId")).toBeNull();
    mockDesktop(true, { appData });
    await store.getState().retryLocalSessions();
    await store.getState().login("test-key");
    expect(store.getState()).toMatchObject({ authed: true, conversations: [], loginError: undefined });
    expect(JSON.parse(appData["local/sessions.json"])).toMatchObject([{ id: "legacy" }]);
  });

  it.each(["read", "write", "pairing", "repair"])("keeps the guest and unsaved edits if the shared cache cannot be marked (%s)", async failure => {
    const legacy = chat("legacy");
    const appData: Record<string, string> = { "conversations.json": JSON.stringify([legacy]) };
    mockDesktop(false, { appData });
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" && payload?.content) throw Error("local disk full");
      return normal(cmd, payload);
    });
    const store = await launchDesktop();
    store.setState({ runtime: {} });
    store.getState().renameConversation(legacy.id, "Unsaved");
    await vi.advanceTimersByTimeAsync(0);
    mockDesktop(true, { appData });
    const signedIn = bridge.invoke.getMockImplementation()!;
    let release!: () => void;
    const metadata = new Promise<void>(resolve => { release = resolve; });
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "pairing_poll") return { status: "completed", api_key: "test-key" };
      if (cmd === "nextctl_reinstall") return true;
      if (cmd === "nextctl_resolve" && failure === "pairing") await metadata;
      if (cmd === (failure === "read" ? "app_data_read" : "app_data_write") && payload.name === "conversations.json") throw Error("shared file locked");
      return signedIn(cmd, payload);
    });
    if (failure === "pairing") {
      store.setState({ accountPairing: { pairingId: "id", verificationUrl: "", pollToken: "", expiresAt: "", status: "pending" } });
      await store.getState().pollAccountPairing();
      release();
      await vi.advanceTimersByTimeAsync(0);
    } else if (failure === "repair") {
      store.setState({ nextctlCompatibilityError: "VERIFY_REQUIRED", nextctlAvailable: false });
      await expect(store.getState().checkNextctlUpdate()).resolves.toBe(true);
      expect(store.getState().nextctlAvailable).toBe(true);
    } else await store.getState().login("test-key");
    expect(store.getState()).toMatchObject({ authed: false, accountOwnerId: undefined, accountEmail: undefined, accountName: undefined,
      loginError: expect.any(String), isLoggingIn: false, localSessions: "write-error", conversations: [{ id: legacy.id, title: "Unsaved" }] });
    expect(store.getState().syncProjects).not.toHaveBeenCalled();
    expect(localStorage.getItem("cachedAccountOwnerId")).toBeNull();
    expect(JSON.parse(appData["conversations.json"])).toEqual([legacy]);
    mockDesktop(true, { appData });
    await store.getState().login("test-key");
    expect(store.getState()).toMatchObject({ authed: true, accountOwnerId: "owner-1", loginError: undefined, conversations: [] });
    expect(localStorage.getItem("cachedAccountOwnerId")).toBe("owner-1");
    expect(JSON.parse(appData["conversations.json"])).toMatchObject([{ id: legacy.id, pendingLocalHome: true }]);
    await store.getState().logout();
    expect(store.getState().conversations).toMatchObject([{ id: legacy.id, title: "Unsaved" }]);
    expect(appData["local/sessions.json"]).toContain("Unsaved");
    expect(appData["conversations.json"]).toBe("[]");
  });

  it("keeps a failed migration out of a signed-in cache across restart and only removes confirmed copies", async () => {
    const guest = chat("pending");
    const appData: Record<string, string> = { "conversations.json": JSON.stringify([guest]) };
    mockDesktop(true, { appData });
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "local_home_sessions" && payload?.content) throw new Error("read only");
      return normal(cmd, payload);
    });
    const first = await launchDesktop();
    expect(first.getState()).toMatchObject({ authed: true, conversations: [] });
    const id = first.getState().createProject("Account draft", "chat", "codex");
    await vi.waitFor(() => expect(appData["conversations.json"]).toContain(id));
    expect(appData["conversations.json"]).toContain(guest.id);
    expect(appData["local/sessions.json"]).toBeUndefined();
    const second = await launchDesktop();
    expect(second.getState().conversations.map(c => c.id)).toEqual([id]);
    mockDesktop(true, { appData });
    const third = await launchDesktop();
    expect(third.getState().conversations.map(c => c.id)).toEqual([id]);
    expect(JSON.parse(appData["conversations.json"])).toMatchObject([{ id }]);
    expect(JSON.parse(appData["local/sessions.json"])).toMatchObject([{ id: guest.id }]);
    await third.getState().logout();
    expect(third.getState().conversations.map(c => c.id)).toEqual([guest.id]);
  });

  it("isolates unstamped history before queue reconciliation and sync, even on an authenticated first boot", async () => {
    const guest = chat("legacy", [
      { id: "u", role: "user", text: "private question", status: "done", createdAt: 1 },
      { id: "r", role: "assistant", text: "", status: "queued", createdAt: 2 },
    ]);
    const appData = {
      "conversations.json": JSON.stringify([guest, chat("duplicate")]),
      "local/sessions.json": JSON.stringify([chat("installed"), { ...chat("duplicate"), title: "Edited locally" }]),
    };
    mockDesktop(true, { appData });
    const { useStore } = await import("./store");
    const seen: string[] = [];
    const inspect = () => { seen.push(...useStore.getState().conversations.map(c => c.id)); };
    const reconcileQueues = useStore.getState().reconcileQueues;
    useStore.setState({ reconcileQueues: () => { inspect(); reconcileQueues(); }, syncProjects: async () => inspect() });
    await useStore.getState().bootstrap();
    expect(seen).toEqual([]);
    expect(useStore.getState()).toMatchObject({ authed: true, conversations: [], runtime: { codex: { queue: [] } } });
    expect(JSON.parse(appData["conversations.json"])).toEqual([]);
    expect(JSON.parse(appData["local/sessions.json"])).toMatchObject([
      { id: "installed" }, { id: "duplicate", title: "Edited locally" }, { id: "legacy", messages: [{ text: "private question" }, {}] },
    ]);
    const restarted = await launchDesktop();
    expect(restarted.getState()).toMatchObject({ authed: true, conversations: [], runtime: { codex: { queue: [] } } });
    await restarted.getState().logout();
    expect(restarted.getState().conversations.map(c => c.id)).toEqual(["installed", "duplicate", "legacy"]);
  });
});

describe("account cache ownership at boot", () => {
  it("drops a workspace cache stamped for a different account before it can reach cloud sync", async () => {
    const staleWorkspace = {
      id: "ws-from-account-0",
      name: "stale",
      profileNames: [],
      profileToolsets: {},
      profileProxyIds: {},
      createdAt: 1,
      updatedAt: 1,
    };
    mockDesktop(true, {
      ownerId: "owner-1",
      appData: { "workspaces.json": JSON.stringify([staleWorkspace]) },
    });
    const { useStore } = await import("./store");
    localStorage.setItem("cachedAccountOwnerId", "owner-0");
    const syncProjects = vi.fn().mockResolvedValue(undefined);
    useStore.setState({ syncProjects });

    await useStore.getState().bootstrap();

    expect(useStore.getState().workspaces).toEqual([]);
    expect(syncProjects).toHaveBeenCalledOnce();
    expect(localStorage.getItem("cachedAccountOwnerId")).toBe("owner-1");
    const writes = bridge.invoke.mock.calls.filter(([command]) => command === "app_data_write");
    const workspaceWrite = writes.find(([, payload]) => (payload as { name?: string })?.name === "workspaces.json");
    expect(workspaceWrite?.[1]).toMatchObject({ content: "[]" });
    // clearAccountEntityCache's key must match the file X_REPLY_STATE_FILE
    // actually reads/writes ("x-reply-state.json", hyphenated) — a stray
    // "xreply-state.json" (no hyphen) would silently no-op and leave the
    // real state file uncleared.
    const xReplyWrite = writes.find(([, payload]) => (payload as { name?: string })?.name === "x-reply-state.json");
    expect(xReplyWrite?.[1]).toMatchObject({ content: "null" });
    expect(writes.some(([, payload]) => (payload as { name?: string })?.name === "xreply-state.json")).toBe(false);
  });

  it("keeps the workspace cache when it is stamped for the same account", async () => {
    const ownWorkspace = {
      id: "ws-from-account-1",
      name: "mine",
      profileNames: [],
      profileToolsets: {},
      profileProxyIds: {},
      createdAt: 1,
      updatedAt: 1,
    };
    mockDesktop(true, {
      ownerId: "owner-1",
      appData: { "workspaces.json": JSON.stringify([ownWorkspace]) },
    });
    const { useStore } = await import("./store");
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    const syncProjects = vi.fn().mockResolvedValue(undefined);
    useStore.setState({ syncProjects });

    await useStore.getState().bootstrap();

    expect(useStore.getState().workspaces.map((w) => w.id)).toEqual(["ws-from-account-1"]);
    expect(localStorage.getItem("cachedAccountOwnerId")).toBe("owner-1");
  });

  it("stamps the cache on first login instead of treating an empty stamp as foreign", async () => {
    const ownWorkspace = {
      id: "ws-first-login",
      name: "first",
      profileNames: [],
      profileToolsets: {},
      profileProxyIds: {},
      createdAt: 1,
      updatedAt: 1,
    };
    mockDesktop(true, {
      ownerId: "owner-1",
      appData: { "workspaces.json": JSON.stringify([ownWorkspace]) },
    });
    const { useStore } = await import("./store");
    const syncProjects = vi.fn().mockResolvedValue(undefined);
    useStore.setState({ syncProjects });

    await useStore.getState().bootstrap();

    expect(useStore.getState().workspaces.map((w) => w.id)).toEqual(["ws-first-login"]);
    expect(localStorage.getItem("cachedAccountOwnerId")).toBe("owner-1");
  });

  it.each(["guide", "schedule", "old chat", "VPS"])("rejects a late %s prompt after an account switch", async source => {
    const appData: Record<string, string> = {};
    mockDesktop(true, { appData });
    const store = await launchDesktop();
    await store.getState().loadProfiles();
    const old = store.getState().createNamedChat("codex", "original");
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const authorizeAgent = vi.fn(() => pending);
    store.setState({ agentId: "codex", authorizeAgent, scheduledRuns: [{ id: "old", title: "old", agent: "codex",
      hour: 0, minute: 0, weekdays: [], enabled: true, intervalMinutes: 1, createdAt: 1, prompt: "private", conversationId: old }] });
    const producer = source === "VPS" ? store.getState().sendVPSPrompt(`${(await import("./lib/vpsPrompt")).VPS_PROMPT_MARKER}\nprivate`)
      : source === "schedule" ? store.getState().tickScheduledRuns()
      : source === "guide" ? store.getState().tryGuidePrompt("private") : pending.then(() => store.getState().enqueue("private", undefined, old));
    await vi.advanceTimersByTimeAsync(0);
    if (source !== "old chat") expect(authorizeAgent).toHaveBeenCalledOnce();
    store.setState({ authorizeAgent: vi.fn(async () => {}), recheckLogin: vi.fn(() => new Promise<void>(() => {})) });
    mockDesktop(true, { appData, ownerId: "owner-2" });
    if (source === "VPS") await store.getState().logout();
    await store.getState().login("other-key");
    expect(store.getState().accountOwnerId).toBe("owner-2");
    store.setState(s => ({ runtime: { ...s.runtime, codex: { ...s.runtime.codex, ready: true, loggedIn: true } } }));
    release();
    await producer;
    expect(store.getState().runtime.codex.queue).toEqual([]);
    expect(store.getState().conversations).toEqual([]);
    expect(appData["conversations.json"]).toBe("[]");
  });

  it.each([true, false])("ignores a late direct agent result after an account switch (success: %s)", async success => {
    mockDesktop(true);
    const store = await launchDesktop();
    const { setMultiloginSelection } = await import("./lib/multiloginSelection");
    setMultiloginSelection("work", { kind: "mobile", id: "phone", name: "Phone" });
    store.setState(s => ({ agentId: "codex", activeWorkspaceId: "work", recheckLogin: vi.fn(async () => {}),
      runtime: { ...s.runtime, codex: { ...s.runtime.codex, ready: true, loggedIn: true } } }));
    let release!: () => void;
    const normal = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "nextctl_run" && payload.args.includes("mobile")) {
        await new Promise<void>(resolve => { release = resolve; });
        if (!success) throw Error("stopped");
        return jsonResult({ status_name: "starting" });
      }
      return normal(cmd, payload);
    });
    store.getState().enqueue("запусти выбранный профиль мультилогина");
    await vi.waitFor(() => expect(release).toBeDefined());
    mockDesktop(true, { ownerId: "owner-2" });
    const other = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation(async (cmd, payload) => cmd === "agent_terminate" ? null : other(cmd, payload));
    await store.getState().login("other-key");
    expect(store.getState().accountOwnerId).toBe("owner-2");
    store.setState(s => ({ runtime: { ...s.runtime, codex: { ...s.runtime.codex, runningReplyId: "new" } } }));
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().runtime.codex.runningReplyId).toBe("new");
    expect(store.getState().tab).not.toBe("live");
  });

  it.each(["checking", "running"])("releases the old %s consumer on account switch without logout", async phase => {
    const appData: Record<string, string> = {};
    mockDesktop(true, { appData });
    const store = await launchDesktop();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const check = vi.fn(async () => {});
    if (phase === "checking") check.mockReturnValueOnce(pending);
    store.setState(s => ({ agentId: "codex", recheckLogin: check, profileChatOwners: { old: "private" },
      runtime: { ...s.runtime, codex: { ...s.runtime.codex, ready: true, version: "1.2", loggedIn: true } } }));
    mockDesktop(true, { appData, ownerId: "owner-2" });
    const normal = bridge.invoke.getMockImplementation()!;
    const turns: string[] = [];
    bridge.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "agent_terminate") return null;
      if (cmd === "agent_run") {
        turns.push(payload.replyId);
        if (turns.length === 1 && phase === "running") await pending;
        return { code: 0, stdout: "finished", stderr: "" };
      }
      return normal(cmd, payload);
    });
    const old = store.getState().enqueue("private");
    if (phase === "running") await vi.waitFor(() => expect(turns).toEqual([old]));
    store.getState().enqueue("old queue");
    const mixed = vi.fn();
    const unsubscribe = store.subscribe(s => { if (s.authed && s.accountOwnerId === "owner-2" && s.conversations.length) mixed(); });
    await store.getState().login("other-key");
    unsubscribe();
    expect(mixed).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({ authed: true, accountOwnerId: "owner-2", conversations: [], profileChatOwners: {},
      runtime: { codex: { ready: true, loggedIn: true, version: "1.2", isConsuming: false, queue: [] } } });
    expect(store.getState().runtime.codex.runningReplyId).toBeUndefined();
    expect(Object.keys(store.getState().profileChatOwners)).toEqual([]);
    if (phase === "running") expect(bridge.invoke).toHaveBeenCalledWith("agent_terminate", { replyId: old });
    const next = store.getState().enqueue("new account");
    await vi.waitFor(() => expect(store.getState().activeConversation()?.messages[1].status).toBe("done"));
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(turns).toEqual(phase === "running" ? [old, next] : [next]);
    expect(appData["conversations.json"]).not.toContain("private");
  });

  it("drops the previous account's cache on an in-session re-login, not just at boot", async () => {
    // A token can expire mid-session and reopen the sign-in modal without
    // ever going through logout()'s cache wipe. login() with a DIFFERENT
    // account's key must still drop whatever the previous account left in
    // memory/localStorage before treating the session as authed.
    mockDesktop(true, { ownerId: "owner-2" });
    const { useStore } = await import("./store");
    localStorage.setItem("cachedAccountOwnerId", "owner-1");
    useStore.setState({
      workspaces: [{ id: "ws-from-owner-1", name: "stale", profileNames: [], profileToolsets: {}, profileProxyIds: {}, createdAt: 1, updatedAt: 1 }],
    });

    await useStore.getState().login("owner-2-key");

    expect(useStore.getState().authed).toBe(true);
    expect(useStore.getState().workspaces).toEqual([]);
    expect(localStorage.getItem("cachedAccountOwnerId")).toBe("owner-2");
    const workspaceWrite = bridge.invoke.mock.calls.find(
      ([command, payload]) => command === "app_data_write" && (payload as { name?: string })?.name === "workspaces.json",
    );
    expect(workspaceWrite?.[1]).toMatchObject({ content: "[]" });
  });
});

describe("onboarding setup handoff", () => {
  it("returns to the same tutorial step after an external setup flow", async () => {
    const { useStore } = await import("./store");
    useStore.setState({
      showOnboarding: true,
      onboardingStepIndex: 2,
    });

    useStore.getState().suspendOnboardingForSetup();

    expect(useStore.getState()).toMatchObject({
      showOnboarding: false,
      onboardingStepIndex: 2,
      onboardingReturnPending: true,
    });

    useStore.getState().resumeOnboardingAfterSetup();

    expect(useStore.getState()).toMatchObject({
      showOnboarding: true,
      onboardingStepIndex: 2,
      onboardingReturnPending: false,
    });
  });

  it("does not reopen onboarding for setup flows started elsewhere", async () => {
    const { useStore } = await import("./store");
    useStore.setState({
      showOnboarding: false,
      onboardingReturnPending: false,
    });

    useStore.getState().resumeOnboardingAfterSetup();

    expect(useStore.getState().showOnboarding).toBe(false);
  });

  it("comes back with the reason a profile start failed, until the step changes", async () => {
    const { useStore } = await import("./store");
    useStore.setState({ showOnboarding: true, onboardingStepIndex: 4, dashboardKeyPromptOpen: false });

    useStore.getState().suspendOnboardingForSetup();
    useStore.getState().resumeOnboardingAfterSetup("We couldn't start “work”.");

    expect(useStore.getState()).toMatchObject({
      showOnboarding: true,
      onboardingStepIndex: 4,
      onboardingReturnPending: false,
      onboardingSetupError: "We couldn't start “work”.",
    });

    useStore.getState().setOnboardingStepIndex(3);
    expect(useStore.getState().onboardingSetupError).toBeUndefined();
  });

  it("forgets an old start error when the tour steps aside again", async () => {
    const { useStore } = await import("./store");
    useStore.setState({ showOnboarding: true, onboardingSetupError: "We couldn't start “work”.", dashboardKeyPromptOpen: false });

    useStore.getState().suspendOnboardingForSetup();
    expect(useStore.getState().onboardingSetupError).toBeUndefined();

    useStore.getState().resumeOnboardingAfterSetup();
    expect(useStore.getState()).toMatchObject({ showOnboarding: true, onboardingSetupError: undefined });
  });

  it("stays out of the way while a failed start asks the user to sign in", async () => {
    const { useStore } = await import("./store");
    useStore.setState({ showOnboarding: true, onboardingStepIndex: 4, dashboardKeyPromptOpen: false });

    useStore.getState().suspendOnboardingForSetup();
    useStore.setState({ dashboardKeyPromptOpen: true });
    useStore.getState().resumeOnboardingAfterSetup("Sign in to use managed profiles.");

    expect(useStore.getState()).toMatchObject({ showOnboarding: false, onboardingReturnPending: true });

    // Closing the sign-in prompt resumes the tour, as DashboardKeyModal does.
    useStore.getState().setDashboardKeyPromptOpen(false);
    useStore.getState().resumeOnboardingAfterSetup();

    expect(useStore.getState()).toMatchObject({
      showOnboarding: true,
      onboardingStepIndex: 4,
      onboardingReturnPending: false,
      onboardingSetupError: undefined,
    });
  });
});

describe("foreground startup deadline", () => {
  it.each(["app_data_read", "nextctl_resolve", "nextctl_version", "identity"])(
    "stops the main spinner when %s stalls, without declaring credentials invalid",
    async (blockedCommand) => {
      mockDesktop(true);
      const normalInvoke = bridge.invoke.getMockImplementation()!;
      bridge.invoke.mockImplementation((command, payload) => {
        if (command === blockedCommand || (blockedCommand === "identity" && command === "nextctl_run" && payload?.args?.[0] === "identity")) {
          return new Promise(() => {});
        }
        return normalInvoke(command, payload);
      });
      const { useStore } = await import("./store");
      const startup = useStore.getState().bootstrap();
      await vi.advanceTimersByTimeAsync(11_999);
      expect(useStore.getState().checking).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await startup;
      expect(useStore.getState().checking).toBe(false);
      expect(useStore.getState().startupError).toContain("taking longer than expected");
      expect(useStore.getState().startupPhase).toBe(blockedCommand === "app_data_read" ? "local" : "account");
      expect(useStore.getState().accountEmail).toBeUndefined();
      // Only the user sees the splash, so it is reported, naming the stalled
      // phase, the step it waited for and how long.
      expect(reporting.reportUserFacingError).toHaveBeenCalledWith({
        surface: "startup",
        code: blockedCommand === "app_data_read" ? "STARTUP_LOCAL_TIMED_OUT" : "STARTUP_ACCOUNT_TIMED_OUT",
        stage: {
          app_data_read: "local_data",
          nextctl_resolve: "cli_resolve",
          nextctl_version: "cli_version",
          identity: "account_identity",
        }[blockedCommand],
        elapsedMs: 12_000,
      });
    },
  );

  function firstRunInstall(initial: { status: string; stage?: string }) {
    mockDesktop(true);
    const normalInvoke = bridge.invoke.getMockImplementation()!;
    const install: { status: string; stage?: string; installedAt?: number } = { ...initial };
    let release!: (value: string) => void;
    bridge.invoke.mockImplementation((command, payload) => {
      if (command === "nextctl_resolve") return new Promise<string>((resolve) => { release = resolve; });
      if (command === "nextctl_install_status") return Promise.resolve({ ...install });
      return normalInvoke(command, payload);
    });
    return {
      install,
      finish() {
        Object.assign(install, { status: "ready", stage: undefined, installedAt: Date.now() });
        release("/tmp/nextctl");
      },
    };
  }

  it("keeps a first run that is still downloading the CLI on the splash, without an error", async () => {
    const setup = firstRunInstall({ status: "downloading", stage: "download" });
    const { useStore } = await import("./store");
    void useStore.getState().bootstrap();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(useStore.getState()).toMatchObject({ checking: true, startupPhase: "setup", startupError: undefined });
    await vi.advanceTimersByTimeAsync(60_000);
    setup.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(useStore.getState()).toMatchObject({ checking: false, authed: true, startupError: undefined });
    await vi.advanceTimersByTimeAsync(BOOTSTRAP_CLI_SETUP_WAIT_MS);
    expect(useStore.getState().startupError).toBeUndefined();
    expect(reporting.reportUserFacingError).not.toHaveBeenCalled();
  });

  it("waits while a CLI installed during this startup is still being checked", async () => {
    const setup = firstRunInstall({ status: "installing", stage: "verify" });
    const { useStore } = await import("./store");
    void useStore.getState().bootstrap();
    await vi.advanceTimersByTimeAsync(5_000);
    // The install finished, but the version and account checks still run.
    Object.assign(setup.install, { status: "ready", stage: undefined, installedAt: Date.now() });
    await vi.advanceTimersByTimeAsync(7_000);
    expect(useStore.getState()).toMatchObject({ checking: true, startupPhase: "setup", startupError: undefined });
    setup.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(useStore.getState()).toMatchObject({ checking: false, authed: true, startupError: undefined });
    expect(reporting.reportUserFacingError).not.toHaveBeenCalled();
  });

  it("reports a CLI setup that outlasts its wait with the stage and the time spent, then still recovers", async () => {
    const setup = firstRunInstall({ status: "downloading", stage: "download" });
    const { useStore } = await import("./store");
    const startup = useStore.getState().bootstrap();
    await vi.advanceTimersByTimeAsync(BOOTSTRAP_CLI_SETUP_WAIT_MS - 1);
    expect(useStore.getState().startupError).toBeUndefined();
    expect(reporting.reportUserFacingError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await startup;
    expect(useStore.getState().checking).toBe(false);
    expect(useStore.getState().startupError).toContain("Setting up Nextbrowser is taking longer than expected");
    expect(reporting.reportUserFacingError).toHaveBeenCalledOnce();
    expect(reporting.reportUserFacingError).toHaveBeenCalledWith({
      surface: "startup",
      code: "STARTUP_ACCOUNT_TIMED_OUT",
      stage: "cli_download",
      elapsedMs: BOOTSTRAP_CLI_SETUP_WAIT_MS,
    });
    setup.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(useStore.getState()).toMatchObject({ checking: false, authed: true, startupError: undefined });
  });

  it("does not wait longer for a CLI that is already installed", async () => {
    mockDesktop(true);
    const normalInvoke = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation((command, payload) => {
      if (command === "nextctl_version") return new Promise(() => {});
      // Every resolve marks the CLI ready; it was installed by an earlier run.
      if (command === "nextctl_install_status") return Promise.resolve({ status: "ready", installedAt: Date.now() - 60_000 });
      return normalInvoke(command, payload);
    });
    const { useStore } = await import("./store");
    const startup = useStore.getState().bootstrap();
    await vi.advanceTimersByTimeAsync(12_000);
    await startup;
    expect(useStore.getState()).toMatchObject({ checking: false, startupPhase: "account" });
    expect(reporting.reportUserFacingError).toHaveBeenCalledWith(expect.objectContaining({ code: "STARTUP_ACCOUNT_TIMED_OUT", stage: "cli_version" }));
  });

  it("opens the interface while agent setup and workspace sync are still pending", async () => {
    mockDesktop(true);
    const { useStore } = await import("./store");
    const syncProjects = vi.fn(() => new Promise<void>(() => {}));
    const authorizeAgent = vi.fn(() => new Promise<void>(() => {}));
    useStore.setState({ syncProjects, authorizeAgent });
    await useStore.getState().bootstrap();
    expect(syncProjects).toHaveBeenCalledOnce();
    expect(authorizeAgent).toHaveBeenCalledOnce();
    expect(useStore.getState()).toMatchObject({ checking: false, authed: true, startupError: undefined });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(useStore.getState().startupError).toBeUndefined();
    expect(reporting.reportUserFacingError).not.toHaveBeenCalled();
  });

  it("does not wait for an update that continues in the background", async () => {
    mockDesktop(true);
    const { useStore } = await import("./store");
    const tickNextctlDailyUpdate = vi.fn(() => new Promise<void>(() => {}));
    useStore.setState({ syncProjects: vi.fn().mockResolvedValue(undefined), refreshAll: vi.fn().mockResolvedValue(undefined), tickNextctlDailyUpdate });
    await useStore.getState().bootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(tickNextctlDailyUpdate).toHaveBeenCalledOnce();
    expect(useStore.getState().checking).toBe(false);
  });

  it("recovers automatically if the account check succeeds after the deadline", async () => {
    mockDesktop(true);
    const normalInvoke = bridge.invoke.getMockImplementation()!;
    let release!: (value: string) => void;
    bridge.invoke.mockImplementation((command, payload) => command === "nextctl_resolve"
      ? new Promise<string>((resolve) => { release = resolve; })
      : normalInvoke(command, payload));
    const { useStore } = await import("./store");
    const startup = useStore.getState().bootstrap();
    await vi.advanceTimersByTimeAsync(12_000);
    await startup;
    expect(useStore.getState().startupError).toBeDefined();
    release("/tmp/nextctl");
    await vi.advanceTimersByTimeAsync(0);
    expect(useStore.getState()).toMatchObject({ checking: false, authed: true, startupError: undefined });
  });

  it("offers recovery when initialization fails before credential verification", async () => {
    mockDesktop(true);
    bridge.listen.mockRejectedValue(new Error("bridge unavailable"));
    const { useStore } = await import("./store");
    await useStore.getState().bootstrap();
    expect(useStore.getState().checking).toBe(false);
    expect(useStore.getState().startupError).toContain("couldn't finish startup");
    expect(reporting.reportUserFacingError).toHaveBeenCalledWith({
      surface: "startup",
      code: expect.stringMatching(/^STARTUP_(LOCAL|ACCOUNT)_FAILED$/),
      stage: expect.stringMatching(/^[a-z_]+$/),
      elapsedMs: expect.any(Number),
    });
  });
});

it("records verified sign-in before unrelated agent setup finishes, without exposing the key", async () => {
  mockDesktop(true);
  const {useStore}=await import("./store");
  let finishAgent!: () => void;
  const pendingAgent=new Promise<void>(resolve=>{finishAgent=resolve;});
  useStore.setState({loadProxy:vi.fn().mockResolvedValue(undefined),syncProjects:vi.fn().mockResolvedValue(undefined),refreshAll:vi.fn().mockResolvedValue(undefined),startTimers:vi.fn(),authorizeAgent:vi.fn(()=>pendingAgent)});
  const signingIn=useStore.getState().login("qa-key");
  await vi.waitFor(()=>expect(bridge.invoke).toHaveBeenCalledWith("product_journey",{event:"login_succeeded"}));
  expect(useStore.getState().authed).toBe(true);
  finishAgent();await signingIn;
  expect(bridge.invoke.mock.calls.filter(([command])=>command==="product_journey")).toEqual([["product_journey",{event:"login_succeeded"}]]);
});
it("does not record rejected account credentials as a successful sign-in", async () => {
  mockDesktop(false);
  const {useStore}=await import("./store");
  await useStore.getState().login("invalid-qa-key");
  expect(bridge.invoke.mock.calls.filter(([command])=>command==="product_journey")).toEqual([]);
});
