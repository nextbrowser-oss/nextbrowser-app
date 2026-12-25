// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../shared/ui";
import { useStore } from "../store";
import { ChatView, type ChatDrafts } from "./ChatView";
import { AGENTS, isBuiltinAgent } from "../agents";
import { BUILTIN_PROVIDERS } from "../lib/builtinAgent";
import { invoke } from "../electronBridge";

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

function mountSearch() {
  const onOpenBrowser = vi.fn(), enqueue = vi.fn();
  useStore.setState({ authed: true, selectedProfile: "work", profiles: [{ name: "work" }], enqueue,
    workspaces: [{ id: "w", name: "Local", profileNames: ["work"], profileToolsets: { work: "camoufox" }, createdAt: 1, updatedAt: 1 }] });
  vi.mocked(invoke).mockResolvedValueOnce({ pins: [], pinsRevision: "empty" });
  render(<TooltipProvider><ChatView onOpenBrowser={onOpenBrowser} /></TooltipProvider>);
  return { onOpenBrowser, enqueue };
}

it("starts in agent chat and keeps web queries separate from messages and attachments", async () => {
  const { onOpenBrowser, enqueue } = mountSearch();
  const mode = screen.getByRole("button", { name: "Agent chat", pressed: true });
  expect(screen.queryByRole("searchbox")).toBeNull();
  fireEvent.change(message(), { target: { value: "Private prompt" } });
  fireEvent.click(screen.getByRole("button", { name: "Attach local files to the next message" }));
  await screen.findByText("brief.md");
  const web = screen.getByRole("button", { name: "Web search" });
  fireEvent.click(web);
  const input = screen.getByRole<HTMLInputElement>("searchbox");
  expect(input.value).toBe("");
  expect(screen.queryByText("brief.md")).toBeNull();
  expect(screen.queryByRole("button", { name: "Send message to the selected agent" })).toBeNull();
  const engines = screen.getByRole("combobox", { name: "Search engine" });
  expect(engines.textContent).toContain("Google");
  fireEvent.click(engines);
  const options = screen.getAllByRole("option");
  expect(options.map(option => option.textContent?.trim())).toEqual(["Google", "Bing", "DuckDuckGo"]);
  for (const option of options) expect(option.querySelector("img")?.getAttribute("src")).toMatch(/^\.\/search-engines\/\w+\.png$/);
  fireEvent.click(screen.getByRole("option", { name: "DuckDuckGo" }));
  fireEvent.change(input, { target: { value: "C++ & tools" } });
  fireEvent.click(mode);
  expect(message().value).toBe("Private prompt");
  expect(screen.getByText("brief.md")).toBeTruthy();
  fireEvent.click(web);
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("C++ & tools");
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  expect(onOpenBrowser).toHaveBeenCalledExactlyOnceWith("clawbrowser:work", { runtime: "camoufox", url: "https://duckduckgo.com/?q=C%2B%2B%20%26%20tools" });
  expect(enqueue).not.toHaveBeenCalled();
  expect(useStore.getState().conversations).toHaveLength(0);
});

it("never submits blank or unsafe searches and never falls back to another profile", async () => {
  const { onOpenBrowser, enqueue } = mountSearch();
  fireEvent.click(screen.getByRole("button", { name: "Web search" }));
  const field = screen.getByRole<HTMLInputElement>("searchbox");
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Search" });
  expect(submit.disabled).toBe(true);
  fireEvent.change(field, { target: { value: "https://a:b@example.org/" } });
  fireEvent.click(submit);
  expect(screen.getByRole("alert").textContent).toContain("without credentials");
  act(() => useStore.setState({ profiles: [] }));
  fireEvent.change(field, { target: { value: "weather in Saigon" } });
  fireEvent.click(submit);
  expect(screen.getByRole("alert").textContent).toContain("Choose a profile");
  expect(onOpenBrowser).not.toHaveBeenCalled();
  expect(enqueue).not.toHaveBeenCalled();
  act(() => useStore.setState({ profiles: [{ name: "work" }] }));
  fireEvent.click(submit);
  expect(onOpenBrowser).toHaveBeenCalledExactlyOnceWith("clawbrowser:work", {
    runtime: "camoufox", url: "https://www.google.com/search?q=weather%20in%20Saigon",
  });
});

