import { translate } from "../shared/lib/i18n";
import { createContext, useContext, useState, useLayoutEffect, useRef } from "react";
import { Activity, ArrowLeft, ChevronRight, Columns2, Folder, FolderPlus, Globe, LayoutGrid, MessageSquarePlus, MessagesSquare, Monitor, Plus, Workflow } from "lucide-react";
import type { AppInfo } from "../lib/miniAppLibrary";
import type { Picker } from "./TabContextMenu";
import { IconButton, Popover, SearchableList, glassSurfaceClassName } from "../shared/ui";
import { MiniAppIcon } from "./MiniAppIcon";
import { useStore } from "../store";
import { CREATE_LIVE_PROFILE_EVENT } from "./LiveSessions";

export const SessionMiniApps = createContext<{ apps: readonly AppInfo[]; open: (id: string) => void } | null>(null);

export function NewTabMenu({ sessions, processes, onSession, onProcesses, onAutomation, onProjects, onRestore, automation }: {
  sessions: Picker; processes: Picker;
  onSession: () => void; onProcesses?: () => void; onAutomation?: () => void;
  onProjects?: () => void; onRestore?: { name: string; open: () => void }; automation: boolean;
}) {
  const session = useContext(SessionMiniApps);
  const [opened, setOpened] = useState(false);
  const [apps, setApps] = useState(false);
  const [kind, setKind] = useState<"session" | "process">();
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = panel.current;
    const menu = el?.parentElement;
    if (!kind || !el || !menu) return;
    const place = () => {
      const box = menu.getBoundingClientRect();
      const row = menu.querySelector(`[data-picker="${kind}"]`)?.getBoundingClientRect();
      const width = el.offsetWidth;
      const right = box.right + width + 14 <= window.innerWidth;
      const left = !right && box.left >= width + 14;
      el.style.left = (right ? box.width + 5 : left ? -width - 7 : Math.max(8 - box.left, Math.min(0, window.innerWidth - box.left - width - 9))) + "px";
      el.style.top = Math.max(7 - box.top, Math.min((row?.top ?? box.top) - box.top - 5, window.innerHeight - box.top - el.offsetHeight - 9)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [kind]);
  const picker = kind === "session" ? sessions : processes;
  function change(open: boolean) {
    setKind(undefined);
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
    className="session-mini-picker new-tab-menu glass-backplate" trigger={props =>
      <IconButton {...props} data-learn="new-tab" className="live-new-session" label={translate("New tab")} appearance="plain" size="small">
        <Plus size={15} strokeWidth={2.5} />
      </IconButton>}>
    <div className="new-tab-rows" onScroll={() => setKind(undefined)} onPointerOver={event => {
      if (!(event.target as Element).closest("[data-picker]")) setKind(undefined);
    }}>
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
      {(["session", "process"] as const).map(item => <button key={item} type="button" data-picker={item}
        aria-haspopup="listbox" aria-expanded={kind === item} onPointerEnter={() => setKind(item)}
        onClick={() => setKind(item)} onKeyDown={e => { if (e.key === "ArrowRight") setKind(item); }}>
        {item === "session" ? <MessagesSquare size={16} /> : <Monitor size={16} />}
        {item === "session" ? translate("Open session") : translate("Open process")}<ChevronRight size={14} />
      </button>)}
      {onRestore && <button type="button" onClick={run(onRestore.open)}><MessageSquarePlus size={16} /><span>{onRestore.name}</span></button>}
      {onProjects && <button type="button" onClick={run(onProjects)}><Folder size={16} />{translate("Projects")}</button>}
      {session && <button type="button" onClick={() => setApps(true)}>
        <LayoutGrid size={16} />{translate("Mini Apps")}<ChevronRight size={14} /></button>}
      {onProcesses && <button type="button" onClick={run(onProcesses)}><Activity size={16} />{translate("Processes")}</button>}
      {onAutomation && <button data-learn="view-automation" type="button" onClick={run(onAutomation)}><Workflow size={16} />{translate("Automation")}</button>}
    </>}
    </div>
    {kind && <div ref={panel} key={kind} className={glassSurfaceClassName + " new-tab-search dock-tab-search"}>
      <SearchableList label={kind === "session" ? translate("Open session") : translate("Open process")}
        searchPlaceholder={kind === "session" ? translate("Search sessions") : translate("Search profiles")}
        value="" options={picker.options} onChange={id => { change(false); picker.choose(id); }} />
    </div>}
  </Popover>;
}

export function OpenInSession({ id }: { id: string }) {
  const session = useContext(SessionMiniApps);
  return session && <IconButton label={translate("Open beside chat")} text={translate("Open beside chat")} appearance="plain" size="small"
    onClick={() => session.open(id)}><Columns2 size={15} /></IconButton>;
}
