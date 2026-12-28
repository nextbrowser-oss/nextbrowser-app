// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopShell, TitlebarActions } from "./DesktopShell";
import { ChatLiveWorkspace } from "./ChatLiveWorkspace";
import { useSessionDock } from "../lib/sessionDock";
import { Sidebar } from "./Sidebar";
import { useStore } from "../store";
import { TooltipProvider } from "../shared/ui";
import { SidebarNavigation, SidebarSettingsButton } from "./SidebarNavigation";

const initial = useStore.getState();
afterEach(() => { cleanup(); useStore.setState(initial, true); vi.unstubAllGlobals(); delete window.nextbrowser; });

it("opens the landing page from above the avatar without switching views", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const setTab = vi.fn();
  const invoke = vi.fn(async () => null);
  window.nextbrowser = { platform: "win32", invoke: invoke as never, on: vi.fn() };
  useStore.setState({ checking: false, authed: false, showOnboarding: false, tab: "account", setTab });
  render(<TooltipProvider><Sidebar projectsDock={null} liveDestination={null} onOpenSettings={vi.fn()} onOpenFaq={vi.fn()} /></TooltipProvider>);
  const profile = screen.getByRole("button", { name: "Open Profile" });
  const home = screen.getByRole("button", { name: "Open nextbrowser.com" });
  expect(home).toBe(profile.previousElementSibling);
  expect(home.parentElement?.firstElementChild).toBe(home);
  expect(home.dataset.learn).not.toBe("nav-home");
  expect(home.querySelector("img")?.getAttribute("src")).toBe("./nextbrowser-logo.svg");
  fireEvent.click(home);
  expect(invoke).toHaveBeenCalledWith("open_external", { url: "https://nextbrowser.com/" });
  expect(setTab).not.toHaveBeenCalled();
});

function sessionTabFrom(tab: "account" | "guide") {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const conversations = [{ id: "only", title: "Only", agent: initial.agentId, messages: [], createdAt: 0, updatedAt: 0 }];
  useStore.setState({ tab, conversations, activeConvId: { [initial.agentId]: "only" } });
  function Workspace() {
    const page = useStore(s => s.tab);
    const live = useStore(s => s.tab === "live" && !!s.liveSession);
    const dock = useSessionDock(undefined, undefined, "only", conversations);
    return <ChatLiveWorkspace visible={page === "chat" || live} live={live} browserOpen={live} automation={false}
      dock={dock} apps={[]} projectsRef={() => {}} chat={() => "Chat"} onToggle={() => {}}
      liveSessions={[]} onOpenBrowser={() => {}}>Browser</ChatLiveWorkspace>;
  }
  render(<TooltipProvider><DesktopShell><Workspace /></DesktopShell></TooltipProvider>);
  return screen.getByRole("tab");
}

it.each(["account", "guide"] as const)("keeps the Live split when placing the only session from %s", page => {
  const tab = sessionTabFrom(page);
  if (page === "account") {
    fireEvent.contextMenu(tab);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open as" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Left" }));
  } else {
    fireEvent.keyDown(tab, { key: "ArrowLeft", altKey: true, shiftKey: true });
  }
  expect(useStore.getState().tab).toBe("live");
  expect(screen.getAllByRole("tab", { selected: true }).map(t => t.id)).toEqual(["live-tab-chat", "live-tab-live"]);
  expect(screen.getByRole("separator").getAttribute("aria-orientation")).toBe("vertical");
  expect(screen.getByRole("region", { name: "Live browser" }).textContent).toBe("Browser");
});

it("returns to chat without opening Live on a regular session click from Profile", () => {
  fireEvent.click(sessionTabFrom("account"));
  expect(useStore.getState().tab).toBe("chat");
  expect(screen.getByRole("tabpanel").textContent).toBe("Chat");
  expect(screen.queryByRole("region", { name: "Live browser" })).toBeNull();
});

