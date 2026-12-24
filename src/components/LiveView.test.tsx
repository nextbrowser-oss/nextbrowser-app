// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { openPinnedSite, showLiveStartPage } from "../lib/liveStartPage";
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
  liveSession: undefined as { workspaceId: string; key: string; pinnedSite: { runtime: string; url: string } } | undefined,
}));

vi.mock("../store", () => ({ useStore: Object.assign(() => state, {
  getState: () => state, setState: (patch: object) => Object.assign(state, patch),
}) }));
vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));
vi.mock("../lib/liveStartPage", () => ({ openPinnedSite: vi.fn(async () => {}), showLiveStartPage: vi.fn(async () => {}) }));

const session = { id: "native-session", attached: true };
const onControlsClose = () => {};
const localKey = clawbrowserTargetKey("local");
const mount = () => render(<TooltipProvider><LiveView active controlsAnchor={document.body} requestedKey={localKey}
  profileOptions={[{ key: localKey, label: "Local", running: true, target: { runtime: "clawbrowser", profile: "local" } }]}
  onControlsClose={onControlsClose} onOverview={() => {}} /></TooltipProvider>);

beforeEach(() => {
  vi.clearAllMocks();
  state.liveSession = undefined;
  vi.stubGlobal("nextbrowser", { platform: "win32" });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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

it("opens a desktop shortcut once after the requested profile attaches", async () => {
  state.liveSession = { key: localKey, workspaceId: "work", pinnedSite: { runtime: "clawbrowser", url: "https://example.org/docs" } };
  vi.mocked(invoke).mockImplementation(async command => command === "live_window_available" ? true : session);
  const view = mount();
  await screen.findByRole("button", { name: "Open in separate window" });
  expect(openPinnedSite).toHaveBeenCalledWith({ runtime: "clawbrowser", profile: "local" }, "https://example.org/docs");
  expect(showLiveStartPage).not.toHaveBeenCalled();
  view.unmount();
  mount();
  await screen.findByRole("button", { name: "Open in separate window" });
  expect(openPinnedSite).toHaveBeenCalledTimes(1);
});

it("offers a restart when the running profile has no window to attach", async () => {
  vi.mocked(invoke).mockImplementation(async command => command === "live_window_available" ? true : null);
  mount();
  await screen.findByRole("button", { name: "Restart in Processes" });
  expect(showLiveStartPage).not.toHaveBeenCalled();
  expect(state.startRemoteStream).not.toHaveBeenCalled();
});

function mockMac(placement: () => { visible?: boolean }, onRecover = () => {}) {
  const handlers: Record<string, (value: unknown) => void> = {};
  vi.stubGlobal("nextbrowser", { platform: "darwin", on: (channel: string, handler: (value: unknown) => void) => {
    handlers[channel] = handler;
    return () => {};
  } });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  // jsdom has no layout; an empty panel would count as hidden on purpose.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 800, 600));
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "live_window_available") return true;
    if (command === "live_window_permission") return { trusted: true };
    if (command !== "live_window") throw new Error(`Unexpected command: ${command}`);
    if (args?.operation === "release") return null;
    if (args?.operation === "recover") onRecover();
    return { ...session, ...placement() };
  });
  return handlers;
}
const pause = (ms: number) => act(() => new Promise(resolve => setTimeout(resolve, ms)));
const showAgain = () => screen.queryByRole("button", { name: "Show again" });

it("trusts the placement in the start reply when the first macOS event came too early", async () => {
  mockMac(() => ({ visible: true }));
  mount();
  await screen.findByRole("button", { name: "Open in separate window" });
  await pause(3500);
  expect(showAgain()).toBeNull();
}, 15_000);

it("brings a lost macOS browser back with the same helper", async () => {
  let visible = false;
  mockMac(() => ({ visible }), () => { visible = true; });
  mount();
  (await screen.findByRole("button", { name: "Show again" }, { timeout: 5000 })).click();
  await vi.waitFor(() => expect(showAgain()).toBeNull(), { timeout: 3000 });
  expect(invoke).toHaveBeenCalledWith("live_window", expect.objectContaining({ operation: "recover", id: session.id }));
  expect(invoke).not.toHaveBeenCalledWith("live_window", expect.objectContaining({ operation: "release" }));
  expect(screen.queryByRole("button", { name: "Restart in Processes" })).toBeNull();
}, 15_000);

it("offers a restart when the macOS browser cannot be brought back", async () => {
  mockMac(() => ({ visible: false }));
  mount();
  (await screen.findByRole("button", { name: "Show again" }, { timeout: 5000 })).click();
  await screen.findByRole("button", { name: "Restart in Processes" }, { timeout: 6000 });
}, 15_000);

it("does not call the macOS browser lost while a modal covers it", async () => {
  mockMac(() => ({ visible: false }));
  const modal = document.body.appendChild(document.createElement("div"));
  modal.className = "modal-overlay";
  try {
    mount();
    await screen.findByRole("button", { name: "Open in separate window" });
    await pause(3500);
    expect(showAgain()).toBeNull();
  } finally { modal.remove(); }
}, 15_000);
