import { translate } from "../shared/lib/i18n";
import { createContext, useContext, useState } from "react";
import { Activity, ArrowLeft, ChevronRight, Columns2, Folder, FolderPlus, Globe, LayoutGrid, MessageSquarePlus, Plus, Workflow } from "lucide-react";
import type { AppInfo } from "../lib/miniAppLibrary";
import { IconButton, Popover } from "../shared/ui";
import { MiniAppIcon } from "./MiniAppIcon";
import { useStore } from "../store";
import { CREATE_LIVE_PROFILE_EVENT } from "./LiveSessions";

export const SessionMiniApps = createContext<{ apps: readonly AppInfo[]; open: (id: string) => void } | null>(null);

export function NewTabMenu({ onSession, onProcesses, onAutomation, onProjects, onRestore, automation }: {
  onSession: () => void; onProcesses?: () => void; onAutomation?: () => void;
  onProjects?: () => void; onRestore?: { name: string; open: () => void }; automation: boolean;
}) {
  const session = useContext(SessionMiniApps);
  const [opened, setOpened] = useState(false);
  const [apps, setApps] = useState(false);
  function change(open: boolean) {
    if (!open) setApps(false);
    setOpened(open);
  }
  const run = (action: () => void) => () => { change(false); action(); };
  function project() {
    const create = () => window.dispatchEvent(new CustomEvent("nextbrowser:create-project"));
    if (automation) {
      useStore.getState().setTab("chat");
      requestAnimationFrame(create);
    } else create();
  }
  return <Popover label={translate("New tab")} open={opened} onOpenChange={change} align="start"
    className="session-mini-picker new-tab-menu" trigger={props =>
      <IconButton {...props} data-learn="new-tab" className="live-new-session" label={translate("New tab")} appearance="plain" size="small">
        <Plus size={15} strokeWidth={2.5} />
      </IconButton>}>
    {apps && session ? <>
      <button type="button" autoFocus onClick={() => setApps(false)}><ArrowLeft size={15} />{translate("Mini Apps")}</button>
      <hr />
      {session.apps.map(app => <button key={app.id} type="button" onClick={run(() => session.open(app.id))}>
        <MiniAppIcon app={app} /><span>{app.name}</span></button>)}
      {!session.apps.length && <span>{translate("No installed mini apps")}</span>}
      <button type="button" onClick={run(() => useStore.getState().setTab("mini-apps"))}>
        <LayoutGrid size={15} />{translate("Browse Mini Apps")}</button>
    </> : <>
      <div className="new-tab-heading">{translate("Create")}</div>
      <button type="button" onClick={run(onSession)}><MessageSquarePlus size={16} />{translate("New session")}</button>
      <button type="button" onClick={run(project)}><FolderPlus size={16} />{translate("New project")}</button>
      <button type="button" onClick={run(() => window.dispatchEvent(new Event(CREATE_LIVE_PROFILE_EVENT)))}>
        <Globe size={16} />{translate("Browser profile")}</button>
      <hr />
      <div className="new-tab-heading">{translate("Open")}</div>
      {onRestore && <button type="button" onClick={run(onRestore.open)}><MessageSquarePlus size={16} /><span>{onRestore.name}</span></button>}
      {onProjects && <button type="button" onClick={run(onProjects)}><Folder size={16} />{translate("Projects")}</button>}
      {session && <button type="button" onClick={() => setApps(true)}>
        <LayoutGrid size={16} />{translate("Mini Apps")}<ChevronRight size={14} /></button>}
      {onProcesses && <button type="button" onClick={run(onProcesses)}><Activity size={16} />{translate("Processes")}</button>}
      {onAutomation && <button data-learn="view-automation" type="button" onClick={run(onAutomation)}><Workflow size={16} />{translate("Automation")}</button>}
    </>}
  </Popover>;
}

export function OpenInSession({ id }: { id: string }) {
  const session = useContext(SessionMiniApps);
  return session && <IconButton label={translate("Open beside chat")} text={translate("Open beside chat")} appearance="plain" size="small"
    onClick={() => session.open(id)}><Columns2 size={15} /></IconButton>;
}
