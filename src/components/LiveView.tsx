import { translate } from "../shared/lib/i18n";
import { Glyph, IconButton, Select } from "../shared/ui";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { RemoteControlClient, type InputEnvelope, type LiveBrowserAction, type RemoteLiveTab, type RemoteMediaStats, type RemoteStreamInfo } from "../remoteControl";
import { useStore } from "../store";
import { actionFailureMessage, internalError } from "../lib/userFacingError";
import { nextLiveClick, type LiveClick } from "../lib/liveClickCount";
import { invoke } from "../electronBridge";
import { liveRuntimeLabel, type LiveSessionOption } from "../lib/liveSessions";
import { openPinnedSite, showLiveStartPage } from "../lib/liveStartPage";
import { liveWindowLayout } from "../lib/liveWindowLayout";
import { setLiveWindowHole, type LiveWindowFrame } from "../lib/liveWindowHole";
import {
  clawbrowserTargetKey, createLiveStartTurns,
} from "../lib/liveProfileSwitch";
import { Icon, Spinner } from "./Icon";
import { UserFacingError } from "./UserFacingError";
import { LiveControls } from "./LiveControls";
import { LiveBrowserToolbar } from "./LiveBrowserToolbar";
import "./liveView.css";

type LiveState = "idle" | "needs-download" | "needs-native-restart" | "needs-permission" | "connecting" | "live" | "error";
// macOS also repeats where the helper placed the browser.
type LiveWindowSession = { id: string; attached: boolean; visible?: boolean; frame?: LiveWindowFrame | null };
type HeadlessLiveSession = { id: string; workspaceId: string; generation: number };
type HeadlessLiveEvent =
  | { id: string; type: "frame"; data: string; width: number; height: number; sequence: number; targetId: string }
  | { id: string; type: "tabs"; tabs: RemoteLiveTab[] }
  | { id: string; type: "error" };
type HeadlessOpenResult = { id: string } | { restart: true };
type DisplayedHeadlessFrame = { sequence: number; targetId: string; width: number; height: number };
// macOS: the helper could not move the browser window without Accessibility.
type LiveWindowPermission = { permission: "accessibility" };
const nativeWindowPlatform = () => ["win32", "darwin"].includes(window.nextbrowser?.platform ?? "");
const isHeadlessLiveTarget = (target: LiveSessionOption["target"]): target is { runtime: "clawbrowser"; profile?: string } =>
  window.nextbrowser?.headlessLive === true && target.runtime === "clawbrowser";
const runtimeNames = { clawbrowser: "ClawBrowser", dasbrowser: "DasBrowser", camoufox: "Camoufox" };
const LIVE_VIEW_BACKGROUND_TTL_MS = 10 * 60 * 1000;

