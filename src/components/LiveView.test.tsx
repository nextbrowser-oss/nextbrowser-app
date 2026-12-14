// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { showLiveStartPage } from "../lib/liveStartPage";
import { TooltipProvider } from "../shared/ui";
import { LiveView } from "./LiveView";
import { clawbrowserTargetKey } from "../lib/liveProfileSwitch";

const state = vi.hoisted(() => ({
  activeWorkspaceId: "work",
  workspaces: [{ id: "work", profileNames: ["local"], profileToolsets: { local: "clawbrowser" } }],
  profiles: [{ name: "local" }],
  statuses: { local: "running" },
  selectedProfile: "local",
  tab: "live",
  startProfile: vi.fn(),
  startRemoteStream: vi.fn(),
}));

vi.mock("../store", () => ({ useStore: Object.assign(() => state, { getState: () => state }) }));
vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));
vi.mock("../lib/liveStartPage", () => ({ showLiveStartPage: vi.fn(async () => {}) }));

const session = { id: "native-session", attached: true };
const onControlsClose = () => {};
const localKey = clawbrowserTargetKey("local");
const mount = () => render(<TooltipProvider><LiveView active controlsAnchor={document.body} requestedKey={localKey}
  profileOptions={[{ key: localKey, label: "Local", running: true, target: { runtime: "clawbrowser", profile: "local" } }]}
  onControlsClose={onControlsClose} onOverview={() => {}} /></TooltipProvider>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("nextbrowser", { platform: "win32" });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("opens an already running profile inside Live after Windows attaches its window", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "live_window_available") return true;
    if (command === "live_window" && args?.operation === "release") return null;
    if (command === "live_window") return session;
    throw new Error(`Unexpected command: ${command}`);
  });
  mount();
  await screen.findByRole("button", { name: "Open in separate window" });
  expect(screen.queryByRole("tablist", { name: "Main views" })).toBeNull();
  expect(invoke).toHaveBeenCalledWith("live_window", expect.objectContaining({
    operation: "start", profile: "local", runtime: "clawbrowser",
  }));
  expect(showLiveStartPage).toHaveBeenCalledOnce();
  expect(state.startProfile).not.toHaveBeenCalled();
  expect(state.startRemoteStream).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Restart in Processes" })).toBeNull();
});

it("offers a restart when the running profile has no window to attach", async () => {
  vi.mocked(invoke).mockImplementation(async command => command === "live_window_available" ? true : null);
  mount();
  await screen.findByRole("button", { name: "Restart in Processes" });
  expect(showLiveStartPage).not.toHaveBeenCalled();
  expect(state.startRemoteStream).not.toHaveBeenCalled();
});

it("offers to attach the macOS browser again when it stays out of the panel", async () => {
  const handlers: Record<string, (value: unknown) => void> = {};
  vi.stubGlobal("nextbrowser", { platform: "darwin", on: (channel: string, handler: (value: unknown) => void) => {
    handlers[channel] = handler;
    return () => {};
  } });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  let starts = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "live_window_available") return true;
    if (command === "live_window_permission") return { trusted: true };
    if (command === "live_window" && args?.operation === "start") return { ...session, id: `native-${++starts}` };
    if (command === "live_window") return args?.operation === "release" ? null : { id: args?.id, attached: true };
    throw new Error(`Unexpected command: ${command}`);
  });
  mount();
  const reattach = await screen.findByRole("button", { name: "Return to Nextbrowser" }, { timeout: 5000 });
  reattach.click();
  await vi.waitFor(() => expect(starts).toBe(2));
  expect(invoke).toHaveBeenCalledWith("live_window", { operation: "release", id: "native-1" });

  // Once the helper places the browser, the panel is the browser again.
  handlers["live-window:visible"]?.(true);
  await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Return to Nextbrowser" })).toBeNull());
}, 15_000);
