// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../shared/ui";
import { useStore } from "../store";
import { ChatView, type ChatDrafts } from "./ChatView";
import { AGENTS } from "../agents";
import { BUILTIN_PROVIDERS } from "../lib/builtinAgent";

vi.mock("../electronBridge", async importOriginal => ({
  ...await importOriginal<typeof import("../electronBridge")>(),
  invoke: vi.fn(async (command: string) => {
    if (command === "select_chat_files") return [{ name: "brief.md", path: "/fixture/brief.md", size: 42 }];
    if (command === "builtin_agent_status") return { settings: { provider: "openrouter" }, keys: {} };
    if (command === "builtin_agent_models") return { models: [] };
  }),
}));
const initial = useStore.getState();
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  if (!HTMLElement.prototype.showPopover) Object.defineProperty(HTMLElement.prototype, "showPopover", { configurable: true, value: vi.fn() });
  useStore.setState({ agentId: "codex", activeWorkspaceId: "w", conversations: [], activeConvId: {},
    runtime: { codex: { ready: true, loggedIn: true, version: "1", authorizing: false, queue: [], isConsuming: false, pendingStop: false } },
    recheckLogin: vi.fn(), startConsumer: vi.fn(), authorizeAgent: vi.fn(async () => {}), loginAgent: vi.fn(async () => {}) });
});
afterEach(() => { cleanup(); useStore.setState(initial, true); vi.unstubAllGlobals(); });
const chat = (drafts: ChatDrafts) => <TooltipProvider><ChatView drafts={drafts} /></TooltipProvider>;
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: /Message / });

it("retains first-message text and attachments across an Automation unmount before a conversation exists", async () => {
  const drafts: ChatDrafts = new Map();
  const view = render(chat(drafts));
  fireEvent.change(message(), { target: { value: "Keep me" } });
  fireEvent.click(screen.getByRole("button", { name: "Attach local files to the next message" }));
  await screen.findByText("brief.md");
  view.unmount();
  render(chat(drafts));
  expect(message().value).toBe("Keep me");
  expect(screen.getByText("brief.md")).toBeTruthy();
  expect(useStore.getState().conversations).toHaveLength(0);
});

it("does not restore a sent first message when enqueue mounts a new tab", async () => {
  const drafts: ChatDrafts = new Map();
  const Composer = () => {
    const id = useStore(s => s.activeConversation()?.id);
    return <TooltipProvider><ChatView key={id ?? "new"} conversationId={id} drafts={drafts} /></TooltipProvider>;
  };
  const enqueue = vi.fn(() => useStore.getState().newChat());
  useStore.setState({ enqueue });
  const view = render(<Composer />);
  fireEvent.change(message(), { target: { value: "Send only once" } });
  fireEvent.click(screen.getByRole("button", { name: "Attach local files to the next message" }));
  await screen.findByText("brief.md");
  fireEvent.click(screen.getByRole("button", { name: "Send message to the selected agent" }));
  expect(enqueue).toHaveBeenCalledOnce();
  expect(enqueue).toHaveBeenCalledWith("Send only once", undefined, undefined,
    [{ name: "brief.md", path: "/fixture/brief.md", size: 42 }], undefined);
  expect(useStore.getState().activeConversation()).toBeDefined();
  view.unmount();
  useStore.setState({ conversations: [], activeConvId: {} });
  render(chat(drafts));
  expect(message().value).toBe("");
  expect(screen.queryByText("brief.md")).toBeNull();
});

const openPicker = () => fireEvent.click(screen.getByRole("button", { name: "Choose agent provider and model" }));
const agentList = () => screen.getByRole("combobox", { name: "Agent for this project" });

