// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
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
  stopProfile: vi.fn(),
  stopDefaultSession: vi.fn(),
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
const mount = (target: { runtime: "clawbrowser" | "dasbrowser"; profile: string } = { runtime: "clawbrowser", profile: "local" }, running = true, strict = false) => {
  const view = (active: boolean, isRunning = running) => {
    const live = <LiveView active={active} controlsAnchor={document.body} requestedKey={localKey}
      profileOptions={[{ key: localKey, label: "Local", running: isRunning, target }]}
      onControlsClose={onControlsClose} onOverview={() => {}} />;
    return <TooltipProvider>{strict ? <StrictMode>{live}</StrictMode> : live}</TooltipProvider>;
  };
  const result = render(view(true));
  return { ...result, setActive: (active: boolean, isRunning = running) => result.rerender(view(active, isRunning)) };
};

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

it("uses the headless bridge for an opted-in local ClawBrowser profile", async () => {
  const listeners: Record<string, (value: unknown) => void> = {};
  vi.stubGlobal("nextbrowser", {
    platform: "win32",
    headlessLive: true,
    on: (channel: string, handler: (value: unknown) => void) => {
      listeners[channel] = handler;
      return () => { delete listeners[channel]; };
    },
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 360));
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "headless_live" && args?.operation === "open") return { id: "headless-session" };
    if (command === "headless_live") return undefined;
    throw new Error(`Unexpected command: ${command}`);
  });

  mount();

  await screen.findByRole("group", { name: "Browser tabs" });
  expect(invoke).toHaveBeenCalledWith("headless_live", {
    operation: "open", workspaceId: "work", profile: "local",
  });
  expect(invoke).toHaveBeenCalledWith("headless_live", {
    operation: "resize", id: "headless-session", width: 640, height: 360,
  });
  expect(listeners["headless-live:event"]).toBeTypeOf("function");
  expect(invoke).not.toHaveBeenCalledWith("live_window", expect.anything());
  expect(state.startRemoteStream).not.toHaveBeenCalled();
  expect(showLiveStartPage).not.toHaveBeenCalled();
});

it.each(["home failure", "disconnect"])("offers retry during the first checked resize: %s", async failure => {
  let receive!: (event: unknown) => void;
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true,
    on: (_channel: string, listener: typeof receive) => { receive = listener; return () => {}; } });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 360));
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    if (args?.operation === "open") return { id: "failed-home" };
    if (args?.operation === "resize" && failure === "home failure") throw new Error("home unavailable");
    if (args?.operation === "resize") receive({ type: "error", id: "failed-home" });
  });
  mount();
  await screen.findByRole("button", { name: "Retry connection" });
  expect(showLiveStartPage).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith("headless_live", { operation: "close", id: "failed-home" });
  expect(document.querySelector(".headless-live-canvas")).toBeNull();
  expect(state.stopProfile).not.toHaveBeenCalled();
});

it("defers headless controls and the matching shortcut until the subscribed resize completes", async () => {
  const url = "https://example.org/docs";
  state.liveSession = { key: localKey, workspaceId: "work", pinnedSite: { runtime: "clawbrowser", url } };
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 360));
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    if (args?.operation === "open") return { id: "pinned" };
    if (args?.operation === "resize") return new Promise<void>(resolve => { finish = resolve; });
  });
  mount();
  await screen.findByRole("group", { name: "Browser tabs" });
  expect(invoke).toHaveBeenCalledWith("headless_live", {
    operation: "resize", id: "pinned", width: 640, height: 360, skipInitialHome: true,
  });
  expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
  expect(openPinnedSite).not.toHaveBeenCalled();
  const embed = document.querySelector(".remote-live-embed");
  expect(embed?.getAttribute("aria-busy")).toBe("true");
  expect(screen.getByText("Starting live view...")).toBeTruthy();
  await act(async () => finish());
  expect(embed?.hasAttribute("aria-busy")).toBe(false);
  expect(openPinnedSite).toHaveBeenCalledExactlyOnceWith({ runtime: "clawbrowser", profile: "local" }, url);
  expect(showLiveStartPage).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "New tab" })).toBeTruthy();
});

it.each([{ key: "clawbrowser:other", workspaceId: "work" }, { key: localKey, workspaceId: "elsewhere" }])(
  "a shortcut for a different profile or workspace cannot take over a headless launch: %o", async request => {
    state.liveSession = { ...request, pinnedSite: { runtime: "clawbrowser", url: "https://example.org/docs" } };
    vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 360));
    vi.mocked(invoke).mockImplementation(async (_command, args) => args?.operation === "open" ? { id: "active" } : undefined);
    mount();
    await screen.findByRole("button", { name: "New tab" });
    expect(invoke).toHaveBeenCalledWith("headless_live", { operation: "resize", id: "active", width: 640, height: 360 });
    expect(openPinnedSite).not.toHaveBeenCalled();
  },
);

