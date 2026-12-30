import { translate } from "../shared/lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefCallback } from "react";
import { DEFAULT_LIVE_SHARE, dockFrames, dockPanel, dockTarget, isChatPanel, isSessionPanel, dropAt, isMiniPanel, limitSplit, liveShare, liveShareKey, liveSplit, miniPanel, panelIds, readLiveShare, resizeDock, withLiveShare, type Divider, type Dock, type Edge, type LiveDevice, type LivePanel, type Rect } from "../lib/liveDock";
import { settingsStorage } from "../lib/settingsStorage";
import { X } from "lucide-react";
import { useStore } from "../store";
import type { useSessionDock } from "../lib/sessionDock";
import type { LiveSessionOption } from "../lib/liveSessions";
import { chatLiveSession, EDIT_LIVE_PROFILE_EVENT } from "../lib/profileNavigation";
import { sessionName } from "../lib/sessionTitle";
import { TabContextMenu, type TabMenuAnchor } from "./TabContextMenu";
import type { AppInfo } from "../lib/miniAppLibrary";
import { OpenGuest } from "./MiniAppGuest";
import { MiniAppIcon } from "./MiniAppIcon";
import { NewTabMenu } from "./SessionMiniApps";
import { useProjectsPinned } from "../lib/projectsPinned";
import { glassSurfaceClassName, Glyph, IconButton, Tooltip } from "../shared/ui";
import { EditableTitle } from "./SessionTitle";
import "./liveDock.css";

type Drop = NonNullable<ReturnType<typeof dropAt>>;
type Gesture = { id: number; capture: HTMLElement; x: number; y: number } & (
  { kind: "panel"; panel: LivePanel; moved: boolean } | { kind: "size"; divider: Divider }
);
const builtInNames = { live: "Processes", projects: "Projects" };
const rectStyle = ({ left, top, width, height }: Rect): CSSProperties => ({ left, top, width, height });