it("offers the full agent list and API providers in the composer, not in the welcome card", async () => {
  useStore.getState().newChat();
  const { container } = render(chat(new Map()));
  expect(container.querySelector(".chat-empty-state")).toBeTruthy();
  expect(container.querySelector(".chat-start-agent, .chat-start-connected, .chat-empty-state select")).toBeNull();
  openPicker();
  expect(await screen.findByText("Agent connected")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Choose agent provider and model" }).hasAttribute("data-tooltip-id")).toBe(false);
  fireEvent.click(agentList());
  expect(screen.getAllByRole("option").map(item => item.textContent?.trim())).toEqual(AGENTS.map(a => a.name));
  const search = screen.getByRole("combobox", { name: "Search agents" });
  fireEvent.change(search, { target: { value: "herm" } });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(search, { key: "Escape" });
  fireEvent.click(screen.getByRole("combobox", { name: "Agent provider" }));
  expect(screen.getAllByRole("option").map(item => item.textContent?.trim())).toEqual(BUILTIN_PROVIDERS.map(p => p.name));
});

const pickHermes = () => {
  fireEvent.click(agentList());
  fireEvent.click(screen.getByRole("option", { name: "Hermes Agent" }));
};

it("switches agents in an empty project without dropping text or files and offers Connect immediately", async () => {
  const id = useStore.getState().newChat();
  render(chat(new Map()));
  fireEvent.change(message(), { target: { value: "Keep the draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Attach local files to the next message" }));
  await screen.findByText("brief.md");
  openPicker();
  pickHermes();
  expect(useStore.getState().activeConversation()).toMatchObject({ id, agent: "hermes" });
  expect(message().value).toBe("Keep the draft");
  expect(screen.getByText("brief.md")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Connect Hermes Agent" }));
  expect(useStore.getState().authorizeAgent).toHaveBeenCalledWith({ agentId: "hermes" });
});

it("can select an agent before the first project without creating an empty chat", async () => {
  render(chat(new Map()));
  fireEvent.change(message(), { target: { value: "First draft" } });
  openPicker();
  expect(agentList().hasAttribute("disabled")).toBe(false);
  pickHermes();
  expect(useStore.getState().agentId).toBe("hermes");
  expect(useStore.getState().conversations).toHaveLength(0);
  expect(message().value).toBe("First draft");
  expect(await screen.findByRole("button", { name: "Connect Hermes Agent" })).toBeTruthy();
});

it("opens a sibling for a different agent instead of reassigning a chat with history", async () => {
  const id = useStore.getState().newChat();
  const original = { ...useStore.getState().activeConversation()!, messages: [
    { id: "m", text: "sent", role: "user" as const, status: "done" as const, createdAt: 1 },
  ] };
  useStore.setState({ conversations: [original] });
  render(chat(new Map()));
  fireEvent.change(message(), { target: { value: "Next question" } });
  openPicker();
  expect(screen.getByText("Switching agent creates a new chat.")).toBeTruthy();
  pickHermes();
  expect(useStore.getState().activeConversation()).toMatchObject({ projectId: id, agent: "hermes", messages: [] });
  expect(useStore.getState().conversations[0]).toEqual(original);
  expect(message().value).toBe("Next question");
});

it("keeps the transferred draft after leaving and re-opening the new agent's chat", async () => {
  const drafts: ChatDrafts = new Map();
  useStore.getState().newChat();
  const first = render(chat(drafts));
  fireEvent.change(message(), { target: { value: "Keep across a second mount" } });
  openPicker();
  pickHermes();
  expect(message().value).toBe("Keep across a second mount");
  first.unmount();
  render(chat(drafts));
  expect(message().value).toBe("Keep across a second mount");
});

it.each([true, false])("lets an empty chat leave the built-in agent while it replies elsewhere (ready=%s)", async ready => {
  const { codex } = useStore.getState().runtime;
  useStore.setState({ agentId: "nextbrowser", runtime: { codex, nextbrowser: { ...codex, ready, runningReplyId: "other" } } });
  useStore.getState().newChat();
  const original = { ...useStore.getState().activeConversation()!, messages: [
    { id: "other", text: "Working", role: "assistant" as const, status: "streaming" as const, createdAt: 1 },
  ] };
  useStore.setState({ conversations: [original] });
  const id = useStore.getState().newChat();
  render(chat(new Map()));
  expect(screen.getByRole("button", { name: "Choose agent provider and model" }).hasAttribute("disabled")).toBe(false);
  openPicker();
  expect(agentList().textContent).toBe("Nextbrowser agent");
  expect((await screen.findByRole("combobox", { name: "Agent provider" })).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "Provider settings" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "Use model" }).hasAttribute("disabled")).toBe(true);
  if (!ready) expect(screen.getByRole("button", { name: "Set up Nextbrowser agent" }).hasAttribute("disabled")).toBe(true);
  pickHermes();
  expect(useStore.getState().activeConversation()).toMatchObject({ id, agent: "hermes", messages: [] });
  expect(useStore.getState().conversations[0]).toEqual(original);
  expect(useStore.getState().runtime.nextbrowser.runningReplyId).toBe("other");
  fireEvent.click(agentList());
  expect(screen.queryByRole("option", { name: "Nextbrowser agent" })).toBeNull();
});

