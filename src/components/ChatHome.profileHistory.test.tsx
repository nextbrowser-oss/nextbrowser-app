// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { setMultiloginSelection } from "../lib/multiloginSelection";
import { chatStartProfile, handleStartPageRequest } from "../lib/startPageBridge";
import { TooltipProvider } from "../shared/ui";
import { useStore } from "../store";
import type { Conversation, Workspace } from "../types";
import { ChatHome } from "./ChatHome";
import { ChatView } from "./ChatView";
import { SessionMiniApps } from "./SessionMiniApps";

vi.mock("../electronBridge", async importOriginal => ({
  ...await importOriginal<typeof import("../electronBridge")>(),
  invoke: vi.fn(async (command: string) => {
    if (command === "start_page_pins") return { pins: [], pinsRevision: "initial" };
    if (command === "mini_apps_todo") return { generation: "g", revision: 1, cards: [{ id: "1", title: "Shared task", stage: "To do" }] };
  }),
}));

const initial = useStore.getState();
const workspace: Workspace = {
  id: "work", name: "Work", profileNames: ["research", "other"], profileToolsets: { research: "camoufox" },
  createdAt: 1, updatedAt: 1,
};
beforeEach(() => {
  vi.clearAllMocks();
  useStore.setState({
    authed: true, agentId: "codex", activeWorkspaceId: workspace.id, workspaces: [workspace],
    selectedProfile: "research", profiles: workspace.profileNames.map(name => ({ name })),
    conversations: [], activeConvId: {},
    runtime: { ...initial.runtime, codex: { ...initial.runtime.codex, ready: true, loggedIn: true, queue: [] } },
    startConsumer: vi.fn(), recheckLogin: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  useStore.setState(initial, true);
  vi.unstubAllGlobals();
  localStorage.clear();
});

function renderChatWithKanban() {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useStore.setState({ accountOwnerId: "alice" });
  const app = { id: "kanban", name: "Kanban", apiVersion: 2, version: "2.0.0", permissions: ["storage"], description: "" };
  render(<TooltipProvider><SessionMiniApps.Provider value={{ apps: [app], open: vi.fn() }}>
    <ChatView />
  </SessionMiniApps.Provider></TooltipProvider>);
}

it.each(["Multilogin", "missing inventory"])("keeps tasks and the draft but hides local profile data on switching to %s", async target => {
  const state = useStore.getState();
  state.enqueue("Private local history");
  state.newChat();
  renderChatWithKanban();
  await screen.findByRole("checkbox", { name: "Shared task" });
  expect(screen.getByRole("button", { name: /Private local history/ })).toBeTruthy();
  expect(screen.getByText("Pinned sites")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Add a task" }), { target: { value: "Unfinished task" } });
  act(() => {
    if (target === "Multilogin") setMultiloginSelection(workspace.id, { id: "phone", name: "Phone", kind: "mobile" });
    else useStore.setState({ profiles: [] });
  });
  expect(screen.queryByText("Pinned sites")).toBeNull();
  expect(screen.queryByText("Continue where you left off")).toBeNull();
  expect(screen.queryAllByText("Private local history")).toHaveLength(0);
  expect(screen.queryByDisplayValue("Unfinished task")).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Shared task" })).toBeTruthy();
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "start_page_pins")).toHaveLength(1);

  act(() => {
    useStore.setState({ profiles: state.profiles });
    state.selectProfile("research");
  });
  expect(await screen.findByRole("button", { name: /Private local history/ })).toBeTruthy();
  expect(screen.getByDisplayValue("Unfinished task")).toBeTruthy();
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "mini_apps_todo")).toEqual([
    ["mini_apps_todo", { owner: "account/alice", workspaceId: workspace.id, action: "list" }],
  ]);
});

