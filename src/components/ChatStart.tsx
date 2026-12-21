import { useMemo, useState, type ReactNode } from "react";
import { chatStartProfile, handleStartPageRequest } from "../lib/startPageBridge";
import { translate, getLanguage } from "../shared/lib/i18n";
import { Tooltip } from "../shared/ui";
import { StartProfile, StartSessions, StartSuggestions } from "../start-page/StartElements";
import { useStore } from "../store";
import { Icon } from "./Icon";

export function ChatStart({ children, local, ready, onChoose }: {
  children: ReactNode;
  local: boolean;
  ready: boolean;
  onChoose: (text: string) => void;
}) {
  const state = useStore();
  const workspace = state.workspaces.find(w => w.id === state.activeWorkspaceId);
  const language = getLanguage();
  const profile = useMemo(() => local && workspace ? chatStartProfile(state, workspace) : undefined,
    [local, workspace, state, language]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function profileAction(action: { type: "refresh" } | { type: "resume"; id: string }) {
    if (!profile || busy) return;
    setBusy(true);
    setFailed(false);
    try { await handleStartPageRequest(profile.scope, action); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <section className="empty-state chat-empty-state">
    <header className="chat-start-heading">
      <div>
        <p className="start-eyebrow">{workspace?.name || translate("YOUR WORKSPACE")}</p>
        <h1>{translate("Where do we go next?")}</h1>
      </div>
      {profile && <StartProfile key={profile.scope.profile} data={profile.data} busy={busy}
        onRefresh={() => void profileAction({ type: "refresh" })} />}
    </header>
    {local && state.proxy && profile?.data.status !== "running" && <p className="muted small">
      {translate("Choose a browser profile and start it. Website actions stay blocked until its connection check passes.")}
    </p>}
    {failed && <p className="error small" role="alert">{translate("Could not complete this action.")}</p>}
    {children}
    {ready && <StartSuggestions onChoose={onChoose} />}
    {profile && <StartSessions sessions={profile.data.sessions} busy={busy}
      onResume={id => void profileAction({ type: "resume", id })} />}
    <div className="chat-start-tools">
      <Tooltip content={translate("Open Skills")}><button onClick={() => state.setTab("skills")}>
        <Icon name="square.grid.2x2.fill" size={15} />{translate("Open Skills")}
      </button></Tooltip>
      <Tooltip content={translate("Start the active browser profile and verify its connection country and IP")}>
        <button onClick={() => state.tryGuidePrompt(
          "Using the nextctl CLI, start the active browser profile with verification and confirm its current proxy country and IP.",
        )}>
          <Icon name="globe" size={15} />{translate("Proxy check")}
        </button>
      </Tooltip>
      <Tooltip content={translate("Open Processes to inspect a running browser session")}>
        <button onClick={state.showLiveOverview}>
          <Icon name="waveform" size={15} />{translate("Open Processes")}
        </button>
      </Tooltip>
    </div>
  </section>;
}