it.each(["current reply", "authorization"])("keeps the busy built-in picker locked during %s", reason => {
  const { codex } = useStore.getState().runtime;
  useStore.setState({ agentId: "nextbrowser", runtime: {
    nextbrowser: { ...codex, runningReplyId: "reply", authorizing: reason === "authorization" },
  } });
  useStore.getState().newChat();
  if (reason === "current reply") useStore.setState({ conversations: [{ ...useStore.getState().activeConversation()!, messages: [
    { id: "reply", text: "Working", role: "assistant", status: "streaming", createdAt: 1 },
  ] }] });
  render(chat(new Map()));
  expect(screen.getByRole("button", { name: "Choose agent provider and model" }).hasAttribute("disabled")).toBe(true);
});

it("keeps local connection available when the API agent is working in a separate chat", async () => {
  const { codex } = useStore.getState().runtime;
  useStore.setState({ runtime: { codex: { ...codex, loggedIn: false }, nextbrowser: { ...codex, runningReplyId: "other" } } });
  render(chat(new Map()));
  openPicker();
  const login = await screen.findByRole("button", { name: "Sign in to Codex" });
  expect(screen.getByRole("combobox", { name: "Agent provider" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(login);
  expect(useStore.getState().loginAgent).toHaveBeenCalledOnce();
  expect(useStore.getState().authorizeAgent).not.toHaveBeenCalled();
});

it("moves the draft exactly once if the source pane stays mounted when switching agents", () => {
  const drafts: ChatDrafts = new Map();
  const id = useStore.getState().newChat();
  const original = { ...useStore.getState().activeConversation()!, messages: [
    { id: "sent", text: "Previous", role: "user" as const, status: "done" as const, createdAt: 1 },
  ] };
  useStore.setState({ conversations: [original] });
  const source = render(<TooltipProvider><ChatView conversationId={id} drafts={drafts} /></TooltipProvider>);
  fireEvent.change(message(), { target: { value: "Move once" } });
  openPicker();
  pickHermes();
  expect(message().value).toBe("");
  expect(screen.queryByRole("dialog", { name: "Agent provider and model" })).toBeNull();
  source.unmount();
  render(chat(drafts));
  expect(message().value).toBe("Move once");
});

it("lets a disconnected VPS chat connect its assigned CLI without offering local providers", async () => {
  useStore.getState().newChat();
  const { codex } = useStore.getState().runtime;
  useStore.setState({ conversations: [{ ...useStore.getState().activeConversation()!, executionTarget: "vps" }],
    runtime: { codex: { ...codex, ready: false, version: undefined } } });
  render(chat(new Map()));
  openPicker();
  const connect = await screen.findByRole("button", { name: "Connect Codex" });
  expect(agentList().hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("combobox", { name: "Agent provider" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Provider settings" })).toBeNull();
  fireEvent.click(connect);
  expect(useStore.getState().authorizeAgent).toHaveBeenCalledWith({ agentId: "codex" });
});