it("uses the wide split only when both history and Kanban are present", async () => {
  useStore.setState({ profiles: [] });
  renderChatWithKanban();
  const tasks = await screen.findByRole("region", { name: "Tasks" });
  const grid = tasks.parentElement!;
  expect(grid.children).toHaveLength(1);
  // jsdom doesn't evaluate container queries; match the wide layout rule against the real grid.
  const css = readFileSync(`${__dirname}/chatHome.css`, "utf8");
  const split = css.match(/@container chat-home \(min-width:[^)]+\)\s*\{\s*([^{}]+)\{/)![1].trim();
  expect(grid.matches(split)).toBe(false);
  act(() => useStore.getState().selectProfile(undefined));
  expect(grid.matches(split)).toBe(true);
});

it("retries local history without replacing an unreadable file or dropping a new draft", async () => {
  useStore.setState({ authed: false, checking: false, workspaces: [], activeWorkspaceId: undefined,
    accountOwnerId: undefined, selectedProfile: undefined, profiles: [], localSessions: "read-error" });
  let stored = '[{"id":"damaged"}]';
  let writable = false;
  const writes: string[] = [];
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "local_home_pins") return { pins: [], pinsRevision: "initial" };
    if (cmd === "mini_apps_todo") return { generation: "local", revision: 0, cards: [] };
    if (cmd === "local_home_sessions") {
      if (typeof args?.content !== "string") return stored;
      writes.push(args.content);
      if (!writable) throw Error("read only");
      stored = args.content;
    }
  });
  try {
    const id = useStore.getState().newChat();
    await act(async () => { render(<TooltipProvider><ChatHome onOpenBrowser={vi.fn()} /></TooltipProvider>); });
    const retry = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
    expect(screen.getByRole("alert").textContent).toContain("Session storage");
    expect(screen.getByRole("alert").textContent).toContain("Could not load");
    await retry();
    expect(writes).toHaveLength(0);
    expect(useStore.getState().localSessions).toBe("read-error");
    stored = JSON.stringify([{ ...useStore.getState().activeConversation(), id: "repaired", workspaceId: null, messages: [
      { id: "msg", role: "user", text: "Recovered chat", status: "done", createdAt: 1 },
    ] }]);
    await retry();
    expect(screen.getByRole("alert").textContent).toContain("Could not save this change on your device.");
    expect(screen.queryByRole("button", { name: /Recovered chat/ })).toBeTruthy();
    writable = true;
    await retry();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(JSON.parse(stored)).toMatchObject([{ id: "repaired" }, { id }]);
    expect(useStore.getState().activeConversation()?.id).toBe(id);
  } finally { vi.mocked(invoke).mockReset(); }
});

it("offers local pins, recent chats and the bundled board by default without an account or profile", async () => {
  useStore.setState({ authed: false, checking: false, workspaces: [], activeWorkspaceId: undefined,
    accountOwnerId: undefined, selectedProfile: undefined, profiles: [] });
  const state = useStore.getState();
  state.enqueue("Local research");
  const sent = state.activeConversation()!;
  state.newChat();
  const other = { ...sent, id: "other", workspaceId: "private", sessionTitle: "Account research" };
  const remote = { ...sent, id: "remote", executionTarget: "vps" as const, sessionTitle: "Remote research" };
  useStore.setState(s => ({ conversations: [...s.conversations, other, remote] }));
  const openBrowser = vi.fn();
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "local_home_pins") return { pins: [{ id: "doc", name: "Manual", url: "https://example.org/" }], pinsRevision: "initial" };
    if (command === "mini_apps_todo") return { generation: "local", revision: 0, cards: [] };
  });
  try {
    render(<TooltipProvider><ChatHome onOpenBrowser={openBrowser} /></TooltipProvider>);
    expect(screen.getByText("Pinned sites")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Add a task" })).toBeTruthy();
    fireEvent.click(await screen.findByText("Manual"));
    expect(invoke).toHaveBeenCalledWith("open_external", { url: "https://example.org/" });
    expect(openBrowser).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("mini_apps_todo", expect.objectContaining({ owner: "local/home", action: "list" }));
    expect(invoke).not.toHaveBeenCalledWith("start_page_pins", expect.anything());
    expect(screen.queryByText("Account research")).toBeNull();
    expect(screen.queryByText("Remote research")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Local research/ }));
    expect(state.activeConversation()?.id).toBe(sent.id);
    fireEvent.click(screen.getByRole("button", { name: /Open Kanban/ }));
    expect(useStore.getState().selectedMiniApp).toEqual({ owner: "local/home", id: "kanban" });
  } finally { vi.mocked(invoke).mockReset(); }
});

it.each(["signed out", "VPS", "nonempty"])("does not load local home widgets in a %s chat", async guard => {
  const state = useStore.getState();
  state.newChat();
  if (guard === "signed out") useStore.setState({ authed: false });
  if (guard === "VPS") useStore.setState({ conversations: [{ ...state.activeConversation()!, executionTarget: "vps" }] });
  if (guard === "nonempty") state.enqueue("Sent message");
  await act(async () => { renderChatWithKanban(); });
  expect(screen.queryByRole("region", { name: "Tasks" })).toBeNull();
  expect(screen.queryByText("Pinned sites")).toBeNull();
  expect(screen.queryByText("Continue where you left off")).toBeNull();
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "mini_apps_todo" || command === "start_page_pins")).toBe(false);
});