it("reconnects a suspended headless viewer only after the document becomes visible", async () => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let opens = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "headless_live" && args?.operation === "open") return { id: `view-${++opens}` };
    return undefined;
  });
  mount();
  await screen.findByRole("group", { name: "Browser tabs" });
  hidden.mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(invoke).toHaveBeenCalledWith("headless_live", { operation: "close", id: "view-1" });
  expect(opens).toBe(1);
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await vi.waitFor(() => expect(opens).toBe(2));
  expect(state.stopProfile).not.toHaveBeenCalled();
});

it("keeps the native path for other runtimes when headless Live is enabled", async () => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "live_window_available") return true;
    if (command === "live_window" && args?.operation === "release") return null;
    if (command === "live_window") return session;
    throw new Error(`Unexpected command: ${command}`);
  });

  mount({ runtime: "dasbrowser", profile: "local" });

  await screen.findByRole("button", { name: "Open in separate window" });
  expect(invoke).toHaveBeenCalledWith("live_window", expect.objectContaining({ runtime: "dasbrowser" }));
  expect(invoke).not.toHaveBeenCalledWith("headless_live", expect.anything());
});

it("starts a stopped ClawBrowser profile with headless Live options before opening it", async () => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "browser_runtime_available") return true;
    if (command === "headless_live") return { id: "started-headless" };
    throw new Error(`Unexpected command: ${command}`);
  });

  mount({ runtime: "clawbrowser", profile: "local" }, false);

  await screen.findByRole("group", { name: "Browser tabs" });
  expect(state.startProfile).toHaveBeenCalledWith("local", {
    forLive: true, liveWindow: false, headlessLive: true,
  });
  expect(invoke).toHaveBeenCalledWith("headless_live", expect.objectContaining({ operation: "open" }));
});

it.each(["availability check", "profile start"])("cancels a pending headless %s on leaving Live and resumes on return", async stage => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  let finish!: (available: boolean) => void;
  const pending = new Promise<boolean>(resolve => { finish = resolve; });
  if (stage === "profile start") state.startProfile.mockReturnValueOnce(pending);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "browser_runtime_available") return stage === "availability check" ? pending : true;
    if (command === "headless_live" && args?.operation === "open") return { id: "resumed" };
  });
  const view = mount(undefined, false);
  await vi.waitFor(() => expect(stage === "profile start" ? state.startProfile : invoke).toHaveBeenCalledOnce());

  view.setActive(false);
  await act(async () => { finish(true); });
  expect(state.startProfile).toHaveBeenCalledTimes(stage === "profile start" ? 1 : 0);
  expect(invoke).not.toHaveBeenCalledWith("headless_live", expect.anything());
  expect(state.stopProfile).not.toHaveBeenCalled();

  view.setActive(true, stage === "profile start");
  await screen.findByRole("group", { name: "Browser tabs" });
  expect(state.startProfile).toHaveBeenCalledOnce();
  expect(showLiveStartPage).not.toHaveBeenCalled();
});

it("cancels a queued headless start without letting it open when the previous turn finishes", async () => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  let finish!: (result: { id: string }) => void;
  let opens = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== "headless_live" || args?.operation !== "open") return;
    if (++opens === 1) return new Promise(resolve => { finish = resolve; });
    return { id: "resumed" };
  });
  const view = mount();
  await vi.waitFor(() => expect(opens).toBe(1));
  view.setActive(false);
  view.setActive(true);
  expect(screen.getByText("Starting live view...")).toBeTruthy();
  view.setActive(false);
  await act(async () => { finish({ id: "late" }); });
  expect(invoke).toHaveBeenCalledWith("headless_live", { operation: "close", id: "late" });
  expect(opens).toBe(1);
  expect(showLiveStartPage).not.toHaveBeenCalled();

  view.setActive(true);
  await screen.findByRole("group", { name: "Browser tabs" });
  expect(opens).toBe(2);
});

it("does not resume a pending headless launch after an explicit Stop", async () => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  let finish!: () => void;
  state.startProfile.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  vi.mocked(invoke).mockImplementation(async command => command === "browser_runtime_available");
  mount(undefined, false);
  await vi.waitFor(() => expect(state.startProfile).toHaveBeenCalledOnce());
  act(() => { screen.getByRole("button", { name: "Stop" }).click(); });
  await act(async () => { finish(); });
  expect(screen.getByRole("button", { name: "Resume browser" })).toBeTruthy();
  expect(state.startProfile).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalledWith("headless_live", expect.anything());
});

