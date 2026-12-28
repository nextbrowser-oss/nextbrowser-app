// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dockPanel } from "../lib/liveDock";
import type { LiveSessionOption } from "../lib/liveSessions";
import { useSessionDock } from "../lib/sessionDock";
import { TooltipProvider } from "../shared/ui";
import type { Conversation } from "../types";
import { ChatLiveWorkspace } from "./ChatLiveWorkspace";

const conversations: Conversation[] = ["A", "B"].map(id => ({
  id, title: id, sessionTitle: id, projectId: id === "B" ? "A" : undefined, workspaceId: "w",
  profileNames: [id], agent: "codex", messages: [], createdAt: 0, updatedAt: 0,
}));
const options: LiveSessionOption[] = ["B", "A"].map(profile => ({
  key: `clawbrowser:${profile}`, label: profile, running: profile === "B", target: { runtime: "clawbrowser", profile },
}));
const remember = vi.fn();
const open = vi.fn();
vi.mock("../store", () => ({ useStore: { getState: () => ({
  activeConversation: () => conversations[1], conversations, selectedProfile: "B",
  profileChatOwners: { B: "B" }, rememberConversationProfile: remember,
}) } }));
vi.mock("./LiveSessions", () => ({ CREATE_LIVE_PROFILE_EVENT: "create-profile" }));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

function Split({ live, sessions }: { live: boolean; sessions: LiveSessionOption[] }) {
  const dock = useSessionDock("owner", "w", "B", conversations);
  const layout = dockPanel(dock.layout, dock.active, "chat", "right");
  return <TooltipProvider><ChatLiveWorkspace visible live={live} browserOpen={false} automation={false}
    dock={{ ...dock, layout }} apps={[]} projectsRef={() => {}} chat={() => null} onToggle={() => {}}
    liveSessions={sessions} onOpenBrowser={open}>{null}</ChatLiveWorkspace></TooltipProvider>;
}

function openFromA() {
  const toolbar = screen.getByRole("tab", { name: "A" }).closest("header")!;
  fireEvent.click(within(toolbar).getByRole("button", { name: "New tab" }));
  fireEvent.click(screen.getByRole("button", { name: "Processes" }));
}

it.each([false, true])("opens A's profile from A while B is active (hidden live pane: %s)", live => {
  render(<Split live={live} sessions={options} />);
  openFromA();
  expect(open).toHaveBeenCalledWith("clawbrowser:A");
  expect(remember.mock.calls).toEqual([["A", "A", "clawbrowser"]]);
});

it("does not assign B's browser to A when A's profile is missing", () => {
  render(<Split live sessions={[options[0]]} />);
  openFromA();
  expect(open).toHaveBeenCalledWith(undefined);
  expect(remember).not.toHaveBeenCalled();
});
