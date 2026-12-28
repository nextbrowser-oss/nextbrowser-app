import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Conversation } from "../types";
import { projectRoot } from "./projectTree";
import { dockFocusKey, dockKey, dockPanel, isMiniPanel, isSessionPanel, miniPanel, panelIds, readDock, readDockFocus, sessionPanel, without, type Dock, type Edge, type LivePanel } from "./liveDock";
import { settingsStorage } from "./settingsStorage";

type Layout = { layout: Dock; focus: LivePanel[] };
const listeners = new Set<() => void>();
function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
function focusPanel(state: Layout, id: LivePanel): Layout {
  return { ...state, focus: [id, ...state.focus.filter(panel => panel !== id)] };
}

export function openDockApp(state: Layout, id: string, edge?: Edge, chat: LivePanel = "chat"): Layout {
  const panel = miniPanel(id);
  if (!isMiniPanel(panel)) throw Error("Invalid mini app ID.");
  const panels = panelIds(state.layout);
  if (!edge && panels.includes(panel)) return focusPanel(state, panel);
  const adjacent = state.focus.find(p => isMiniPanel(p) && panels.includes(p));
  const target = !edge && adjacent ? adjacent : chat;
  return focusPanel({ ...state, layout: dockPanel(state.layout, panel, target, edge ?? (adjacent ? "center" : "right")) }, panel);
}

export function removeDockApps(state: Layout, ids: LivePanel[]): Layout {
  return removeTabs(state, ids.filter(isMiniPanel));
}

export function projectSessions(conversations: Conversation[], conversation?: string) {
  const selected = conversations.find(item => item.id === conversation);
  const root = selected && projectRoot(selected, conversations);
  const sessions = new Map<LivePanel, Conversation>();
  if (root) {
    sessions.set("chat", root);
    for (const item of conversations) {
      if (item.projectId && item.workspaceId === root.workspaceId && item !== root &&
        (item.projectId === root.id || projectRoot(item, conversations) === root)) sessions.set(sessionPanel(item.id), item);
    }
  }
  const active: LivePanel = selected && selected !== root ? sessionPanel(selected.id) : "chat";
  return { root, sessions, active };
}

export function removeTabs(state: Layout, ids: LivePanel[]): Layout {
  let layout = state.layout;
  for (const id of ids) layout = without(layout, id) ?? layout;
  return { layout, focus: state.focus.filter(panel => !ids.includes(panel)) };
}

function encode(state: Layout) {
  return JSON.stringify([JSON.stringify(state.layout), state.focus.join(",")]);
}
function decode(value: string): Layout {
  let layout = null, focus = null;
  try { const pair = JSON.parse(value); if (Array.isArray(pair)) [layout, focus] = pair; } catch { /* restore defaults */ }
  return { layout: readDock(typeof layout === "string" ? layout : null, settingsStorage.getItem("nextbrowser.appearance.liveBrowserWidthPercent")),
    focus: readDockFocus(typeof focus === "string" ? focus : null) };
}

export function useSessionDock(owner: string | undefined, workspace: string | undefined, conversation: string | undefined, conversations: Conversation[]) {
  const { root, sessions, active } = useMemo(() => projectSessions(conversations, conversation), [conversations, conversation]);
  const key = "nextbrowser.appearance.sessionDock." + JSON.stringify([owner, workspace, conversation]);
  // The main session is a stable anchor in the saved layout. Hiding its tab must
  // never delete the project or force creation of another session.
  const [hiddenMain, setHiddenMain] = useState(() => new Set<string>());
  const projectKey = "nextbrowser.appearance.projectDock." + JSON.stringify([owner, workspace, root?.id]);
  const mainClosed = hiddenMain.has(projectKey);
  const snapshot = () => JSON.stringify([settingsStorage.getItem(key), settingsStorage.getItem(projectKey),
    settingsStorage.getItem(dockKey), settingsStorage.getItem(dockFocusKey)]);
  const raw = useSyncExternalStore(subscribe, snapshot);
  function restore(value: string): Layout {
    const [personal, shared, globalLayout, globalFocus] = JSON.parse(value);
    const base = decode(shared ?? JSON.stringify([globalLayout, globalFocus]));
    let state = personal ? decode(personal) : base;
    // Session apps are private. If the project layout changed in another session,
    // reopen this session's apps against the current tree instead of reviving closed tabs.
    if (personal && shared) {
      const apps = panelIds(state.layout).filter(isMiniPanel);
      if (JSON.stringify(removeTabs(state, apps).layout) !== JSON.stringify(base.layout)) {
        state = apps.reduce((next, id) => openDockApp(next, id.slice(5), undefined,
          panelIds(next.layout).includes(active) ? active : "chat"), base);
      }
    }
    const stale = panelIds(state.layout).filter(id => isSessionPanel(id) && !sessions.has(id));
    if (stale.length) state = removeTabs(state, stale);
    if (!panelIds(state.layout).includes(active)) {
      state = focusPanel({ ...state, layout: dockPanel(state.layout, active, "chat", "center") }, active);
    }
    return state;
  }
  const state = useMemo(() => restore(raw), [raw, sessions, active]);
  function update(change: (s: Layout) => Layout) {
    const previous = restore(snapshot());
    const next = change(previous);
    const apps = panelIds(next.layout).filter(isMiniPanel);
    if (apps.length) settingsStorage.setItem(key, encode(next));
    else settingsStorage.removeItem(key);
    const shared = removeTabs(next, apps);
    if (root && (panelIds(shared.layout).some(isSessionPanel) || settingsStorage.getItem(projectKey))) {
      settingsStorage.setItem(projectKey, encode(shared));
    } else if (!apps.length && !panelIds(previous.layout).some(isMiniPanel)) {
      settingsStorage.setItem(dockKey, JSON.stringify(shared.layout));
      settingsStorage.setItem(dockFocusKey, shared.focus.join(","));
    }
    for (const notify of listeners) notify();
  }
  function showChat(selected = conversation) {
    // A project picker can already have selected another session in the store.
    if (selected !== conversation) return;
    if (active === "chat" && mainClosed) setHiddenMain(previous => {
      const next = new Set(previous);
      next.delete(projectKey);
      return next;
    });
    update(s => focusPanel(s, active));
  }
  // Project tree, slash commands and provider changes can also select a session.
  const previousConversation = useRef(conversation);
  useLayoutEffect(() => {
    const previous = previousConversation.current;
    previousConversation.current = conversation;
    // On initial hydration preserve the selected tab (possibly a mini app).
    if (previous && conversation && previous !== conversation) showChat();
  }, [conversation, active]);
  return { ...state, sessions, active, mainClosed, showChat,
    setLayout: (layout: Dock) => update(s => ({ ...s, layout })),
    focusPanel: (panel: LivePanel) => update(s => focusPanel(s, panel)),
    addSession: (id: string, target: LivePanel) => update(s => {
      const panel = root ? sessionPanel(id) : "chat";
      return focusPanel({ ...s, layout: dockPanel(s.layout, panel, target, "center") }, panel);
    }),
    closeSession: (panel: LivePanel) => {
      if (panel === "chat") setHiddenMain(previous => new Set(previous).add(projectKey));
      else if (isSessionPanel(panel)) update(s => removeTabs(s, [panel]));
    },
    open: (id: string, edge?: Edge) => update(s => openDockApp(s, id, edge, active)),
    remove: (ids: LivePanel[]) => update(s => removeDockApps(s, ids)) };
}