it("ignores a stale headless restart after Live becomes active again", async () => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  let finish!: () => void;
  state.stopProfile.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  let opens = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "browser_runtime_available") return true;
    if (command === "headless_live" && args?.operation === "open") return ++opens === 1 ? { restart: true } : { id: "resumed" };
  });
  const view = mount();
  (await screen.findByRole("button", { name: "Restart in Processes" })).click();
  await vi.waitFor(() => expect(state.stopProfile).toHaveBeenCalledOnce());
  view.setActive(false);
  view.setActive(true);
  await act(async () => { finish(); });
  await screen.findByRole("group", { name: "Browser tabs" });
  expect(state.startProfile).not.toHaveBeenCalled();
  expect(opens).toBe(2);
});

it("waits for an explicit restart when an existing session is not verified headless", async () => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  let opens = 0;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "browser_runtime_available") return true;
    if (command === "headless_live") {
      opens += 1;
      return opens === 1 ? { restart: true } : { id: "restarted-headless" };
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  mount();

  const restart = await screen.findByRole("button", { name: "Restart in Processes" });
  expect(state.stopProfile).not.toHaveBeenCalled();
  restart.click();

  await screen.findByRole("group", { name: "Browser tabs" });
  expect(state.stopProfile).toHaveBeenCalledOnce();
  expect(state.startProfile).toHaveBeenCalledWith("local", {
    forLive: true, liveWindow: false, headlessLive: true,
  });
  expect(opens).toBe(2);
});

it("closes a headless session that opens after Live has unmounted", async () => {
  vi.stubGlobal("nextbrowser", { platform: "win32", headlessLive: true, on: () => () => {} });
  let resolveOpen!: (value: { id: string }) => void;
  vi.mocked(invoke).mockImplementation((command) => {
    if (command === "headless_live") return new Promise(resolve => { resolveOpen = resolve; });
    return Promise.resolve(undefined);
  });
  const view = mount();
  await vi.waitFor(() => expect(resolveOpen).toBeTypeOf("function"));

  view.unmount();
  await act(async () => {
    resolveOpen({ id: "late-headless" });
    await Promise.resolve();
  });

  expect(invoke).toHaveBeenCalledWith("headless_live", { operation: "close", id: "late-headless" });
  expect(showLiveStartPage).not.toHaveBeenCalled();
});

it("keeps the current headless session after StrictMode effect replay", async () => {
  const listeners: Record<string, (value: unknown) => void> = {};
  vi.stubGlobal("nextbrowser", {
    platform: "win32", headlessLive: true,
    on: (channel: string, handler: (value: unknown) => void) => {
      listeners[channel] = handler;
      return () => { delete listeners[channel]; };
    },
  });
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "headless_live") return { id: "strict-headless" };
    throw new Error(`Unexpected command: ${command}`);
  });
  mount({ runtime: "clawbrowser", profile: "local" }, true, true);

  await screen.findByRole("group", { name: "Browser tabs" });
  expect(invoke).toHaveBeenCalledWith("headless_live", {
    operation: "open", workspaceId: "work", profile: "local",
  });
  expect(invoke).not.toHaveBeenCalledWith("headless_live", { operation: "close", id: "strict-headless" });
  expect(listeners["headless-live:event"]).toBeTypeOf("function");
});

const frame = { id: "input-headless", type: "frame", data: "jpeg-data", width: 800, height: 600, sequence: 7, targetId: "tab-1" };

async function mountHeadlessFrames() {
  const listeners: Record<string, (value: unknown) => void> = {};
  vi.stubGlobal("nextbrowser", {
    platform: "win32", headlessLive: true,
    on: (channel: string, handler: (value: unknown) => void) => {
      listeners[channel] = handler;
      return () => { delete listeners[channel]; };
    },
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 360));
  const drawImage = vi.fn();
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const images: { onload: () => void; onerror: () => void }[] = [];
  vi.stubGlobal("Image", class {
    onload!: () => void;
    onerror!: () => void;
    set src(_value: string) { images.push(this); }
  });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "headless_live" && args?.operation === "open") return { id: frame.id };
    return undefined;
  });
  mount();
  await screen.findByRole("group", { name: "Browser tabs" });
  await vi.waitFor(() => expect(listeners["headless-live:event"]).toBeTypeOf("function"));
  return { receive: listeners["headless-live:event"], images, drawImage, getContext };
}

