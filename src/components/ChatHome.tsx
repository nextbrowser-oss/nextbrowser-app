import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "../electronBridge";
import { isLocalHome } from "../lib/localHome";
import { clawbrowserTargetKey } from "../lib/liveProfileSwitch";
import { activeMultiloginSelectionForWorkspace, MULTILOGIN_SELECTION_EVENT } from "../lib/multiloginSelection";
import { chatStartProfile, chatStartScope, handleStartPageRequest, recentStartSessions } from "../lib/startPageBridge";
import type { StartPin, StartScope } from "../lib/startPageModel";
import { translate } from "../shared/lib/i18n";
import { StartSessions } from "../start-page/StartElements";
import { StartPins, type PinSnapshot, type PinSaveResult } from "../start-page/StartPins";
import { useStore } from "../store";
import { ChatTodo } from "./ChatTodo";
import "./chatHome.css";

type OpenBrowser = ReturnType<typeof useStore.getState>["openLiveSession"];

function subscribeMultilogin(refresh: () => void) {
  window.addEventListener(MULTILOGIN_SELECTION_EVENT, refresh);
  return () => window.removeEventListener(MULTILOGIN_SELECTION_EVENT, refresh);
}

function HomePins({ scope, name, onOpenBrowser }: { scope?: StartScope; name: string; onOpenBrowser: OpenBrowser }) {
  const [snapshot, setSnapshot] = useState<PinSnapshot>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, reload] = useState(0);
  const version = useRef(0);
  const { workspaceId, profile, runtime } = scope ?? {};
  const command = scope ? "start_page_pins" : "local_home_pins";
  useEffect(() => {
    const request = ++version.current;
    setFailed(false);
    void invoke<PinSnapshot>(command, workspaceId ? { workspaceId, profile, runtime } : {}).then(result => {
      if (version.current !== request) return;
      if (Array.isArray(result?.pins) && typeof result.pinsRevision === "string") setSnapshot(result);
      else setFailed(true);
    }, () => { if (version.current === request) setFailed(true); });
    return () => { version.current++; };
  }, [command, workspaceId, profile, runtime, revision]);

  useEffect(() => window.nextbrowser?.on?.("start-page:pins-changed", () => reload(n => n + 1)), []);

  async function save(pins: StartPin[], expectedRevision: string) {
    setSaving(true);
    const request = ++version.current;
    try {
      const result = await invoke<PinSaveResult>(command, { ...scope, pins, expectedRevision });
      if (version.current === request) setSnapshot(result);
      return result;
    } finally { setSaving(false); }
  }
  function open(pin: StartPin) {
    const state = useStore.getState();
    if (!scope) {
      if (isLocalHome(state)) void invoke("open_external", { url: pin.url }).catch(() => setFailed(true));
      return;
    }
    const workspace = state.workspaces.find(w => w.id === workspaceId);
    const current = workspace && chatStartScope(state, workspace);
    if (current?.profile !== scope.profile || current.runtime !== scope.runtime) return;
    onOpenBrowser(clawbrowserTargetKey(scope.profile), { runtime: scope.runtime, url: pin.url });
  }
  return <>
    <StartPins snapshot={failed ? undefined : snapshot} saving={saving} onSave={save} onOpen={open} caption={name} />
    {failed && <div role="alert" className="chat-home-hint">{translate("Could not load")}
      <button onClick={() => reload(n => n + 1)}>{translate("Retry")}</button></div>}
  </>;
}

export const ChatHome = memo(function ChatHome({ onOpenBrowser }: { onOpenBrowser: OpenBrowser }) {
  const state = useStore();
  const workspace = state.workspaces.find(w => w.id === state.activeWorkspaceId);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // Switching to Multilogin can leave the store's selectedProfile unchanged.
  const multilogin = useSyncExternalStore(subscribeMultilogin, () => !!activeMultiloginSelectionForWorkspace(workspace?.id));
  const guest = isLocalHome(state);
  if (!guest && (!workspace || !state.authed)) return null;
  const local = guest ? null : multilogin || !workspace ? undefined : chatStartProfile(state, workspace);
  // Only an explicit no-profile selection permits workspace history. Tasks are independent.
  const sessions = local === null ? recentStartSessions(state.conversations
    .filter(c => (guest ? c.workspaceId == null : c.workspaceId === workspace?.id) && c.executionTarget !== "vps")
    .sort((a, b) => b.updatedAt - a.updatedAt))
    : local?.data.sessions;
  function resume(id: string) {
    const current = useStore.getState();
    if (guest) {
      if (!isLocalHome(current) || !sessions?.some(item => item.id === id) ||
          !current.conversations.some(c => c.id === id && !c.workspaceId && c.executionTarget !== "vps" && c.messages.length)) return;
      current.selectConversation(id);
      current.setTab("chat");
      return;
    }
    if (!current.authed || current.accountOwnerId !== state.accountOwnerId || current.activeWorkspaceId !== state.activeWorkspaceId ||
        current.selectedProfile !== state.selectedProfile || !sessions?.some(item => item.id === id)) return;
    if (local) {
      void handleStartPageRequest(local.scope, { type: "resume", id }, "desktop").catch(() => setFailed(true));
    } else {
      const active = current.workspaces.find(w => w.id === current.activeWorkspaceId);
      if (!active || chatStartScope(current, active) !== null || !current.conversations.some(c =>
        c.id === id && c.workspaceId === active.id && c.executionTarget !== "vps" && c.messages.length)) return;
      current.selectConversation(id);
      current.setTab("chat");
    }
  }
  return <div className="chat-home shared-scrollbarless">
    {guest ? <HomePins key="local" name={translate("Local")} onOpenBrowser={onOpenBrowser} />
      : local ? <HomePins key={JSON.stringify([state.accountOwnerId, local.scope])} scope={local.scope} name={local.data.profile} onOpenBrowser={onOpenBrowser} />
      : local === null && <section className="start-shortcuts">
          <div className="start-section-head"><h2>{translate("Pinned sites")}</h2></div>
          <div className="chat-home-hint">{translate("No browser profile selected")}
            <button onClick={state.showLiveOverview}>{translate("Choose a profile")}</button></div>
        </section>}
    <div className="chat-home-widgets">
      {sessions && <StartSessions sessions={sessions} busy={false} onResume={resume} empty={translate("No recent sessions yet")}
        caption={guest ? translate("Local") : local ? undefined : workspace?.name} />}
      <ChatTodo workspaceId={workspace?.id} />
    </div>
    {guest && state.localSessions && state.localSessions !== "ready" &&
      <div role="alert" className="chat-home-hint error small">
        {translate("Session storage")}: {state.localSessions === "read-error"
          ? translate("Could not load") : translate("Could not save this change on your device.")}
        <button type="button" disabled={retrying} onClick={() => {
          setRetrying(true);
          void state.retryLocalSessions().finally(() => setRetrying(false));
        }}>{translate("Retry")}</button>
      </div>}
    {sessions && failed && <p role="alert" className="error small">{translate("Could not complete this action.")}</p>}
  </div>;
});