it("does not expose workspace sessions while a remembered profile is unavailable", () => {
  const state = useStore.getState();
  state.selectProfile("other");
  expect(state.enqueue("Private task")).toBeTruthy();
  state.newChat();
  useStore.setState({ selectedProfile: "research", profiles: [] });
  render(<ChatHome onOpenBrowser={vi.fn()} />);
  expect(screen.queryByText("Private task")).toBeNull();
  expect(screen.queryByRole("button", { name: /Open session/ })).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("start_page_pins", expect.anything());

  act(() => state.selectProfile(undefined));
  fireEvent.click(screen.getByRole("button", { name: /Private task/ }));
  expect(useStore.getState().activeConversation()?.messages[0].text).toBe("Private task");
});

it("lists and resumes a normal send in a new chat of the same profile", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  render(<TooltipProvider><ChatView /></TooltipProvider>);
  expect(screen.getByText("Pinned sites")).toBeTruthy();
  expect(screen.getByText("Continue where you left off")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: /Message / }), { target: { value: "Find train times" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message to the selected agent" }));
  expect(screen.queryByText("Pinned sites")).toBeNull();
  expect(screen.queryByText("Continue where you left off")).toBeNull();
  const sent = useStore.getState().activeConversation()!;
  expect(useStore.getState().runtime.codex.queue[0]).toMatchObject({ conversationId: sent.id, selectedProfile: "research" });
  await vi.waitFor(() => {
    const firstSave = vi.mocked(invoke).mock.calls
      .filter(([command, args]) => command === "app_data_write" && args?.name === "conversations.json")
      .flatMap(([, args]) => JSON.parse(String(args?.content)) as Conversation[])
      .find(c => c.id === sent.id && c.messages.length);
    expect(firstSave).toMatchObject({ profileNames: ["research"], profileToolsets: { research: "camoufox" } });
  });
  act(() => { useStore.getState().newChat(); });
  expect(useStore.getState().activeConversation()?.messages).toHaveLength(0);
  fireEvent.click(await screen.findByRole("button", { name: /Find train times/ }));
  expect(useStore.getState().activeConversation()).toMatchObject({
    id: sent.id, messages: sent.messages, profileNames: ["research"], profileToolsets: { research: "camoufox" },
  });
  expect(screen.queryByText("Continue where you left off")).toBeNull();
  expect(useStore.getState().runtime.codex.queue).toHaveLength(1);
});

it.each(["research", undefined])("resumes without editing the saved mode or timestamp (profile: %s)", async profile => {
  const state = useStore.getState();
  state.selectProfile(profile);
  state.enqueue("Review logs");
  state.setTerminalChat(true);
  const saved = useStore.getState().activeConversation()!;
  state.newChat();
  render(<ChatHome onOpenBrowser={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: /Review logs/ }));
  expect(useStore.getState().activeConversation()).toMatchObject({ id: saved.id, chatMode: "terminal", updatedAt: saved.updatedAt });
  expect(useStore.getState().terminalChat).toBe(true);
});

it.each(["other", undefined])("rejects a stale history click after leaving profile %s", async profile => {
  const state = useStore.getState();
  state.selectProfile(profile);
  state.enqueue("Previous scope");
  const blank = state.newChat();
  render(<ChatHome onOpenBrowser={vi.fn()} />);
  const button = await screen.findByRole("button", { name: /Previous scope/ });
  act(() => {
    state.selectProfile("research");
    button.click();
  });
  expect(useStore.getState().selectedProfile).toBe("research");
  expect(useStore.getState().activeConversation()?.id).toBe(blank);
});

it("does not offer or resume an old runtime's session even if the profile still owns it", async () => {
  const state = useStore.getState();
  state.enqueue("Camoufox history");
  const id = useStore.getState().activeConversation()!.id;
  state.setProfileChatOwner("research", id);
  const blank = state.newChat();
  const changed: Workspace = { ...workspace, profileToolsets: { research: "dasbrowser" } };
  useStore.setState({ workspaces: [changed] });
  const local = chatStartProfile(useStore.getState(), changed)!;
  expect(local.data.sessions).toEqual([]);
  await expect(handleStartPageRequest(local.scope, { type: "resume", id })).rejects.toThrow();
  expect(useStore.getState().activeConversation()?.id).toBe(blank);
});