it.each(["decode", "missing canvas", "missing context", "draw", "zero width", "non-finite height", "fractional width"])(
  "closes the headless stream without ACK and offers retry on frame failure: %s", async failure => {
    const { receive, images, drawImage, getContext } = await mountHeadlessFrames();
    if (failure === "missing canvas") document.querySelector(".headless-live-canvas")!.remove();
    if (failure === "missing context") getContext.mockReturnValue(null);
    if (failure === "draw") drawImage.mockImplementation(() => { throw new Error("Draw failed"); });
    const width = failure === "zero width" ? 0 : failure === "fractional width" ? 1.5 : frame.width;
    const height = failure === "non-finite height" ? NaN : frame.height;
    await act(async () => {
      receive({ ...frame, width, height });
      if (failure === "decode") images[0].onerror();
      else images[0]?.onload();
    });
    expect(invoke).not.toHaveBeenCalledWith("headless_live", expect.objectContaining({ operation: "ack" }));
    expect(invoke).toHaveBeenCalledWith("headless_live", { operation: "close", id: frame.id });
    expect(screen.getByText(/We couldn't connect Live View\./)).toBeTruthy();
    screen.getByRole("button", { name: "Retry connection" }).click();
    await screen.findByRole("group", { name: "Browser tabs" });
    expect(state.stopProfile).not.toHaveBeenCalled();
  },
);

it("only acknowledges a current headless frame once, after it is drawn", async () => {
  const { receive, images, drawImage } = await mountHeadlessFrames();
  act(() => {
    receive({ ...frame, sequence: 6 });
    receive(frame);
    receive(frame);
    images[0].onload();
  });
  expect(drawImage).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalledWith("headless_live", expect.objectContaining({ operation: "ack" }));
  act(() => { images[1].onload(); });
  expect(drawImage).toHaveBeenCalledOnce();
  expect(vi.mocked(invoke).mock.calls.filter(([, args]) => args?.operation === "ack"))
    .toEqual([["headless_live", { operation: "ack", id: frame.id, sequence: frame.sequence }]]);
});

it("allows a second click on the active headless blank but ignores a click on the active website", async () => {
  const { receive } = await mountHeadlessFrames();
  const active = { target_id: frame.targetId, active: true };
  const show = (url: string) => act(() => receive({ id: frame.id, type: "tabs", tabs: [{ ...active, url }] }));
  show("https://example.org/");
  act(() => screen.getByRole("button", { pressed: true }).click());
  expect(invoke).not.toHaveBeenCalledWith("headless_live", expect.objectContaining({ action: "select" }));
  show("about:blank");
  act(() => screen.getByRole("button", { pressed: true }).click());
  expect(invoke).toHaveBeenCalledWith("headless_live", { operation: "action", id: frame.id, action: "select", targetId: frame.targetId });
});

it("keeps the static frame and restores input if the selected headless tab disappears", async () => {
  const { receive, images } = await mountHeadlessFrames();
  const active = { target_id: frame.targetId, active: true, title: "Static", url: "about:blank" };
  const other = { target_id: "tab-2", active: false, title: "Other", url: "about:blank" };
  const tabs = { id: frame.id, type: "tabs", tabs: [active, other] };
  act(() => { receive(tabs); receive(frame); images[0].onload(); });
  const canvas = document.querySelector(".headless-live-canvas") as HTMLCanvasElement;
  const surface = document.querySelector(".remote-live-embed") as HTMLDivElement;
  const enter = () => surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
  act(() => screen.getByRole("button", { name: "Other" }).click());
  expect(invoke).toHaveBeenCalledWith("headless_live", { operation: "action", id: frame.id, action: "select", targetId: "tab-2" });
  expect([canvas.width, canvas.height]).toEqual([frame.width, frame.height]);
  act(() => receive(tabs)); // Not yet confirmed.
  enter();
  expect(invoke).not.toHaveBeenCalledWith("headless_live", expect.objectContaining({ operation: "input" }));
  act(() => receive({ ...tabs, tabs: [active] }));
  enter();
  expect(invoke).toHaveBeenCalledWith("headless_live", expect.objectContaining({
    operation: "input", id: frame.id, targetId: frame.targetId, sequence: frame.sequence,
  }));
});

it("acknowledges decoded frames and sends keyboard input against the displayed frame", async () => {
  const { receive, images } = await mountHeadlessFrames();
  act(() => receive({
    id: "input-headless", type: "tabs", tabs: [{ target_id: "tab-1", active: true, url: "about:blank" }],
  }));
  const surface = document.querySelector(".remote-live-embed") as HTMLDivElement;
  surface.focus();
  surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  expect(invoke).not.toHaveBeenCalledWith("headless_live", expect.objectContaining({ operation: "input" }));
  act(() => { receive(frame); images[0].onload(); });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("headless_live", {
    operation: "ack", id: "input-headless", sequence: 7,
  }));

  surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("headless_live", {
    operation: "input", id: "input-headless", targetId: "tab-1", sequence: 7,
    input: expect.objectContaining({ type: "key" }),
  }));
  act(() => receive({
    id: "input-headless", type: "tabs", tabs: [{ target_id: "tab-2", active: true, url: "about:blank" }],
  }));
  surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  expect(vi.mocked(invoke).mock.calls.filter(([command, args]) => command === "headless_live" && args?.operation === "input")).toHaveLength(1);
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