export function ChatLiveWorkspace({ visible, live, browserOpen, onToggle, liveSessions, onOpenBrowser, projectsRef, chat, children, dock, apps, owner, onGuestReady, onLiveMenu, liveKey, automation }: {
  visible: boolean; live: boolean; browserOpen: boolean; onToggle: () => void; automation: boolean;
  liveSessions: LiveSessionOption[]; onOpenBrowser: (key?: string) => void;
  dock: ReturnType<typeof useSessionDock>; projectsRef: RefCallback<HTMLDivElement>;
  chat: (id: string | undefined, active: boolean) => ReactNode; children: ReactNode;
  apps: readonly (AppInfo & { generation: string })[]; owner?: string;
  onGuestReady?: (id: string) => void;
  /** Opens the process menu at the Processes tab, or closes it with null. */
  liveKey?: string;
  onLiveMenu?: (anchor: HTMLElement | null) => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [heights, setHeights] = useState<Record<string, number>>({});
  const { layout, focus, setLayout, sessions, active } = dock;
  const [menu, setMenu] = useState<TabMenuAnchor>();
  const [projectsClosed, setProjectsClosed] = useState(true);
  const [hoverEdge, setHoverEdge] = useState<Edge>();
  const appByPanel = new Map(apps.map(app => [miniPanel(app.id), app]));
  const opened = panelIds(layout).filter(isMiniPanel).filter(panel => appByPanel.has(panel));
  const currentProfile = liveSessions.find(item => item.key === liveKey);
  const device: LiveDevice = currentProfile?.target.runtime === "multilogin" && currentProfile.target.selection.kind === "mobile" ? "phone" : "browser";
  // A phone and a browser each keep their own Live width: switching between them
  // saves the width being left and restores the one for the device opened.
  const shownDevice = useRef<LiveDevice>();
  useEffect(() => {
    if (!currentProfile) return;
    const before = shownDevice.current;
    shownDevice.current = device;
    if (before === device) return;
    const current = liveShare(layout);
    if (before && current !== undefined) settingsStorage.setItem(liveShareKey(before), String(current));
    // Browsers keep today's layout until a width is saved for them; a phone starts narrow.
    const wanted = readLiveShare(settingsStorage.getItem(liveShareKey(device)))
      ?? (device === "phone" || before ? DEFAULT_LIVE_SHARE[device] : undefined);
    if (wanted !== undefined && wanted !== current) setLayout(withLiveShare(layout, wanted));
    // Only a change of device applies a width; resizing saves it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device, currentProfile?.key]);
  /** Applies a resize and remembers it for the current device when it moved the Live split. */
  const commitSize = (next: Dock, path: string) => {
    setLayout(next);
    const share = liveSplit(next)?.path === path ? liveShare(next) : undefined;
    if (currentProfile && share !== undefined) settingsStorage.setItem(liveShareKey(device), String(share));
  };
  const name = (panel: LivePanel) => {
    if (isMiniPanel(panel)) return appByPanel.get(panel)?.name ?? panel.slice(5);
    if (panel === "live" && currentProfile) return currentProfile.label;
    if (!isChatPanel(panel)) return translate(builtInNames[panel]);
    if (automation) return translate("Automation");
    const session = sessions.get(panel);
    return session ? sessionName(session) : translate("New session");
  };
  const [resizing, setResizing] = useState<Dock>();
  const [dragging, setDragging] = useState<LivePanel>();
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
  const [drop, setDrop] = useState<Drop>();
  const gesture = useRef<Gesture>();
  const suppressClick = useRef(false);

  const projectsPinned = useProjectsPinned();
  const available = (tab: LivePanel) => {
    if (isMiniPanel(tab)) return appByPanel.has(tab);
    if (tab === "projects") return !projectsClosed;
    if (tab === "chat") return automation || !dock.mainClosed;
    return !(automation && isSessionPanel(tab));
  };
  const { groups, dividers } = dockFrames(resizing ?? layout, bounds, browserOpen, focus, projectsPinned || !live, available);
  const membership = groups.map(group => group.tabs.join("|")).join("/");
  useLayoutEffect(() => {
    const workspace = area.current;
    if (!visible || !workspace) return;
    const bars = Array.from(workspace.querySelectorAll<HTMLElement>(".live-side-toolbar"));
    const measure = () => {
      const width = workspace.clientWidth, height = workspace.clientHeight;
      setBounds(prev => prev.width === width && prev.height === height ? prev : { left: 0, top: 0, width, height });
      const measured = Object.fromEntries(bars.map(bar => [bar.dataset.group!, bar.offsetHeight]));
      setHeights(prev => Object.keys(prev).length === bars.length && bars.every(bar => prev[bar.dataset.group!] === bar.offsetHeight) ? prev : measured);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    bars.forEach(bar => observer.observe(bar));
    return () => observer.disconnect();
  }, [visible, membership]);
  const selected = groups.map(g => g.selected).join("|");
  useLayoutEffect(() => {
    if (!visible) return;
    area.current?.querySelectorAll<HTMLElement>('.live-workspace-tabs [aria-selected="true"]').forEach(tab => {
      tab.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }, [selected, visible, membership]);
  function dismissMenu() { setMenu(undefined); setHoverEdge(undefined); }
  useEffect(dismissMenu, [visible, membership, liveKey, sessions.get("chat")?.id]);
  const groupOf = (panel: LivePanel) => groups.find(group => group.selected === panel);
  const shownBrowser = Boolean(groupOf("live"));
  function contentStyle(panel: LivePanel) {
    const group = groupOf(panel);
    if (!group) return;
    const inset = heights[group.tabs.join("|")] ?? 0;
    return rectStyle({ ...group, top: group.top + inset, height: Math.max(0, group.height - inset) });
  }

  function activate(panel: LivePanel) {
    if (automation && panel === "chat") { dock.focusPanel("chat"); return; }
    const session = sessions.get(panel);
    const store = useStore.getState();
    if (session && session.id !== store.activeConversation()?.id) store.selectConversation(session.id);
    dock.focusPanel(panel);
  }
  function openSession(id: string) {
    dismissMenu();
    const state = useStore.getState();
    if (automation) state.setTab("chat");
    if (state.activeConversation()?.id === id) dock.showChat(id);
    else state.selectConversation(id);
  }
  function newSession(target: LivePanel) {
    const store = useStore.getState();
    const source = automation ? sessions.get(active) : sessions.get(target);
    const id = source ? store.createProjectSession(source.id) : store.newChat();
    if (id) dock.addSession(id, target);
  }
  function closeTab(panel: LivePanel) {
    dismissMenu();
    if (isMiniPanel(panel)) return dock.remove([panel]);
    if (panel === "live") return onToggle();
    if (panel === "projects") return setProjectsClosed(true);
    if (automation) {
      useStore.getState().setTab("chat");
      return dock.showChat();
    }
    const siblings = groups.find(g => g.tabs.includes(panel))?.tabs ?? [];
    const index = siblings.indexOf(panel);
    const neighbors = [...siblings.slice(index + 1), ...siblings.slice(0, index).reverse()];
    const next = [...neighbors, ...focus, ...panelIds(layout)].find(t =>
      isChatPanel(t) && t !== panel && available(t) && sessions.has(t));
    dock.closeSession(panel);
    if (active === panel) {
      const session = sessions.get(next ?? "chat");
      if (session && session.id !== sessions.get(panel)?.id) useStore.getState().selectConversation(session.id);
    }
  }
  function openProcesses(target: LivePanel) {
    const state = useStore.getState();
    const source = sessions.get(!automation && isChatPanel(target) ? target : active);
    const session = chatLiveSession(liveSessions, source, state.profileChatOwners, state.selectedProfile);
    if (source && session && session.target.runtime !== "multilogin") {
      state.rememberConversationProfile(source.id, session.target.profile || "__default", session.target.runtime);
    }
    onOpenBrowser(session?.key);
  }
  function pickers() {
    return {
      sessions: { options: Array.from(sessions.values(), item => ({ value: item.id, label: sessionName(item) })), choose: openSession },
      processes: { options: liveSessions.map(item => ({ value: item.key, label: item.label })),
        choose: (key: string) => { dismissMenu(); onOpenBrowser(key); } },
    };
  }
  function newTab(target: LivePanel) {
    if (!visible) return null;
    const restore = () => {
      if (active !== "chat") activate("chat");
      else dock.showChat();
    };
    return <NewTabMenu {...pickers()} onSession={() => newSession(target)} automation={automation}
      onRestore={dock.mainClosed && !automation ? { name: name("chat"), open: restore } : undefined}
      onProjects={live && projectsClosed && !projectsPinned ? () => { setProjectsClosed(false); activate("projects"); } : undefined}
      onProcesses={!browserOpen ? () => openProcesses(target) : undefined}
      onAutomation={!automation ? () => { dock.focusPanel("chat"); useStore.getState().setTab("automation"); } : undefined} />;
  }
  function place(panel: LivePanel, dest: Drop) {
    dismissMenu();
    if (dest.target === "chat" && dock.mainClosed) dock.showChat();
    onLiveMenu?.(null);
    setLayout(dockPanel(layout, panel, dest.target, dest.edge));
    if (!browserOpen && (panel === "live" || dest.target === "live")) {
      if (live) onToggle();
      else useStore.getState().openLiveSession();
    }
    activate(panel);
  }
  function destination(panel: LivePanel, edge: Edge): Drop | undefined {
    const target = dockTarget(groups, panel, edge === "center") ??
      (edge !== "center" && panel !== "live" && !browserOpen ? "live" :
        edge !== "center" && panel !== "chat" && dock.mainClosed ? "chat" : undefined);
    return target && { target, edge };
  }
  function cancel() {
    const current = gesture.current;
    gesture.current = undefined;
    if (current?.capture.hasPointerCapture(current.id)) current.capture.releasePointerCapture(current.id);
    setDragging(undefined);
    setDrop(undefined);
    setResizing(undefined);
  }
  useEffect(() => {
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && gesture.current) { event.preventDefault(); cancel(); }
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => { window.removeEventListener("keydown", escape, true); window.removeEventListener("blur", cancel); };
  }, []);
  useEffect(() => { if (!visible) cancel(); }, [visible]);

  function point(event: PointerEvent) {
    const box = area.current!.getBoundingClientRect();
    return { x: (event.clientX - box.left) * bounds.width / (box.width || 1),
      y: (event.clientY - box.top) * bounds.height / (box.height || 1) };
  }
  function begin(event: PointerEvent<HTMLElement>, panel: LivePanel | Divider) {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return;
    const capture = event.currentTarget;
    capture.setPointerCapture(event.pointerId);
    const start = { id: event.pointerId, capture, ...point(event) };
    if (typeof panel === "string") gesture.current = { ...start, kind: "panel", panel, moved: false };
    else {
      event.preventDefault();
      capture.focus();
      gesture.current = { ...start, kind: "size", divider: panel };
      setResizing(layout);
    }
  }
  function move(event: PointerEvent<HTMLDivElement>, finish = false) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    const { x, y } = point(event);
    if (start.kind === "size") {
      const { axis, path, percent, span } = start.divider;
      const delta = axis === "x" ? x - start.x : y - start.y;
      const next = resizeDock(layout, path, percent + 100 * delta / Math.max(1, span));
      if (finish) commitSize(next, path); else setResizing(next);
    } else if (start.moved || Math.hypot(x - start.x, y - start.y) >= 5) {
      start.moved = true;
      suppressClick.current = true;
      const dest = dropAt(groups, start.panel, x, y);
      if (dest) {
        const targetGroup = groups.find(group => group.tabs.includes(dest.target));
        const bar = Array.from(area.current!.querySelectorAll<HTMLElement>(".live-side-toolbar"))
          .find(bar => bar.dataset.group === targetGroup?.tabs.join("|"));
        const overToolbar = Array.from(bar?.children ?? []).some(element => {
          const box = element.getBoundingClientRect();
          return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
        });
        if (overToolbar) dest.edge = "center";
      }
      if (finish && dest) place(start.panel, dest);
      else { setDragging(start.panel); setPointer({ x, y }); setDrop(dest); }
    }
    if (finish) cancel();
  }
  function dockShortcut(event: KeyboardEvent, panel: LivePanel) {
    if (!event.altKey || !event.shiftKey) return false;
    const edge = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom", Enter: "center" } as Record<string, Edge>)[event.key];
    const dest = edge && destination(panel, edge);
    if (!dest) return false;
    event.preventDefault();
    place(panel, dest);
    requestAnimationFrame(() => document.getElementById("live-tab-" + panel)?.focus());
    return true;
  }
  const moving = dragging ?? menu?.panel;
  const menuChat = menu && sessions.get(menu.panel);
  const menuProfile = menu?.panel === "live" ? currentProfile : menuChat && liveSessions.find(item =>
    item.target.runtime !== "multilogin" && item.target.profile && menuChat.profileNames?.includes(item.target.profile));
  const editableProfile = menuProfile && menuProfile.target.runtime !== "multilogin" ? menuProfile.target.profile : undefined;
  const dest = drop ?? (menu && hoverEdge && destination(menu.panel, hoverEdge));
  const preview = moving && dest ? dockFrames(dockPanel(layout, moving, dest.target, dest.edge), bounds,
    browserOpen || moving === "live" || dest.target === "live", [moving, ...focus], projectsPinned || !live,
    tab => tab === dest.target || available(tab))
    .groups.find(group => group.selected === moving) : undefined;
  return <div ref={area} className="chat-live-workspace" hidden={!visible} data-live
    data-dock-dragging={dragging} data-dock-resizing={resizing ? true : undefined}
    onPointerDownCapture={() => { suppressClick.current = false; }} onPointerMove={event => move(event)}
    onPointerUp={event => move(event, true)} onPointerCancel={cancel}
    onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) cancel(); }}
    onClickCapture={event => {
      if (event.detail && suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false; }
    }}>
    <section id="live-browser-pane" aria-label={translate("Live browser")} className="live-browser-pane" style={contentStyle("live")} hidden={!live || !shownBrowser}>{children}</section>
    {dividers.map(divider => {
      const vertical = divider.axis === "x";
      return <div key={divider.path} role="separator" aria-label={divider.path || !live ? translate("Resize workspace panels") : translate("Resize Live browser")}
        aria-orientation={vertical ? "vertical" : "horizontal"} aria-valuemin={20} aria-valuemax={80}
        aria-valuenow={divider.percent} aria-valuetext={divider.percent + "%"} style={rectStyle(divider)}
        tabIndex={0} className="live-splitter" data-resizing={resizing && gesture.current?.kind === "size" && gesture.current.divider.path === divider.path || undefined}
        onPointerDown={event => begin(event, divider)}
        onKeyDown={event => {
          const less = vertical ? "ArrowLeft" : "ArrowUp", more = vertical ? "ArrowRight" : "ArrowDown";
          if (![less, more, "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? 20 : event.key === "End" ? 80 : limitSplit(divider.percent + (event.key === less ? -2 : 2));
          commitSize(resizeDock(layout, divider.path, next), divider.path);
        }} />;
    })}
    <div className="live-side-pane">
      {groups.length === 0 && <div className="empty-tab-workspace">
        <div className={glassSurfaceClassName + " live-workspace-pill"}>{newTab("chat")}</div>
        <button type="button" className={glassSurfaceClassName + " empty-tab-projects"}
          onClick={() => window.dispatchEvent(new CustomEvent("nextbrowser:open-projects"))}>
          <Glyph name="folder" size={15} />{translate("Open Projects")}
        </button>
      </div>}
      {groups.map(group => <header key={group.tabs.join("|")} data-group={group.tabs.join("|")} className="live-side-toolbar" style={{ left: group.left, top: group.top, width: group.width }}>
        <div className={glassSurfaceClassName + " live-workspace-pill"}>
          <div className="live-workspace-tabs" role="tablist" aria-label={group.tabs.map(name).join(" / ")}
            onWheel={e => { if (!e.deltaX && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) e.currentTarget.scrollLeft += e.deltaY; }}>
            {group.tabs.map((tab, i) => {
              const session = automation ? undefined : sessions.get(tab);
              const openMenu = (anchor: HTMLElement, x?: number) => {
                cancel(); onLiveMenu?.(null); setHoverEdge(undefined);
                const box = anchor.getBoundingClientRect();
                setMenu({ panel: tab, x: x || box.left, y: box.bottom + 7 });
              };
              const chosen = group.selected === tab;
              return <div className="live-tab-entry" key={tab} data-selected={chosen || undefined} role="presentation"
                onContextMenu={event => {
                  if ((event.target as HTMLElement).closest(".session-name-form")) return;
                  event.preventDefault();
                  openMenu(event.currentTarget, event.clientX);
                }}>
                <Tooltip content={translate("Drag %1 to move panel. Right-click for options.", name(tab))}>
                  <button type="button" role="tab" id={"live-tab-" + tab} aria-controls={tab === "live" ? "live-browser-pane" : "live-side-" + tab}
                    data-lifted={dragging === tab || undefined} aria-selected={chosen} tabIndex={chosen ? 0 : -1}
                    onClick={() => activate(tab)} aria-haspopup="menu"
                    onPointerDown={event => { if (event.button === 0) onLiveMenu?.(null); begin(event, tab); }}
                    onKeyDown={event => {
                      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                        event.preventDefault(); openMenu(event.currentTarget); return;
                      }
                      if (dockShortcut(event, tab) || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                      event.preventDefault();
                      const tabs = group.tabs;
                      const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs[tabs.length - 1]
                        : tabs[(i + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
                      activate(next);
                      document.getElementById("live-tab-" + next)?.focus();
                    }}>{tab === "live" && <Glyph name="activity" size={14} />}{isMiniPanel(tab) && <MiniAppIcon app={appByPanel.get(tab)!} />}<span>{name(tab)}</span></button>
                </Tooltip>
                {chosen && session && <EditableTitle compact key={session.id} id={session.id} name={name(tab)} />}
                {chosen && <IconButton className="live-tab-close" label={translate("Close %1", name(tab))}
                  hint={translate("Close tab")} appearance="plain" size="small" onClick={() => closeTab(tab)}>
                  <X aria-hidden="true" size={11} strokeWidth={2.3} />
                </IconButton>}
              </div>;
            })}
          </div>
          {newTab(group.selected)}
        </div>
      </header>)}
      {panelIds(layout).filter(isChatPanel).map(panel => {
        const current = automation ? panel === "chat" : panel === active;
        const shown = !!groupOf(panel);
        if (!current && !shown) return null;
        const id = sessions.get(panel)?.id;
        const select = () => { if (!automation && id && useStore.getState().activeConversation()?.id !== id) activate(panel); };
        return <div key={id ?? panel} id={"live-side-" + panel} className="live-side-chat" role="tabpanel"
          style={contentStyle(panel)} aria-labelledby={"live-tab-" + panel} hidden={!shown}
          onPointerDownCapture={select} onFocusCapture={select}>{chat(id, current)}</div>;
      })}
      {live && <div ref={projectsRef} id="live-side-projects" className={glassSurfaceClassName + " projects-dock live-side-projects"}
        style={contentStyle("projects")} role="tabpanel" aria-labelledby="live-tab-projects" hidden={!groupOf("projects")} />}
    </div>
    {visible && owner && opened.map(panel => {
      const app = appByPanel.get(panel)!;
      const selected = !!groupOf(panel);
      return <section key={owner + "/" + app.generation} className="live-mini-pane" id={"live-side-" + panel}
        role="tabpanel" aria-labelledby={"live-tab-" + panel} style={contentStyle(panel)} hidden={!selected}>
        <OpenGuest owner={owner} id={app.id} name={app.name} onReady={selected ? onGuestReady : undefined} />
      </section>;
    })}
    {menu && <TabContextMenu anchor={menu} name={name(menu.panel)} group={!!destination(menu.panel, "center")}
      {...pickers()}
      settings={editableProfile && editableProfile !== "__default" ? () => {
        dismissMenu(); window.dispatchEvent(new CustomEvent(EDIT_LIVE_PROFILE_EVENT, { detail: editableProfile }));
      } : undefined}
      controls={menu.panel === "live" && onLiveMenu ? () => {
        dismissMenu(); dock.focusPanel("live"); onLiveMenu(document.getElementById("live-tab-live"));
      } : undefined}
      dismiss={dismissMenu} onPreview={setHoverEdge}
      onCloseTab={() => closeTab(menu.panel)}
      onPlace={edge => { const target = destination(menu.panel, edge); if (target) place(menu.panel, target); }} />}
    {menu && preview && <div className="live-dock-preview menu-preview" aria-hidden="true" style={rectStyle(preview)} />}
    {dragging && <div className="live-dock-shield" aria-hidden="true">
      <span className={glassSurfaceClassName + " live-dock-chip"} style={{ left: pointer.x, top: pointer.y }}>{name(dragging)}</span>
      {preview && drop && <div className="live-dock-preview" style={rectStyle(preview)}>
        <span>{drop.edge === "center" ? translate("Group %1 with %2", name(dragging), name(drop.target)) : translate("Move %1 %2", name(dragging), drop.edge)}</span>
      </div>}
    </div>}
  </div>;
}
