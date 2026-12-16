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