it("opens a fresh chat in agent mode after web search and never offers the switch in history", () => {
  mountSearch();
  const version = screen.getByText(__APP_VERSION__);
  expect(version.previousElementSibling?.textContent).toBe("Nextbrowser");
  expect(version.closest(".chat-home-brand")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Web search" }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "first query" } });
  act(() => { useStore.getState().newChat(); });
  expect(screen.getByRole("button", { name: "Agent chat", pressed: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Web search" }));
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("");
  const conversation = useStore.getState().activeConversation()!;
  act(() => useStore.setState({ conversations: [{ ...conversation, messages: [
    { id: "sent", role: "user", text: "Earlier message", createdAt: 1, status: "done" },
  ] }] }));
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByText(__APP_VERSION__)).toBeNull();
  expect(screen.queryByRole("button", { name: "Web search" })).toBeNull();
  expect(message()).toBeTruthy();
});

it("does not silently route a shortcut to an unavailable default Live target", async () => {
  const onOpenBrowser = vi.fn();
  useStore.setState({ authed: true, selectedProfile: undefined, defaultSession: undefined, profiles: [],
    workspaces: [{ id: "w", name: "Local", profileNames: ["__default"], profileToolsets: {}, createdAt: 1, updatedAt: 1 }] });
  vi.mocked(invoke).mockResolvedValueOnce({ pins: [{ id: "docs", name: "Docs", url: "https://example.org/" }], pinsRevision: "initial" });
  render(<TooltipProvider><ChatView onOpenBrowser={onOpenBrowser} /></TooltipProvider>);
  fireEvent.click(await screen.findByText("Docs", { selector: ".start-pin-open strong" }));
  expect(onOpenBrowser).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("Choose a profile in this workspace");
});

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
const providerList = () => screen.getByRole("combobox", { name: "Agent provider" });

it("offers the full agent and provider list in the composer without a welcome card", async () => {
  useStore.getState().newChat();
  const { container } = render(chat(new Map()));
  expect(container.querySelector(".chat-empty-state, .chat-start-heading")).toBeNull();
  expect(screen.queryByText("Where do we go next?")).toBeNull();
  expect(screen.getAllByRole("textbox", { name: /Message / })).toHaveLength(1);
  openPicker();
  expect(await screen.findByText("Agent connected")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Choose agent provider and model" }).hasAttribute("data-tooltip-id")).toBe(false);
  expect(screen.queryByText("Agent for this project")).toBeNull();
  expect(screen.getAllByRole("combobox")).toEqual([providerList()]);
  expect(providerList().textContent).toBe("Codex");
  fireEvent.click(providerList());
  const options = () => screen.getAllByRole("option").map(item => item.textContent?.trim());
  expect(options()).toEqual([...BUILTIN_PROVIDERS.map(p => p.name), ...AGENTS.filter(a => !isBuiltinAgent(a)).map(a => a.name)]);
  const search = screen.getByRole("combobox", { name: "Search providers" });
  expect(search.parentElement?.firstElementChild).toBe(search);
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: "herm" } });
  expect(options()).toEqual(["Hermes Agent"]);
  fireEvent.change(search, { target: { value: "OPENROUTER" } });
  expect(options()).toEqual(["OpenRouter"]);
  fireEvent.keyDown(search, { key: "Escape" });
  expect(providerList().textContent).toBe("Codex");
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("selects pi on Enter ahead of partial provider names and ignores the api: prefix", () => {
  useStore.getState().newChat();
  render(chat(new Map()));
  openPicker();
  fireEvent.click(providerList());
  const search = screen.getByRole("combobox", { name: "Search providers" });
  fireEvent.change(search, { target: { value: "pi" } });
  const matches = screen.getAllByRole("option").map(item => item.textContent?.trim());
  fireEvent.keyDown(search, { key: "Enter" });
  expect(providerList().textContent).toBe("pi");
  expect(useStore.getState().activeConversation()?.agent).toBe("pi");
  expect(matches).toContain("Anthropic");
  expect(matches).not.toContain("OpenRouter");
});

it("distinguishes the Gemini API from Gemini CLI and does not switch chats on API preview", async () => {
  const id = useStore.getState().newChat();
  render(chat(new Map()));
  openPicker();
  fireEvent.click(providerList());
  const search = screen.getByRole("combobox", { name: "Search providers" });
  fireEvent.change(search, { target: { value: "Gemini" } });
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.keyDown(search, { key: "Enter" });
  expect(await screen.findByText("Add your Google Gemini API key to choose a model.")).toBeTruthy();
  expect(providerList().textContent).toBe("Google Gemini");
  expect(useStore.getState().activeConversation()).toMatchObject({ id, agent: "codex" });
  expect(screen.queryByText("Agent connected")).toBeNull();
  fireEvent.click(providerList());
  fireEvent.click(screen.getByRole("option", { name: "Gemini CLI" }));
  expect(screen.queryByRole("button", { name: "Provider settings" })).toBeNull();
  expect(screen.getByRole("button", { name: "Connect Gemini CLI" })).toBeTruthy();
  expect(useStore.getState().activeConversation()).toMatchObject({ id, agent: "gemini" });
});

const choose = (name: string) => {
  fireEvent.click(providerList());
  fireEvent.click(screen.getByRole("option", { name }));
};
const settings = () => screen.getByRole<HTMLButtonElement>("button", { name: "Provider settings" });
const statusCalls = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "builtin_agent_status");

it("keeps an explicit OpenRouter choice when saved NVIDIA settings arrive late", async () => {
  useStore.setState({ agentId: "nextbrowser" });
  render(chat(new Map()));
  let resolveStatus!: (value: unknown) => void;
  vi.mocked(invoke).mockClear().mockReturnValueOnce(new Promise(resolve => { resolveStatus = resolve; }));
  openPicker();
  expect(providerList().textContent).toBe("OpenRouter");
  expect(settings().disabled).toBe(true);
  choose("OpenRouter");

  resolveStatus({ settings: { provider: "nvidia" }, keys: {} });
  await waitFor(() => expect(settings().disabled).toBe(false));
  expect(providerList().textContent).toBe("OpenRouter");
  expect(statusCalls()).toHaveLength(1);
});

it("retries failed built-in settings when OpenRouter is selected again", async () => {
  useStore.setState({ agentId: "nextbrowser" });
  render(chat(new Map()));
  vi.mocked(invoke).mockClear().mockRejectedValueOnce(new Error("Settings unavailable"));
  openPicker();
  expect((await screen.findByRole("alert")).textContent).toBe("Settings unavailable");
  expect(providerList().textContent).toBe("OpenRouter");
  expect(settings().disabled).toBe(true);
  expect(statusCalls()).toHaveLength(1);

  choose("OpenRouter");
  expect(statusCalls()).toHaveLength(2);
  await waitFor(() => expect(settings().disabled).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(providerList().textContent).toBe("OpenRouter");
});

it("retries failed settings on API change, keeps the chosen provider and reuses loaded settings", async () => {
  render(chat(new Map()));
  openPicker();
  vi.mocked(invoke).mockClear().mockRejectedValueOnce(new Error("Settings unavailable"));
  choose("NVIDIA");
  expect((await screen.findByRole("alert")).textContent).toBe("Settings unavailable");
  expect(settings().disabled).toBe(true);
  expect(statusCalls()).toHaveLength(1);

  choose("Anthropic");
  expect(statusCalls()).toHaveLength(2);
  expect(await screen.findByText("Add your Anthropic API key to choose a model.")).toBeTruthy();
  expect(providerList().textContent).toBe("Anthropic");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(settings().disabled).toBe(false);

  choose("Google Gemini");
  expect(screen.getByText("Add your Google Gemini API key to choose a model.")).toBeTruthy();
  expect(statusCalls()).toHaveLength(2);
});

const pickHermes = () => {
  fireEvent.click(providerList());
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
  expect(providerList().hasAttribute("disabled")).toBe(false);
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
  expect(await screen.findByText("OpenRouter")).toBeTruthy();
  expect(providerList().hasAttribute("disabled")).toBe(false);
  fireEvent.click(providerList());
  expect(screen.queryByRole("option", { name: "NVIDIA" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Search providers" }), { key: "Escape" });
  expect(screen.getByRole("button", { name: "Provider settings" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "Use model" }).hasAttribute("disabled")).toBe(true);
  if (!ready) expect(screen.getByRole("button", { name: "Set up Nextbrowser agent" }).hasAttribute("disabled")).toBe(true);
  pickHermes();
  expect(useStore.getState().activeConversation()).toMatchObject({ id, agent: "hermes", messages: [] });
  expect(useStore.getState().conversations[0]).toEqual(original);
  expect(useStore.getState().runtime.nextbrowser.runningReplyId).toBe("other");
  fireEvent.click(providerList());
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
  expect(providerList().hasAttribute("disabled")).toBe(false);
  expect(screen.queryByRole("button", { name: "Provider settings" })).toBeNull();
  fireEvent.click(providerList());
  expect(screen.queryByRole("option", { name: "OpenRouter" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Search providers" }), { key: "Escape" });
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
  expect(providerList().hasAttribute("disabled")).toBe(true);
  expect(providerList().textContent).toBe("Codex");
  expect(screen.queryByText("Agent for this project")).toBeNull();
  expect(screen.queryByRole("button", { name: "Provider settings" })).toBeNull();
  fireEvent.click(connect);
  expect(useStore.getState().authorizeAgent).toHaveBeenCalledWith({ agentId: "codex" });
});