function modifierBits(event: MouseEvent | WheelEvent | KeyboardEvent) {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

function buttonName(button: number) {
  if (button === 1) return "middle";
  if (button === 2) return "right";
  return "left";
}

const NAVIGATION_KEYS = new Set([
  "Enter", "Tab", "Escape", " ", "Backspace", "Delete",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Home", "End", "PageUp", "PageDown",
]);

function shouldSendKeyEvent(event: KeyboardEvent) {
  return NAVIGATION_KEYS.has(event.key) ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey;
}

// Hover moves are sent at most this often while no button is pressed.
const LIVE_HOVER_INTERVAL_MS = 50;

// How long the panel may stay empty before offering to attach the browser again.
const BROWSER_LOST_GRACE_MS = 3000;
// How long the helper may take to bring the browser back after the user asked.
const BROWSER_RECOVERY_MS = 4000;

export function LiveView({ active, requestedKey, profileOptions, controlsAnchor, onControlsClose, controlsAccessory, onOverview }: {
  active: boolean;
  requestedKey: string;
  profileOptions: LiveSessionOption[];
  controlsAnchor: HTMLElement | null;
  onControlsClose: () => void;
  controlsAccessory?: ReactNode;
  onOverview: () => void;
}) {
  const s = useStore();
  const [sessionKey, setSessionKey] = useState<string>("");
  const [streamInfo, setStreamInfo] = useState<RemoteStreamInfo | null>(null);
  const [headlessSession, setHeadlessSession] = useState<HeadlessLiveSession | null>(null);
  const headlessSessionRef = useRef<HeadlessLiveSession | null>(null);
  const [liveWindow, setLiveWindow] = useState<LiveWindowSession | null>(null);
  const liveWindowRef = useRef<LiveWindowSession | null>(null);
  // macOS: whether the helper placed the browser, and its real frame.
  const browserPlacement = useRef<{ visible: boolean; frame: LiveWindowFrame | null }>({ visible: false, frame: null });
  // macOS: the helper kept the window attached but could not show it in the
  // panel for a while (another Space, a replaced or closed browser window).
  const [browserLost, setBrowserLost] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const nativeStage = useRef<HTMLDivElement>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const nativeLayoutActive = useRef(active);
  nativeLayoutActive.current = active;
  const [state, setState] = useState<LiveState>("idle");
  const [error, setError] = useState("");
  // Made once: every Ref names one incident, so a render must not mint a new one.
  const [connectFailure] = useState(() => internalError("We couldn't connect Live View.", "LIVE_VIEW_CONNECT_FAILED"));
  const [inputWarning, setInputWarning] = useState("");
  const [remoteTabs, setRemoteTabs] = useState<RemoteLiveTab[]>([]);
  const remoteTabsRef = useRef<RemoteLiveTab[]>([]);
  remoteTabsRef.current = remoteTabs;
  const [pendingRemoteTab, setPendingRemoteTab] = useState("");
  const pendingRemoteTabRef = useRef("");
  pendingRemoteTabRef.current = pendingRemoteTab;
  const [browserControls, setBrowserControls] = useState(false);
  const [browserAction, setBrowserAction] = useState<number>();
  const browserActionRef = useRef<number>();
  const [mediaStats, setMediaStats] = useState<RemoteMediaStats>({});
  const [remoteMediaStream, setRemoteMediaStream] = useState<MediaStream | null>(null);
  const [viewerWindow, setViewerWindow] = useState<Window | null>(null);
  const viewerWindowRef = useRef<Window | null>(null);
  const activeWorkspaceID = s.activeWorkspaceId;
  const remoteClientRef = useRef<RemoteControlClient | null>(null);
  const activeRemoteSessionRef = useRef<RemoteStreamInfo | null>(null);
  const remoteCloseRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRemoteCloseIDsRef = useRef<Set<string>>(new Set());
  const remoteEmbedRef = useRef<HTMLDivElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const headlessCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const displayedHeadlessFrameRef = useRef<DisplayedHeadlessFrame | null>(null);
  const lastHeadlessFrameSequenceRef = useRef(-1);
  const headlessOpeningGenerationRef = useRef<number | null>(null);
  const headlessActionSequenceRef = useRef(0);
  const [suspended, setSuspended] = useState(false);
  const keyboardSinkRef = useRef<HTMLTextAreaElement | null>(null);
  const streamGeneration = useRef(0);
  const startTurnsRef = useRef(createLiveStartTurns());
  const liveSelection = useRef<{ workspaceId?: string }>();
  const autoStarted = useRef("");
  const nativeRestart = useRef(false);
  const inactiveTimerRef = useRef<number | null>(null);
  const inputWarningTimerRef = useRef<number | null>(null);
  const pointerDragRef = useRef<{ pointerId: number; button: string; buttons: number; x: number; y: number; clickCount: number } | null>(null);
  const lastClickRef = useRef<LiveClick | undefined>(undefined);
  const lastHoverSentRef = useRef(0);
  const defaultStatus = s.defaultSession?.status;
  const launchTarget = sessionKey || requestedKey;
  const chosenOption = profileOptions.find(option => option.key === launchTarget);
  const chosenTarget = chosenOption?.target;
  const chosenStatus = chosenTarget && chosenTarget.runtime !== "multilogin"
    ? chosenTarget.profile ? s.statuses[chosenTarget.profile] : defaultStatus
    : undefined;
  const streamUrl = streamInfo?.viewer_url || streamInfo?.dashboard_url || "";
  const nativeViewer = !!streamInfo?.viewer_ws_url;
  const mobileViewer = chosenTarget?.runtime === "multilogin" && chosenTarget.selection.kind === "mobile";

  const closeViewerWindow = () => {
    viewerWindowRef.current?.close();
    viewerWindowRef.current = null;
    setViewerWindow(null);
  };

  const openViewerWindow = () => {
    if (viewerWindowRef.current && !viewerWindowRef.current.closed) {
      viewerWindowRef.current.focus();
      return;
    }
    const viewer = window.open("about:blank", "nextbrowser-live-viewer", "popup,width=1100,height=720");
    if (!viewer) {
      setInputWarning("The Live window could not be opened. Try again.");
      return;
    }
    viewer.document.title = "Nextbrowser Live";
    viewer.document.documentElement.dataset.theme = document.documentElement.dataset.theme;
    for (const stylesheet of document.querySelectorAll("link[rel='stylesheet'], style")) {
      viewer.document.head.appendChild(stylesheet.cloneNode(true));
    }
    viewer.document.body.className = "live-detached-body";
    viewerWindowRef.current = viewer;
    setViewerWindow(viewer);
    viewer.addEventListener("pagehide", () => {
      if (viewerWindowRef.current !== viewer) return;
      viewerWindowRef.current = null;
      setViewerWindow(null);
    }, { once: true });
  };

  const closeRemoteSession = async (id: string) => {
    const result = await invoke<{ code: number }>("nextctl_run", {
      args: ["remote", "close", id], timeoutMs: 15_000,
    });
    if (result.code !== 0) throw new Error("The previous Live session could not be closed. Update nextctl and retry.");
    pendingRemoteCloseIDsRef.current.delete(id);
  };

  const releaseRemoteSession = (info: RemoteStreamInfo | null) => {
    if (!info?.id) return;
    pendingRemoteCloseIDsRef.current.add(info.id);
    remoteCloseRef.current = remoteCloseRef.current.catch(() => undefined).then(async () => {
      await closeRemoteSession(info.id);
    });
    // Stop may be triggered by a tab switch or component cleanup, without a
    // following start() to observe the rejection.
    void remoteCloseRef.current.catch(() => undefined);
  };

  const releaseLiveWindow = () => {
    const session = liveWindowRef.current;
    liveWindowRef.current = null;
    if (session) void invoke("live_window", { operation: "release", id: session.id }).catch(() => undefined);
  };

  const updateLiveWindow = (session: LiveWindowSession | null) => {
    if (session?.id !== liveWindowRef.current?.id) {
      browserPlacement.current = { visible: session?.visible ?? false, frame: session?.frame ?? null };
    }
    liveWindowRef.current = session;
    setLiveWindow(session);
  };

  const stop = () => {
    streamGeneration.current += 1;
    const headless = headlessSessionRef.current;
    headlessSessionRef.current = null;
    headlessOpeningGenerationRef.current = null;
    displayedHeadlessFrameRef.current = null;
    lastHeadlessFrameSequenceRef.current = -1;
    if (headless) void invoke("headless_live", { operation: "close", id: headless.id }).catch(() => undefined);
    setHeadlessSession(null);
    releaseLiveWindow();
    setLiveWindow(null);
    closeViewerWindow();
    releaseRemoteSession(activeRemoteSessionRef.current);
    activeRemoteSessionRef.current = null;
    if (inactiveTimerRef.current !== null) {
      window.clearTimeout(inactiveTimerRef.current);
      inactiveTimerRef.current = null;
    }
    remoteClientRef.current?.close();
    remoteClientRef.current = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    setRemoteMediaStream(null);
    setStreamInfo(null);
    setState("idle");
    setRemoteTabs([]);
    remoteTabsRef.current = [];
    setPendingRemoteTab("");
    pendingRemoteTabRef.current = "";
    setBrowserControls(false);
    browserActionRef.current = undefined;
    setBrowserAction(undefined);
    setMediaStats({});
    setInputWarning("");
    pointerDragRef.current = null;
  };

  const failHeadlessSession = (headless: HeadlessLiveSession, cause?: unknown) => {
    if (headlessSessionRef.current?.id !== headless.id) return;
    stop();
    setError(actionFailureMessage("We couldn't connect Live View.", "LIVE_VIEW_CONNECT_FAILED", cause));
    setState("error");
  };

  const sendLiveInput = (message: InputEnvelope) => {
    const headless = headlessSessionRef.current;
    if (headless) {
      const frame = displayedHeadlessFrameRef.current;
      if (!frame || pendingRemoteTabRef.current ||
          !remoteTabsRef.current.some(tab => tab.active && tab.target_id === frame.targetId)) return;
      void invoke("headless_live", {
        operation: "input", id: headless.id, targetId: frame.targetId,
        sequence: frame.sequence, input: message,
      }).catch(error => failHeadlessSession(headless, error));
      return;
    }
    remoteClientRef.current?.sendInput(message);
  };

  const connectRemoteViewer = async (info: RemoteStreamInfo) => {
    const generation = streamGeneration.current;
    const current = () => generation === streamGeneration.current && useStore.getState().activeWorkspaceId === activeWorkspaceID;
    if (!info.viewer_ws_url) {
      setState("live");
      return;
    }
    remoteClientRef.current?.close();
    const client = new RemoteControlClient(info, {
      onState: (next) => {
        if (!current()) return;
        if (next === "connected") setState("live");
        if (next === "error") {
          setError(internalError("We couldn't connect Live View.", "LIVE_VIEW_CONNECT_FAILED"));
          setState("error");
        }
      },
      // The client words its own failures (connect, session closed, tab
      // switch), so the screen and the report name the one that happened.
      onError: (message) => {
        if (!current()) return;
        setError(message);
        setState("error");
      },
      onStream: (stream) => {
        if (!current()) return;
        setRemoteMediaStream(stream);
        setState("live");
      },
      onTabs: (tabs, removed) => {
        if (!current()) return;
        setRemoteTabs(previous => {
          if (!removed) {
            const incoming = new Map(tabs.map(tab => [tab.target_id, tab]));
            const ordered: RemoteLiveTab[] = [];
            for (const tab of previous) {
              const update = incoming.get(tab.target_id);
              if (update) ordered.push(update);
              incoming.delete(tab.target_id);
            }
            return [...ordered, ...incoming.values()];
          }
          const selected = tabs.find(tab => tab.active);
          const next = new Map(previous.filter(tab => !removed.includes(tab.target_id)).map(tab => [
            tab.target_id, selected ? { ...tab, active: tab.target_id === selected.target_id } : tab,
          ]));
          for (const tab of tabs) next.set(tab.target_id, { ...next.get(tab.target_id), ...tab });
          return [...next.values()];
        });
        setPendingRemoteTab((pending) =>
          pending && tabs.some((tab) => tab.active && tab.target_id === pending) ? "" : pending,
        );
      },
      onBrowserControls: available => {
        if (!current()) return;
        setBrowserControls(available);
        if (!available) {
          browserActionRef.current = undefined;
          setBrowserAction(undefined);
          setPendingRemoteTab("");
        }
      },
      onBrowserResult: (seq, message) => {
        if (!current() || browserActionRef.current !== seq) return;
        browserActionRef.current = undefined;
        setBrowserAction(undefined);
        setInputWarning(message ?? "");
      },
      onTabError: message => {
        if (!current()) return;
        setPendingRemoteTab("");
        setInputWarning(message);
      },
      onTabSelected: (targetID) => {
        if (!current()) return;
        setPendingRemoteTab("");
        setRemoteTabs((tabs) => tabs.map((tab) => ({ ...tab, active: tab.target_id === targetID })));
      },
      onMediaStats: (stats) => { if (current()) setMediaStats(stats); },
      onInputError: () => {
        if (!current()) return;
        setInputWarning("Input was not applied. Try again.");
        if (inputWarningTimerRef.current !== null) window.clearTimeout(inputWarningTimerRef.current);
        inputWarningTimerRef.current = window.setTimeout(() => {
          inputWarningTimerRef.current = null;
          setInputWarning("");
        }, 3000);
      },
    });
    remoteClientRef.current = client;
    await client.start();
  };

  useEffect(() => {
    const target = profileOptions.find((option) => option.key === sessionKey)?.target;
    if ((streamInfo || liveWindow || headlessSession) && target && target.runtime !== "multilogin") {
      const status = target.profile ? s.statuses[target.profile] : defaultStatus;
      if (status === "stopping" || status === "stopped") stop();
    }
    // A deliberate profile stop also ends its viewer, without a connection error.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.statuses, defaultStatus, sessionKey, streamInfo, liveWindow, headlessSession]);

  const start = async (requestedKey: string, native: boolean, alreadyRunning: boolean) => {
    const generation = ++streamGeneration.current;
    const workspaceId = activeWorkspaceID;
    const current = () => generation === streamGeneration.current && useStore.getState().activeWorkspaceId === workspaceId;
    const turn = startTurnsRef.current();
    setError("");
    setRemoteTabs([]);
    remoteTabsRef.current = [];
    setPendingRemoteTab("");
    pendingRemoteTabRef.current = "";
    setState("connecting");
    try {
      await turn.ready;
      await remoteCloseRef.current.catch(() => undefined);
      // A transient close failure is retried when the user tries Live again.
      // Never spend another backend slot while an older one may remain open.
      for (const id of pendingRemoteCloseIDsRef.current) await closeRemoteSession(id);
      if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== workspaceId) return;
      const target = profileOptions.find((option) => option.key === requestedKey)?.target;
      if (!target) throw new Error("Select a profile in this workspace first.");
      if (isHeadlessLiveTarget(target)) {
        if (!workspaceId) throw new Error("Select a workspace before opening Live.");
        const headlessCurrent = () => current() && activeRef.current;
        if (!activeRef.current) return stop();
        const result = await invoke<HeadlessOpenResult>("headless_live", {
          operation: "open", workspaceId, profile: target.profile,
        });
        if (!headlessCurrent()) {
          if (result && "id" in result) void invoke("headless_live", { operation: "close", id: result.id }).catch(() => undefined);
          if (current()) stop();
          return;
        }
        if (result && "restart" in result && result.restart) {
          setState("needs-native-restart");
          return;
        }
        if (!result || !("id" in result) || !result.id) throw new Error("Nextbrowser could not open the verified headless browser session.");
        const session = { id: result.id, workspaceId, generation };
        headlessSessionRef.current = session;
        displayedHeadlessFrameRef.current = null;
        lastHeadlessFrameSequenceRef.current = -1;
        remoteTabsRef.current = [];
        // Mount the canvas and subscribe before the first resize starts navigation.
        setHeadlessSession(session);
        setRemoteTabs([]);
        setPendingRemoteTab("");
        pendingRemoteTabRef.current = "";
        setBrowserControls(false);
        return;
      }
      if (native && target.runtime !== "multilogin" && liveWindowRef.current) {
        // Attached while the profile was starting.
        setState("live");
        if (!s.liveSession?.pinnedSite) await showLiveStartPage(target, current, workspaceId).catch(error => console.warn("[live-start-page]", error));
        return;
      }
      if (native && target.runtime !== "multilogin") {
        const result = await invoke<LiveWindowSession | LiveWindowPermission | null>("live_window", {
          operation: "start", profile: target.profile, runtime: target.runtime,
          layout: liveWindowLayout(nativeStage.current, nativeLayoutActive.current),
        }).catch(() => null);
        const session = result && "id" in result ? result : null;
        if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== workspaceId) {
          if (session) void invoke("live_window", { operation: "release", id: session.id }).catch(() => undefined);
          return;
        }
        if (result && "permission" in result) {
          setState("needs-permission");
          return;
        }
        if (session) {
          updateLiveWindow(session);
          setState("live");
          if (!s.liveSession?.pinnedSite) await showLiveStartPage(target, current, workspaceId).catch(error => console.warn("[live-start-page]", error));
          return;
        }
        if (alreadyRunning) {
          setState("needs-native-restart");
          return;
        }
        throw new Error("Nextbrowser could not attach the local browser window.");
      }
      if (target.runtime !== "multilogin") {
        if (!s.liveSession?.pinnedSite) await showLiveStartPage(target, current, workspaceId).catch(error => console.warn("[live-start-page]", error));
        if (!current()) return;
      }
      const info = await s.startRemoteStream(target);
      if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== workspaceId) {
        releaseRemoteSession(info);
        return;
      }
      activeRemoteSessionRef.current = info;
      // stop() releases the session from here on; the viewer may still connect.
      turn.done();
      setStreamInfo(info);
      await connectRemoteViewer(info);
    } catch (error) {
      if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== workspaceId) return;
      remoteClientRef.current?.close();
      remoteClientRef.current = null;
      releaseRemoteSession(activeRemoteSessionRef.current);
      activeRemoteSessionRef.current = null;
      setState("error");
      setError(actionFailureMessage("We couldn't start Live View.", "LIVE_VIEW_START_FAILED", error));
    } finally {
      turn.done();
    }
  };

  const switchProfile = (key: string) => {
    if (key !== requestedKey) s.openLiveSession(key);
  };

  const attachWhileStarting = (target: LiveSessionOption["target"], generation: number) => {
    let stopped = false;
    const current = () => !stopped && generation === streamGeneration.current && !liveWindowRef.current;
    const done = (async () => {
      while (current()) {
        await new Promise(resolve => window.setTimeout(resolve, 700));
        if (!current() || target.runtime === "multilogin") return;
        const result = await invoke<LiveWindowSession | LiveWindowPermission | null>("live_window", {
          operation: "start", profile: target.profile, runtime: target.runtime,
          layout: liveWindowLayout(nativeStage.current, nativeLayoutActive.current),
        }).catch(() => null);
        if (result && "id" in result) {
          if (generation === streamGeneration.current) updateLiveWindow(result);
          else void invoke("live_window", { operation: "release", id: result.id }).catch(() => undefined);
          return;
        }
        if (result && "permission" in result) return;
      }
    })();
    return { stop: () => { stopped = true; return done; } };
  };

  const launchAndStream = async (key = launchTarget, downloadConfirmed = false, restart = false) => {
    // A profile switch or Stop while the profile launches takes precedence.
    const generation = streamGeneration.current;
    setError("");
    setState("connecting");
    try {
      const option = profileOptions.find(candidate => candidate.key === key);
      if (!option) throw new Error("Select a profile in this workspace first.");
      const headless = isHeadlessLiveTarget(option.target);
      // Own the whole launch, including preflight, profile startup and the wait for a start turn.
      if (headless) headlessOpeningGenerationRef.current = generation;
      const native = !headless && option.target.runtime !== "multilogin" && nativeWindowPlatform();
      if (native && !(await invoke<boolean>("live_window_available", { runtime: option.target.runtime }))) {
        throw new Error("The Live window helper is unavailable.");
      }
      if (native && window.nextbrowser?.platform === "darwin" &&
          !(await invoke<{ trusted: boolean }>("live_window_permission")).trusted) {
        if (generation === streamGeneration.current) setState("needs-permission");
        return;
      }
      if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== activeWorkspaceID) return;
      if (option.target.runtime !== "multilogin" && (!option.running || restart)) {
        const { runtime, profile } = option.target;
        const available = await invoke<boolean>("browser_runtime_available", { runtime });
        if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== activeWorkspaceID) return;
        if (useStore.getState().tab !== "live") {
          setState("idle");
          return;
        }
        if (!available && !downloadConfirmed) {
          setState("needs-download");
          return;
        }
        // macOS: put the browser window into the panel as soon as it exists,
        // so its start and verification already happen inside Nextbrowser.
        const early = native && window.nextbrowser?.platform === "darwin" ? attachWhileStarting(option.target, generation) : null;
        try {
          const options = headless
            ? { forLive: true, liveWindow: false, headlessLive: true }
            : { forLive: true, liveWindow: native };
          if (profile) await s.startProfile(profile, options);
          else await s.startDefaultSession(options);
        } finally {
          await early?.stop();
        }
      }
      if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== activeWorkspaceID) return;
      await start(key, native, Boolean(option.running) && !restart);
    } catch (error) {
      if (generation !== streamGeneration.current) return;
      setState("error");
      setError(actionFailureMessage("We couldn't launch the browser session.", "REMOTE_SESSION_LAUNCH_FAILED", error));
    } finally {
      if (headlessOpeningGenerationRef.current === generation) headlessOpeningGenerationRef.current = null;
    }
  };

  const restartInNativeWindow = async () => {
    if (!chosenTarget || chosenTarget.runtime === "multilogin" || nativeRestart.current) return;
    nativeRestart.current = true;
    stop();
    setState("connecting");
    const generation = streamGeneration.current;
    if (isHeadlessLiveTarget(chosenTarget)) headlessOpeningGenerationRef.current = generation;
    try {
      await remoteCloseRef.current;
      if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== activeWorkspaceID) return;
      if (chosenTarget.profile) await s.stopProfile(chosenTarget.profile);
      else await s.stopDefaultSession();
      if (generation !== streamGeneration.current || useStore.getState().activeWorkspaceId !== activeWorkspaceID) return;
      await launchAndStream(launchTarget, false, true);
    } catch (error) {
      if (generation !== streamGeneration.current) return;
      setError(actionFailureMessage("We couldn't restart the browser in a native window.", "LIVE_WINDOW_RESTART_FAILED", error));
      setState("error");
    } finally {
      if (headlessOpeningGenerationRef.current === generation) headlessOpeningGenerationRef.current = null;
      nativeRestart.current = false;
    }
  };

  const selectRemoteTab = (targetID: string) => {
    const headless = headlessSessionRef.current;
    const selected = remoteTabs.find(tab => tab.target_id === targetID);
    if (selected?.active && (!headless || selected.url !== "about:blank")) return;
    setInputWarning("");
    if (headless) {
      pendingRemoteTabRef.current = targetID;
      setPendingRemoteTab(targetID);
      pointerDragRef.current = null;
      void invoke("headless_live", { operation: "action", id: headless.id, action: "select", targetId: targetID })
        .catch(error => {
          if (headlessSessionRef.current?.id !== headless.id) return;
          pendingRemoteTabRef.current = "";
          setPendingRemoteTab("");
          failHeadlessSession(headless, error);
        });
      return;
    }
    if (!remoteClientRef.current) return;
    pendingRemoteTabRef.current = targetID;
    setPendingRemoteTab(targetID);
    remoteClientRef.current.selectTab(targetID);
  };

  const runBrowserAction = (action: LiveBrowserAction, targetID?: string, url?: string) => {
    if (browserActionRef.current !== undefined || pendingRemoteTab || !browserControls) return false;
    const headless = headlessSessionRef.current;
    if (headless) {
      const seq = ++headlessActionSequenceRef.current;
      setInputWarning("");
      browserActionRef.current = seq;
      setBrowserAction(seq);
      void invoke("headless_live", {
        operation: "action", id: headless.id, action, targetId: targetID, url,
      }).then(() => {
        if (headlessSessionRef.current?.id !== headless.id || browserActionRef.current !== seq) return;
        browserActionRef.current = undefined;
        setBrowserAction(undefined);
      }).catch(error => failHeadlessSession(headless, error));
      return true;
    }
    const seq = remoteClientRef.current?.runBrowserAction(action, targetID, url);
    if (seq === undefined) return false;
    setInputWarning("");
    browserActionRef.current = seq;
    setBrowserAction(seq);
    return true;
  };

  useEffect(() => {
    if (browserAction === undefined && !pendingRemoteTab) return;
    const timeout = window.setTimeout(() => {
      browserActionRef.current = undefined;
      setBrowserAction(undefined);
      setPendingRemoteTab("");
      pendingRemoteTabRef.current = "";
      setInputWarning("The browser did not respond in time.");
    }, 10_000);
    return () => window.clearTimeout(timeout);
  }, [browserAction, pendingRemoteTab]);

  const pointForEvent = (event: MouseEvent | WheelEvent) => {
    const embed = remoteEmbedRef.current;
    const video = remoteVideoRef.current;
    if (!embed) return { x: 0, y: 0 };
    const rect = embed.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    const headlessFrame = displayedHeadlessFrameRef.current;
    if (headlessSessionRef.current && headlessFrame) {
      const scale = Math.min(rect.width / Math.max(1, headlessFrame.width), rect.height / Math.max(1, headlessFrame.height));
      const renderedWidth = Math.max(1, headlessFrame.width * scale);
      const renderedHeight = Math.max(1, headlessFrame.height * scale);
      const left = rect.left + (rect.width - renderedWidth) / 2;
      const top = rect.top + (rect.height - renderedHeight) / 2;
      return {
        x: Math.max(0, Math.min(headlessFrame.width - 1, Math.round((event.clientX - left) / scale))),
        y: Math.max(0, Math.min(headlessFrame.height - 1, Math.round((event.clientY - top) / scale))),
      };
    }
    if (!video) return { x: 0, y: 0 };
    const sourceWidth = video.videoWidth || 1;
    const sourceHeight = video.videoHeight || 1;
    const videoWidth = mediaStats.viewport_width || mediaStats.device_width || sourceWidth;
    const videoHeight = mediaStats.viewport_height || mediaStats.device_height || sourceHeight;
    const renderedScale = Math.min(rect.width / Math.max(1, sourceWidth), rect.height / Math.max(1, sourceHeight));
    const renderedWidth = Math.max(1, sourceWidth * renderedScale);
    const renderedHeight = Math.max(1, sourceHeight * renderedScale);
    const left = rect.left + (rect.width - renderedWidth) / 2;
    const top = rect.top + (rect.height - renderedHeight) / 2;
    const x = Math.round((event.clientX - left) * videoWidth / renderedWidth);
    const y = Math.round((event.clientY - top) * videoHeight / renderedHeight);
    return {
      x: Math.max(0, Math.min(videoWidth, x)),
      y: Math.max(0, Math.min(videoHeight, y)),
    };
  };

  useEffect(() => {
    if (!active) {
      autoStarted.current = "";
      if (headlessSessionRef.current || headlessOpeningGenerationRef.current !== null) stop();
      onControlsClose();
      return;
    }
    const previous = liveSelection.current;
    const key = requestedKey;
    if (sessionKey !== key || previous?.workspaceId !== activeWorkspaceID) {
      liveSelection.current = { workspaceId: activeWorkspaceID };
      stop();
      setSessionKey(key);
      autoStarted.current = "";
      return;
    }
    if (!chosenOption || (suspended && isHeadlessLiveTarget(chosenOption.target)) || streamInfo || liveWindow || headlessSession || state !== "idle" || autoStarted.current === key ||
        ["starting", "stopping", "rotating"].includes(chosenStatus || "")) return;
    autoStarted.current = key;
    void launchAndStream(key);
    // The stream actions use the current render; rerun only when its target or readiness changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeWorkspaceID, requestedKey, sessionKey, chosenOption?.key, chosenStatus, state, streamInfo, liveWindow, headlessSession, suspended, onControlsClose]);

  // The same Live target can already be attached. Consume a click only once,
  // after the normal profile startup, verification and attachment have finished.
  const liveRequest = s.liveSession;
  useEffect(() => {
    const pin = liveRequest?.pinnedSite;
    if (!pin || useStore.getState().liveSession !== liveRequest) return;
    if (active && requestedKey === liveRequest.key && activeWorkspaceID === liveRequest.workspaceId) {
      if (sessionKey !== requestedKey || state !== "live") return;
      if (chosenTarget?.runtime === pin.runtime && clawbrowserTargetKey(chosenTarget.profile) === requestedKey) {
        const generation = streamGeneration.current;
        void openPinnedSite(chosenTarget, pin.url).catch(() => {
          if (generation === streamGeneration.current) setInputWarning(translate("Could not open the browser. Try again."));
        });
      }
    }
    useStore.setState({ liveSession: { workspaceId: liveRequest.workspaceId, key: liveRequest.key } });
  }, [liveRequest, active, activeWorkspaceID, sessionKey, requestedKey, state, chosenTarget]);

  // The same helper tries again: it already knows the browser window, while a
  // new one has to find it first. If that fails, offer a restart.
  const recoverLiveWindow = async () => {
    const session = liveWindowRef.current;
    if (!session || recovering) return;
    setRecovering(true);
    try {
      const next = await invoke<LiveWindowSession | null>("live_window", {
        operation: "recover", id: session.id, layout: liveWindowLayout(nativeStage.current, active),
      }).catch(() => null);
      const deadline = Date.now() + BROWSER_RECOVERY_MS;
      while (next && !browserPlacement.current.visible && liveWindowRef.current === session && Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, 100));
      }
      if (liveWindowRef.current !== session || (next && browserPlacement.current.visible)) return;
      stop();
      setState("needs-native-restart");
    } finally {
      setRecovering(false);
    }
  };

  const changeLiveWindow = async (operation: "detach" | "embed") => {
    const session = liveWindowRef.current;
    if (!session) return;
    try {
      const next = await invoke<LiveWindowSession | null>("live_window", {
        operation, id: session.id, layout: liveWindowLayout(nativeStage.current, active),
      });
      if (liveWindowRef.current !== session) return;
      if (!next) stop();
      else {
        updateLiveWindow(next);
        setInputWarning("");
      }
    } catch {
      if (liveWindowRef.current === session) setInputWarning("Couldn't move the browser window. Try again.");
    }
  };

  useEffect(() => {
    if (!liveWindow) return;
    let disposed = false;
    let frame = 0;
    let pending = false;
    let dirty = false;
    let lastLayout = "";
    // Without a placed browser the panel stays opaque and empty. After a
    // grace period offer to bring the window back. A browser hidden on
    // purpose (a modal, another tab, a covered app window) is not lost.
    let lostTimer = 0;
    const watchPlacement = () => {
      const lost = window.nextbrowser?.platform === "darwin" && active && liveWindow.attached &&
        !browserPlacement.current.visible && !document.hidden && !("hidden" in liveWindowLayout(nativeStage.current, active));
      if (!lost) {
        if (lostTimer) window.clearTimeout(lostTimer);
        lostTimer = 0;
        setBrowserLost(false);
      } else if (!lostTimer) {
        lostTimer = window.setTimeout(() => { if (!disposed) setBrowserLost(true); }, BROWSER_LOST_GRACE_MS);
      }
    };
    const sync = async (checkStatus = false) => {
      if (disposed) return;
      if (pending) { dirty = true; return; }
      watchPlacement();
      const layout = liveWindowLayout(nativeStage.current, active);
      if (window.nextbrowser?.platform === "darwin") {
        const { visible, frame } = browserPlacement.current;
        setLiveWindowHole(liveWindow.attached && visible ? layout : null, frame);
      }
      const serialized = JSON.stringify(layout);
      const changed = liveWindow.attached && serialized !== lastLayout;
      if (!changed && !checkStatus) return;
      lastLayout = serialized;
      pending = true;
      try {
        const result = await invoke<LiveWindowSession | null>("live_window", {
          operation: changed ? "layout" : "status", id: liveWindow.id, layout,
        });
        if (!disposed && liveWindowRef.current === liveWindow) {
          if (!result) stop();
          else if (result.visible !== undefined) {
            const next = { visible: result.visible, frame: result.frame ?? null };
            if (JSON.stringify(next) !== JSON.stringify(browserPlacement.current)) {
              browserPlacement.current = next;
              dirty = true;
            }
          }
        }
      } catch {
        if (!disposed && liveWindowRef.current === liveWindow) {
          stop();
          setError(internalError("We couldn't display the native browser window.", "LIVE_WINDOW_LAYOUT_FAILED"));
          setState("error");
        }
      } finally {
        pending = false;
        if (dirty) { dirty = false; schedule(); }
      }
    };
    const schedule = () => {
      if (!disposed && !frame) frame = requestAnimationFrame(() => { frame = 0; void sync(); });
    };
    // macOS: the part of the panel the browser window really covers.
    // Only once it is placed: before that the panel would show the desktop.
    // The helper reports changes only, so the state outlives this effect.
    const stopFrame = window.nextbrowser?.on?.("live-window:frame", frame => {
      browserPlacement.current.frame = frame as LiveWindowFrame | null;
      void sync(true);
    });
    const stopVisible = window.nextbrowser?.on?.("live-window:visible", visible => {
      browserPlacement.current.visible = visible === true;
      watchPlacement();
      void sync(true);
    });
    const resize = new ResizeObserver(schedule);
    if (nativeStage.current) resize.observe(nativeStage.current);
    const mutation = new MutationObserver(schedule);
    mutation.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-modal"] });
    window.addEventListener("resize", schedule);
    watchPlacement();
    void sync(true);
    const timer = window.setInterval(() => void sync(true), 1000);
    return () => {
      disposed = true;
      if (lostTimer) window.clearTimeout(lostTimer);
      setBrowserLost(false);
      stopFrame?.();
      stopVisible?.();
      setLiveWindowHole(null);
      if (frame) cancelAnimationFrame(frame);
      clearInterval(timer);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", schedule);
    };
    // Native bounds follow DOM layout and the window owned by this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, liveWindow]);

  useEffect(() => {
    if (active) {
      if (inactiveTimerRef.current !== null) {
        window.clearTimeout(inactiveTimerRef.current);
        inactiveTimerRef.current = null;
      }
      return;
    }
    if (!remoteClientRef.current && !streamInfo && !headlessSession) return;
    inactiveTimerRef.current = window.setTimeout(() => {
      inactiveTimerRef.current = null;
      stop();
    }, LIVE_VIEW_BACKGROUND_TTL_MS);
    return () => {
      if (inactiveTimerRef.current !== null) {
        window.clearTimeout(inactiveTimerRef.current);
        inactiveTimerRef.current = null;
      }
    };
    // Only transitions out of a focused viewer should reset the grace period.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, headlessSession]);

  useEffect(() => {
    const closeWhenHidden = () => {
      if (!document.hidden) { setSuspended(false); return; }
      if (headlessSessionRef.current || headlessOpeningGenerationRef.current !== null) {
        autoStarted.current = "";
        setSuspended(true);
        stop();
      }
    };
    document.addEventListener("visibilitychange", closeWhenHidden);
    return () => document.removeEventListener("visibilitychange", closeWhenHidden);
    // This listener reads current ownership through refs so it can stay mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    releaseLiveWindow();
    streamGeneration.current += 1;
    const headless = headlessSessionRef.current;
    headlessSessionRef.current = null;
    if (headless) void invoke("headless_live", { operation: "close", id: headless.id }).catch(() => undefined);
    viewerWindowRef.current?.close();
    if (inactiveTimerRef.current !== null) window.clearTimeout(inactiveTimerRef.current);
    if (inputWarningTimerRef.current !== null) window.clearTimeout(inputWarningTimerRef.current);
    remoteClientRef.current?.close();
    releaseRemoteSession(activeRemoteSessionRef.current);
    activeRemoteSessionRef.current = null;
  }, []);

  useEffect(() => {
    const video = remoteVideoRef.current;
    if (!video || !remoteMediaStream) return;
    video.srcObject = remoteMediaStream;
    void video.play().catch(() => undefined);
  }, [remoteMediaStream, state, viewerWindow]);

  useEffect(() => {
    const headless = headlessSession;
    if (!headless) return;
    let disposed = false;
    let lastResize = "";
    const current = () => !disposed && headlessSessionRef.current === headless &&
      headless.generation === streamGeneration.current &&
      useStore.getState().activeWorkspaceId === headless.workspaceId && activeRef.current;
    const fail = (cause?: unknown) => {
      if (current()) failHeadlessSession(headless, cause);
    };
    const receive = (payload: unknown) => {
      if (!current()) return;
      const event = payload as HeadlessLiveEvent;
      if (!event || event.id !== headless.id) return;
      if (event.type === "error") {
        fail(new Error("The headless browser stream stopped."));
        return;
      }
      if (event.type === "tabs") {
        remoteTabsRef.current = event.tabs;
        setRemoteTabs(event.tabs);
        const pending = pendingRemoteTabRef.current;
        const requested = event.tabs.find(tab => tab.target_id === pending);
        if (pending && (!requested || requested.active)) {
          pendingRemoteTabRef.current = "";
          setPendingRemoteTab("");
        }
        return;
      }
      if (event.type !== "frame" || !Number.isFinite(event.sequence) || event.sequence < 0) return;
      if (event.sequence <= lastHeadlessFrameSequenceRef.current) return;
      lastHeadlessFrameSequenceRef.current = event.sequence;
      // ACK means displayed, not just received. A failed frame releases the viewer by closing it.
      const { width, height, sequence } = event;
      if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) || width * height > 16_777_216) return fail();
      const frameCurrent = () => current() && sequence === lastHeadlessFrameSequenceRef.current;
      const image = new Image();
      image.onload = () => {
        if (!frameCurrent()) return;
        try {
          const canvas = headlessCanvasRef.current;
          if (!canvas?.isConnected) return fail();
          const context = canvas.getContext("2d");
          if (!context) return fail();
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
          context.drawImage(image, 0, 0, width, height);
        } catch (error) {
          return fail(error);
        }
        const previous = displayedHeadlessFrameRef.current;
        if (previous?.targetId !== event.targetId) pointerDragRef.current = null;
        displayedHeadlessFrameRef.current = { sequence, targetId: event.targetId, width, height };
        void invoke("headless_live", { operation: "ack", id: headless.id, sequence }).catch(fail);
      };
      image.onerror = () => { if (frameCurrent()) fail(); };
      image.src = `data:image/jpeg;base64,${event.data}`;
    };
    let unsubscribe: (() => void) | undefined;
    try {
      // The main process holds its first frame until the initial size arrives.
      unsubscribe = window.nextbrowser?.on("headless-live:event", receive);
    } catch (error) {
      fail(error);
      return;
    }
    const resize = () => {
      if (!current()) return;
      const bounds = remoteEmbedRef.current?.getBoundingClientRect();
      if (!bounds) return;
      const width = Math.round(bounds.width);
      const height = Math.round(bounds.height);
      if (width <= 0 || height <= 0) return;
      const serialized = `${width}x${height}`;
      if (serialized === lastResize) return;
      const first = !lastResize;
      lastResize = serialized;
      const request = useStore.getState().liveSession;
      const pinned = first && request?.pinnedSite?.runtime === "clawbrowser" &&
        request.workspaceId === headless.workspaceId && request.key === requestedKey;
      void invoke("headless_live", {
        operation: "resize", id: headless.id, width, height, ...(pinned ? { skipInitialHome: true } : {}),
      }).then(() => {
        if (!first || !current()) return;
        setBrowserControls(true);
        setState("live");
      }).catch(fail);
    };
    const observer = new ResizeObserver(resize);
    if (remoteEmbedRef.current) observer.observe(remoteEmbedRef.current);
    resize();
    return () => {
      disposed = true;
      observer.disconnect();
      unsubscribe?.();
    };
    // The bridge stream belongs to this verified headless session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headlessSession?.id]);

  const releasePointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = pointerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = pointForEvent(event.nativeEvent);
    // A quick drag may reach pointerup without an intermediate pointermove.
    // Apply its final position while the button is still held, before release.
    if (point.x !== drag.x || point.y !== drag.y) {
      sendLiveInput({
        type: "mouse",
        payload: { event: "mouseMoved", x: point.x, y: point.y, button: drag.button, buttons: drag.buttons, modifiers: modifierBits(event.nativeEvent) },
      });
    }
    sendLiveInput({
      type: "mouse",
      payload: { event: "mouseReleased", x: point.x, y: point.y, button: drag.button, buttons: 0, clickCount: drag.clickCount, modifiers: modifierBits(event.nativeEvent) },
    });
    pointerDragRef.current = null;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button < 0) return;
    keyboardSinkRef.current?.focus({ preventScroll: true });
    const point = pointForEvent(event.nativeEvent);
    const button = buttonName(event.button);
    const buttons = event.buttons || 1;
    const click = nextLiveClick(lastClickRef.current, { time: event.timeStamp, x: event.clientX, y: event.clientY, button });
    lastClickRef.current = click;
    sendLiveInput({
      type: "mouse",
      payload: { event: "mousePressed", x: point.x, y: point.y, button, buttons, clickCount: click.count, modifiers: modifierBits(event.nativeEvent) },
    });
    pointerDragRef.current = { pointerId: event.pointerId, button, buttons, x: point.x, y: point.y, clickCount: click.count };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = pointerDragRef.current;
    if (!drag) {
      // Hover without a button held, throttled, so menus and hover states react.
      if (event.pointerType !== "mouse" || event.timeStamp - lastHoverSentRef.current < LIVE_HOVER_INTERVAL_MS) return;
      lastHoverSentRef.current = event.timeStamp;
      const point = pointForEvent(event.nativeEvent);
      sendLiveInput({
        type: "mouse",
        payload: { event: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0, modifiers: modifierBits(event.nativeEvent) },
      });
      return;
    }
    if (drag.pointerId !== event.pointerId) return;
    const point = pointForEvent(event.nativeEvent);
    drag.x = point.x;
    drag.y = point.y;
    sendLiveInput({
      type: "mouse",
      payload: { event: "mouseMoved", x: point.x, y: point.y, button: drag.button, buttons: event.buttons || drag.buttons, modifiers: modifierBits(event.nativeEvent) },
    });
    event.preventDefault();
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    releasePointer(event);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    event.preventDefault();
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    releasePointer(event);
  };

  useEffect(() => {
    const embed = remoteEmbedRef.current;
    if (!embed || (!nativeViewer && !headlessSession)) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const pixelsPerUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? embed.clientHeight : 1;
      const wheel = {
        ...pointForEvent(event),
        deltaX: event.deltaX * pixelsPerUnit,
        deltaY: event.deltaY * pixelsPerUnit,
        modifiers: modifierBits(event),
      };
      if (headlessSessionRef.current) sendLiveInput({ type: "wheel", payload: wheel });
      else remoteClientRef.current?.scroll(wheel);
    };
    embed.addEventListener("wheel", onWheel, { passive: false });
    return () => embed.removeEventListener("wheel", onWheel);
    // Input coordinates depend on the latest remote viewport and rendered video.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeViewer, headlessSession?.id, state, viewerWindow, mediaStats]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target === keyboardSinkRef.current && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "v") {
      // Let the local textarea receive the clipboard, then forward its input
      // as text. A remote Cmd/Ctrl+V has no access to the local clipboard.
      return;
    }
    if (!shouldSendKeyEvent(event.nativeEvent)) {
      // The focused textarea receives native input/composition/paste events.
      // Sending keydown too would type every ordinary character twice.
      if (event.target !== keyboardSinkRef.current && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        sendLiveInput({ type: "text", payload: { text: event.key } });
        event.preventDefault();
      }
      return;
    }
    sendLiveInput({
      type: "key",
      payload: {
        event: event.type,
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        repeat: event.repeat,
      },
    });
    event.preventDefault();
  };

  const flushKeyboardText = () => {
    const sink = keyboardSinkRef.current;
    if (!sink || !sink.value) return;
    sendLiveInput({ type: "text", payload: { text: sink.value } });
    sink.value = "";
  };

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!shouldSendKeyEvent(event.nativeEvent)) return;
    sendLiveInput({
      type: "key",
      payload: {
        event: event.type,
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        repeat: event.repeat,
      },
    });
    event.preventDefault();
  };

  const stage = <>
    {(nativeViewer || headlessSession) && !mobileViewer && state !== "error" && <LiveBrowserToolbar key={streamInfo?.id || headlessSession?.id}
      tabs={remoteTabs} currentURL={remoteTabs.find(tab => tab.active)?.url || streamInfo?.target?.url || ""} canNavigate={browserControls}
      busy={browserAction !== undefined || !!pendingRemoteTab || (!!headlessSession && !browserControls)}
      onSelect={selectRemoteTab} onAction={runBrowserAction} />}
    <div ref={nativeStage} className="live-stage remote-live-stage">
        {liveWindow && !liveWindow.attached && <div className="live-empty-panel">
          <strong>{translate("The browser is in a separate window")}</strong>
          <button className="btn-bordered-prominent" onClick={() => void changeLiveWindow("embed")}>{translate("Return to Nextbrowser")}</button>
        </div>}
        {liveWindow?.attached && browserLost && <div className="live-empty-panel" role="status">
          <strong>{translate("Couldn't show the browser")}</strong>
          <button className="btn-bordered-prominent" disabled={recovering} onClick={() => void recoverLiveWindow()}>{translate("Show again")}</button>
        </div>}
        {state === "needs-download" && chosenTarget && chosenTarget.runtime !== "multilogin" && (
          <div className="live-empty-panel">
            <Icon name="arrow.down.circle.fill" size={32} className="muted" />
            <strong>{translate("Download")} {runtimeNames[chosenTarget.runtime]} {translate("to use Processes")}</strong>
            <p className="muted">{translate("The selected profile needs this browser.")}</p>
            <button className="primary live-stream-btn" onClick={() => void launchAndStream(launchTarget, true)}>{translate("Download & start")}</button>
          </div>
        )}
        {state === "needs-permission" && (
          <div className="live-empty-panel">
            <Icon name="lock.fill" size={32} className="muted" />
            <strong>{translate("Allow Nextbrowser to place the browser window")}</strong>
            <p className="muted">{translate("macOS asks for Accessibility access before Nextbrowser can keep the browser inside Processes. Turn on Nextbrowser in Privacy & Security → Accessibility, then try again.")}</p>
            <div className="live-controls-actions">
              <button className="btn-bordered" onClick={() => void invoke("live_window_permission", { request: true })}>
                {translate("Open Accessibility settings")}
              </button>
              <button className="primary live-stream-btn" onClick={() => void launchAndStream()}>{translate("Try again")}</button>
            </div>
          </div>
        )}
        {state === "needs-native-restart" && (
          <div className="live-empty-panel">
            <strong>{chosenTarget && isHeadlessLiveTarget(chosenTarget) ? translate("The browser is in a separate window") : translate("Processes needs a browser window")}</strong>
            <p className="muted">{translate("Restart this profile to open its window inside Nextbrowser.")}</p>
            <button className="primary live-stream-btn" onClick={() => void restartInNativeWindow()}>{translate("Restart in Processes")}</button>
          </div>
        )}
        {state === "connecting" && !streamInfo && (
          <div className="live-empty-panel" role="status">
            <Spinner size={18} />
            <strong>{translate("Starting live view...")}</strong>
            <p className="muted small">{translate("Connecting to the selected browser profile.")}</p>
          </div>
        )}
        {state === "error" && (
          <div className="live-error live-empty-panel">
            <Icon name="exclamationmark.triangle.fill" size={32} className="warn" />
            <p>
              <UserFacingError
                message={error || connectFailure}
                surface="live_view"
              />
            </p>
            <button className="primary live-stream-btn" disabled={!launchTarget} onClick={() => { stop(); void launchAndStream(); }}>
              <Icon name="play.fill" size={12} />{translate("Retry connection")}</button>
          </div>
        )}
        {state === "idle" && !streamInfo && (
          <div className="live-empty-panel">
            <Icon name="video.fill" size={34} className="muted" />
            <strong>{launchTarget ? translate("Browser view is off") : translate("No browser profile selected")}</strong>
            <p className="muted">
              {launchTarget ? translate("Resume the browser in Processes.") : translate("Right-click the Processes tab to choose a profile.")}
            </p>
            {launchTarget && <button
              className="btn-bordered-prominent live-stream-btn"
              onClick={() => void launchAndStream()}
            >
              <Icon name="play.fill" size={12} />{translate("Resume browser")}</button>}
          </div>
        )}
        {(headlessSession || (streamInfo && nativeViewer)) && state !== "error" && (
          <div
            ref={remoteEmbedRef}
            className="remote-live-embed"
            aria-busy={headlessSession && state === "connecting" ? true : undefined}
            tabIndex={0}
            onPointerCancel={handlePointerCancel}
            onLostPointerCapture={handlePointerCancel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onDragStart={(event) => event.preventDefault()}
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
          >
            {headlessSession
              ? <canvas ref={headlessCanvasRef} className="headless-live-canvas" aria-hidden="true" />
              : <video ref={remoteVideoRef} className="remote-live-video" autoPlay muted playsInline draggable={false} />}
            <textarea
              ref={keyboardSinkRef}
              className="remote-live-keyboard-sink"
              aria-label={translate("Type in remote browser")}
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              onInput={(event) => { if (!(event.nativeEvent as InputEvent).isComposing) flushKeyboardText(); }}
              onCompositionEnd={flushKeyboardText}
            />
          </div>
        )}
        {streamInfo && state !== "error" && !nativeViewer && streamUrl && (
          <webview
            className="remote-live-webview"
            src={streamUrl}
          />
        )}
      </div>
  </>;

  const canDetach = (!!streamInfo || !!liveWindow) && state === "live";
  return (
    <div className="live" data-native-window={liveWindow?.attached || undefined}>
      {viewerWindow ? <>
        <div className="live-stage remote-live-stage">
          <div className="live-empty-panel">
            <strong>{translate("The browser is in a separate window")}</strong>
            <button className="btn-bordered-prominent" onClick={closeViewerWindow}>{translate("Return to Nextbrowser")}</button>
          </div>
        </div>
        {createPortal(<div className="live live-detached">
          {stage}
          <IconButton label={translate("Return to Nextbrowser")} text={translate("Return to Nextbrowser")} hint="" className="live-return-button" onClick={closeViewerWindow}>
            <Icon name="xmark" size={16} />
          </IconButton>
          {inputWarning && <div className="live-input-warning" role="status">{inputWarning}</div>}
        </div>, viewerWindow.document.body)}
      </> : <>
        {stage}
        {inputWarning && <div className="live-input-warning" role="status">{inputWarning}</div>}
      </>}
      {active && <LiveControls anchor={controlsAnchor} onClose={onControlsClose}>
        {controlsAccessory}
        <IconButton appearance="plain" label={translate("All Processes")} text={translate("Processes")} onClick={onOverview}><Glyph name="activity" size={14} /></IconButton>
        <div className="live-controls">
          <Select label={translate("Browser profile")} value={launchTarget} onChange={switchProfile}
            options={profileOptions.map(profile => ({
              value: profile.key,
              label: profile.target.runtime === "multilogin" ? `${profile.label} · ${liveRuntimeLabel(profile.target)}` : profile.label,
            }))} />
          <span className={`live-pill live-status-${state}`}>{state === "needs-download" ? translate("Download required") : state === "needs-permission" ? translate("Permission required") : state === "idle" ? translate("Off") : state}</span>
        </div>
        {(canDetach || state === "connecting" || !!headlessSession) && <div className="live-controls-actions">
          {canDetach && <button className="btn-bordered" type="button" onClick={liveWindow
            ? () => void changeLiveWindow(liveWindow.attached ? "detach" : "embed")
            : viewerWindow ? closeViewerWindow : openViewerWindow}>
            <Icon name="arrow.up.forward.app" size={14} /> {viewerWindow || liveWindow?.attached === false ? translate("Return to Nextbrowser") : translate("Open in separate window")}
          </button>}
          {(state === "live" || state === "connecting") && <button type="button" className="btn-bordered" onClick={stop}>
            <Icon name="stop.fill" size={14} /> {translate("Stop")}</button>}
        </div>}
      </LiveControls>}
    </div>
  );
}