it("reserves the titlebar for page actions and window controls", () => {
  render(<DesktopShell><aside id="app-sidebar">Navigation</aside></DesktopShell>);
  const bar = screen.getByRole("banner", { name: "Application toolbar" });
  expect(bar.querySelector("img, button")).toBeNull();
  expect(bar.textContent).toBe("");
});
it("keeps page-owned actions in the global titlebar with working event handlers", () => {
  const click = vi.fn();
  render(<DesktopShell>
    <TitlebarActions placement="workspace"><button>Feedback</button></TitlebarActions>
    <TitlebarActions><button onClick={click}>Community action</button></TitlebarActions>
    <main>Page</main>
  </DesktopShell>);
  expect(screen.getByRole("button", { name: "Feedback" }).closest('[role="banner"]')).toBe(screen.getByRole("banner"));
  const action = screen.getByRole("button", { name: "Community action" });
  expect(action.closest('[role="banner"]')?.getAttribute("aria-label")).toBe("Application toolbar");
  expect(action.closest("main")).toBeNull();
  fireEvent.click(action);
  expect(click).toHaveBeenCalledOnce();
});

it("dispatches caption actions and follows OS maximize/fullscreen events", async () => {
  let publish: ((value: unknown) => void) | undefined;
  const unlisten = vi.fn();
  const invoke = vi.fn(async () => ({ maximized: false, fullscreen: false }));
  window.nextbrowser = { platform: "win32", customWindowControls: true, invoke: invoke as never, on: (_channel, callback) => { publish = callback; return unlisten; } };
  const view = render(<DesktopShell>Chat</DesktopShell>);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Minimize window" }));
  expect(invoke).toHaveBeenCalledWith("app_window_control", { action: "minimize" });
  fireEvent.click(screen.getByRole("button", { name: "Maximize window" }));
  expect(invoke).toHaveBeenCalledWith("app_window_control", { action: "toggle-maximize" });
  act(() => publish?.({ maximized: true, fullscreen: false }));
  expect(screen.getByRole("button", { name: "Restore window" })).not.toBeNull();
  act(() => publish?.({ maximized: false, fullscreen: true }));
  expect(screen.getByRole("button", { name: "Restore window" })).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close window" }));
  expect(invoke).toHaveBeenCalledWith("app_window_control", { action: "close" });
  view.unmount();
  expect(unlisten).toHaveBeenCalledOnce();
});
it("keeps native macOS controls and avoids duplicate captions in an older main process", () => {
  window.nextbrowser = { platform: "darwin", customWindowControls: true, invoke: vi.fn(), on: vi.fn() };
  const view = render(<DesktopShell>Chat</DesktopShell>);
  expect(screen.queryByRole("group", { name: "Window controls" })).toBeNull();
  view.unmount();
  window.nextbrowser = { ...window.nextbrowser, platform: "win32", customWindowControls: false };
  render(<DesktopShell>Chat</DesktopShell>);
  expect(screen.queryByRole("group", { name: "Window controls" })).toBeNull();
});
it("groups extensions while keeping the remaining destinations and a single active page", () => {
  const select = vi.fn();
  render(<SidebarNavigation collapsed tab="live" badgeFor={() => undefined} onSelect={select} />);
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(4);
  expect(screen.queryByRole("button", { name: "Open Skills" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open Mini Apps" })).toBeNull();
  for (const button of buttons) expect(button.querySelector("svg")?.style.strokeWidth).toBe("1.5");
  const live = screen.getByRole("button", { name: "Open Processes" });
  expect(live.getAttribute("aria-current")).toBe("page");
  fireEvent.click(live);
  expect(select).toHaveBeenCalledWith("live");
  fireEvent.click(screen.getByRole("button", { name: "Open Extensions" }));
  expect(screen.getByRole("dialog", { name: "Extensions" })).not.toBeNull();
  expect(screen.getByRole("button", { name: "Open Skills" })).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open Mini Apps" }));
  expect(select).toHaveBeenLastCalledWith("mini-apps");
  fireEvent.click(screen.getByRole("button", { name: "Open Extensions" }));
  expect(screen.getByRole("button", { name: "Open Connectors" })).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open MCP" }));
  expect(select).toHaveBeenLastCalledWith("mcp");
  expect(screen.queryByRole("dialog", { name: "Extensions" })).toBeNull();
});
it("opens full Settings from the replacement footer and exposes update attention", () => {
  const open = vi.fn();
  render(<SidebarSettingsButton collapsed attention onClick={open} />);
  fireEvent.click(screen.getByRole("button", { name: "Settings, update available" }));
  expect(open).toHaveBeenCalledOnce();
  expect(screen.queryByText("Agent")).toBeNull();
});