it("never treats Multilogin as a workspace history request or an assigned default browser", () => {
  const state = useStore.getState();
  state.enqueue("Local history");
  state.newChat();
  state.selectProfile(undefined);
  setMultiloginSelection(workspace.id, { id: "mobile", name: "Phone", kind: "mobile" });
  const view = render(<ChatHome onOpenBrowser={vi.fn()} />);
  expect(screen.queryByText("Local history")).toBeNull();
  expect(screen.queryByText("Pinned sites")).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("start_page_pins", expect.anything());
  view.unmount();
  useStore.setState({ workspaces: [{ ...workspace, profileNames: ["__default"] }] });
  expect(state.enqueue("Phone task")).toBeTruthy();
  expect(useStore.getState().activeConversation()?.profileNames).toBeUndefined();
});

it.each(["Multilogin", "missing inventory"])("ignores a stale pin click on switching to %s", async target => {
  const open = vi.fn();
  vi.mocked(invoke).mockResolvedValueOnce({ pins: [{ id: "docs", name: "Docs", url: "https://example.org/" }], pinsRevision: "initial" });
  render(<TooltipProvider><ChatHome onOpenBrowser={open} /></TooltipProvider>);
  const shortcut = await screen.findByText("Docs", { selector: ".start-pin-open strong" });
  act(() => {
    if (target === "Multilogin") setMultiloginSelection(workspace.id, { id: "phone", name: "Phone", kind: "mobile" });
    else useStore.setState({ profiles: [] });
    shortcut.click();
  });
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByText("Docs")).toBeNull();
});

it.each(["research", undefined])("revokes pin access when Multilogin replaces the local target %s", async selectedProfile => {
  const assigned = { ...workspace, profileNames: [...workspace.profileNames, "__default"] };
  useStore.setState({ workspaces: [assigned], selectedProfile });
  const { scope } = chatStartProfile(useStore.getState(), assigned)!;
  const authorize = () => handleStartPageRequest(scope, { type: "authorize-pins" });
  await expect(authorize()).resolves.toEqual({});
  setMultiloginSelection(workspace.id, { id: "phone", name: "Phone", kind: "mobile" });
  await expect(authorize()).rejects.toThrow("The active browser profile changed.");
  await expect(handleStartPageRequest(scope, { type: "authorize" })).resolves.toEqual({});
});

it("rechecks the Desktop target on resume without changing browser start-page routing", async () => {
  const state = useStore.getState();
  state.enqueue("Resume in browser");
  const id = state.activeConversation()!.id;
  const blank = state.newChat();
  const { scope } = chatStartProfile(useStore.getState(), workspace)!;
  setMultiloginSelection(workspace.id, { id: "phone", name: "Phone", kind: "mobile" });
  await expect(handleStartPageRequest(scope, { type: "resume", id }, "desktop")).rejects.toThrow();
  expect(state.activeConversation()?.id).toBe(blank);
  state.selectProfile("other");
  await expect(handleStartPageRequest(scope, { type: "resume", id }, "desktop")).rejects.toThrow();
  await expect(handleStartPageRequest(scope, { type: "resume", id })).resolves.toEqual({ opened: true });
  expect(useStore.getState().selectedProfile).toBe("research");
  expect(state.activeConversation()?.id).toBe(id);
});

it.each([
  ["different workspace", { activeWorkspaceId: "elsewhere" }],
  ["unassigned", { workspaces: [{ ...workspace, profileNames: ["other"] }] }],
  ["missing inventory", { profiles: [] }],
  ["no selection", { selectedProfile: undefined }],
  ["signed out", { authed: false }],
  ["invalid runtime", { workspaces: [{ ...workspace, profileToolsets: JSON.parse('{"research":"multilogin"}') }] }],
] satisfies [string, Partial<typeof initial>][])("does not attach an unavailable profile: %s", (_, changes) => {
  const state = useStore.getState();
  const id = state.newChat();
  useStore.setState(changes);
  expect(state.enqueue("Task", undefined, id)).toBeTruthy();
  const sent = useStore.getState().conversations.find(c => c.id === id)!;
  expect(sent.profileNames).toBeUndefined();
  expect(sent.profileToolsets).toBeUndefined();
});

it("does not attach the Desktop browser to a VPS conversation", () => {
  const state = useStore.getState();
  state.newChat();
  useStore.setState({ conversations: [{ ...state.activeConversation()!, executionTarget: "vps" }] });
  expect(state.enqueue("Remote task")).toBeTruthy();
  expect(state.activeConversation()?.profileNames).toBeUndefined();
  expect(useStore.getState().runtime.codex.queue[0].executionTarget).toBe("vps");
});