import { translate } from "../shared/lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { cancelNextctlRun, nextctlRun, type Envelope } from "../nextctl";
import { liveRuntimeLabel, type LiveSessionOption } from "../lib/liveSessions";
import { multiloginSessionName } from "../lib/liveStreamTarget";
import { Glyph, IconButton, Popover } from "../shared/ui";
import { RailPopover } from "./RailPopover";
import { useStore } from "../store";
import { openProfileActions } from "../lib/profileNavigation";
import { clearMultiloginSelection, setMultiloginSelection } from "../lib/multiloginSelection";
import { Icon } from "./Icon";
import { CloudPhonesGrid, useCloudPhones, useCloudPhonesSnapshot } from "./CloudPhones";
import { adbSerialFromConnect, cloudPhoneAdbConnectArgs, cloudPhoneStatus, forgetAdbSerial, knownAdbSerial, rememberAdbSerial, shouldConnectAdb } from "../lib/cloudPhones";
import { base64Bytes, h264FrameDataUrl } from "../lib/h264Frame";
import { invoke } from "../electronBridge";
import type { MultiloginProfileSelection } from "../lib/multiloginSelection";
import "./liveSessions.css";

export const CREATE_LIVE_PROFILE_EVENT = "nextbrowser:create-live-profile";

export type CreateLiveProfileDetail = { kind?: "mobile" };

const createLiveProfile = () => window.dispatchEvent(new Event(CREATE_LIVE_PROFILE_EVENT));
export const createCloudPhone = () => window.dispatchEvent(new CustomEvent<CreateLiveProfileDetail>(CREATE_LIVE_PROFILE_EVENT, { detail: { kind: "mobile" } }));
function ScreenIcon({ session, size }: { session: LiveSessionOption; size: number }) {
  return <Glyph name={session.target.runtime === "multilogin" && session.target.selection.kind === "mobile" ? "phone" : "monitor"} size={size} />;
}

function SessionSearch({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  return <label className="live-session-search">
    <Icon name="magnifyingglass" size={14} />
    <input type="search" aria-label={translate("Search profiles")} placeholder={translate("Search profiles")} value={query}
      onChange={event => onChange(event.target.value)} />
  </label>;
}

const profileNames = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function useVisibleProfiles(sessions: LiveSessionOption[], query: string) {
  const direction = useStore(s => s.profileNameSort);
  return useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const visible = sessions.filter(session => {
      const text = `${session.label} ${liveRuntimeLabel(session.target)}`.toLocaleLowerCase();
      return words.every(word => text.includes(word));
    });
    if (direction) {
      const sign = direction === "asc" ? 1 : -1;
      visible.sort((a, b) => sign * profileNames.compare(a.label, b.label));
    }
    return visible;
  }, [sessions, query, direction]);
}

function ProfileListTools({ query, onChange, onCreate, compact = false, phone = false }: {
  query: string; onChange: (query: string) => void; onCreate: () => void; compact?: boolean; phone?: boolean;
}) {
  const direction = useStore(s => s.profileNameSort);
  const toggleSort = useStore(s => s.toggleProfileNameSort);
  const nextOrder = direction === "asc" ? "Z to A" : "A to Z";
  const sortLabel = direction ? `Sort · ${direction === "asc" ? "A to Z" : "Z to A"}` : "Sort";
  return <div className="profile-list-tools">
    <div className="live-session-tools">
      <SessionSearch query={query} onChange={onChange} />
      <IconButton data-learn="create-profile" label={translate(phone ? "Create cloud phone" : "Create browser profile")} text={compact ? undefined : translate(phone ? "Create cloud phone" : "Create profile")}
        appearance={compact ? "plain" : "glass"} size="small" onClick={onCreate}>
        <Icon name="plus" size={compact ? 15 : 14} />
      </IconButton>
    </div>
    <IconButton className="profile-name-sort" data-direction={direction} label={sortLabel}
      text={translate("Sort")} hint={translate("Sort by name %1", nextOrder)}
      size="small" appearance="plain" onClick={toggleSort}>
      <Glyph name="arrow-down" size={12} />
    </IconButton>
  </div>;
}

function SessionRows({ sessions, onOpen }: { sessions: LiveSessionOption[]; onOpen: (key: string) => void }) {
  return <div className="live-session-rows">
    {sessions.map(session => <button type="button" className="live-session-row" key={session.key} onClick={() => onOpen(session.key)}>
      <ScreenIcon session={session} size={15} />
      <span><strong>{session.label}</strong><small>{liveRuntimeLabel(session.target)} · {session.running ? translate("Running") : translate("Stopped")}</small></span>
    </button>)}
  </div>;
}

const isPhone = (session: LiveSessionOption) => session.target.runtime === "multilogin" && session.target.selection.kind === "mobile";

/** Browsers and cloud phones counted once: a loaded phone list replaces the workspace's phone session. */
function useProcessTotals(sessions: LiveSessionOption[]) {
  const phoneList = useCloudPhonesSnapshot().status;
  const phones = phoneList?.connected ? phoneList.cloudPhones ?? [] : undefined;
  const checked = useStore(s => s.multiloginStatuses);
  return useMemo(() => {
    const browsers = phones ? sessions.filter(session => !isPhone(session)) : sessions;
    const runningPhones = phones?.filter(phone => cloudPhoneStatus(phone, checked[phone.id]) === "running").length ?? 0;
    return {
      browsers,
      phoneCount: phones?.length,
      total: browsers.length + (phones?.length ?? 0),
      running: browsers.filter(session => session.running).length + runningPhones,
    };
  }, [sessions, phones, checked]);
}

export function LiveSessionsPopover({ sessions, selected, onOverview, onOpen }: {
  sessions: LiveSessionOption[]; selected: boolean; onOverview: () => void; onOpen: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const totals = useProcessTotals(sessions);
  const filtered = useVisibleProfiles(sessions, query);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const choose = (key: string) => { changeOpen(false); onOpen(key); };
  return <RailPopover label={translate("Processes")} open={open} onOpenChange={changeOpen}
    className="live-sessions-popover" trigger={props => <button {...props}
      className={`sidebar-destination${selected ? " active" : ""}`}
      aria-current={selected ? "page" : undefined} data-learn="nav-live" aria-label={translate("Open Processes")}
      onClick={() => { changeOpen(false); onOverview(); }}>
      <Glyph name="activity" />
      {totals.total > 0 && <span className="sidebar-destination-count" aria-hidden="true">{totals.running}/{totals.total}</span>}
    </button>}>
    <div className="rail-popover-heading">{translate("Processes")}</div>
    <ProfileListTools query={query} onChange={setQuery} compact onCreate={() => { changeOpen(false); createLiveProfile(); }} />
    {filtered.length > 0
        ? <SessionRows sessions={filtered} onOpen={choose} />
        : <p className="live-session-empty">{query.trim() ? translate("No matching profiles") : translate("No profiles yet")}</p>}
  </RailPopover>;
}

const PREVIEW_REFRESH_MS = 8_000;
const PREVIEW_TIMEOUT_MS = 8_000;
// A cloud phone's preview is a small H.264 frame straight from adb (~2 s) once
// `mobile adb connect` has signed in. Without that it falls back to a full PNG
// through nbc: 3–15 s with a Multilogin sign-in, so it gets more time and a calmer refresh.
const PHONE_FRAME_REFRESH_MS = 5_000;
const PHONE_PREVIEW_REFRESH_MS = 15_000;
const PHONE_PREVIEW_TIMEOUT_MS = 30_000;
const ADB_CONNECT_TIMEOUT_MS = 60_000;

function previewArgs(target: LiveSessionOption["target"]) {
  if (target.runtime !== "multilogin") {
    return ["--runtime", target.runtime, ...(target.profile ? ["--profile", target.profile] : []), "screenshot", "--format", "json"];
  }
  const { selection } = target;
  const folder = selection.folderId ? ["--multilogin-folder-id", selection.folderId] : [];
  if (selection.kind === "mobile") {
    return ["--runtime", "multilogin", ...folder, "--format", "json", "mobile", "adb", "shell", selection.id, "--", "screencap -p | base64"];
  }
  return ["--runtime", "multilogin", ...folder, "--profile", multiloginSessionName(selection),
    "--multilogin-profile-id", selection.id, "screenshot", "--format", "json"];
}

type PreviewPayload = { data?: string; mobile_adb?: { output?: string } };

export function SessionPreview({ session }: { session: LiveSessionOption }) {
  const [image, setImage] = useState<string>();
  const [failed, setFailed] = useState(false);
  const args = JSON.stringify(previewArgs(session.target));
  const phone = session.target.runtime === "multilogin" && session.target.selection.kind === "mobile";
  useEffect(() => {
    let requestId: string | undefined;
    let timer: number | undefined;
    let disposed = false;
    const shot = async () => {
      requestId = `live-preview-${crypto.randomUUID()}`;
      try {
        const result = await nextctlRun(JSON.parse(args), undefined, { requestId, timeoutMs: phone ? PHONE_PREVIEW_TIMEOUT_MS : PREVIEW_TIMEOUT_MS });
        const envelope = JSON.parse(result.stdout) as Envelope<PreviewPayload>;
        const png = (envelope.data?.data ?? envelope.data?.mobile_adb?.output)?.replace(/\s/g, "");
        return result.code === 0 && envelope.ok && png?.startsWith("iVBORw0KGgo") ? `data:image/png;base64,${png}` : undefined;
      } catch {
        return undefined;
      } finally {
        requestId = undefined;
      }
    };
    // One Multilogin sign-in per phone: `mobile adb connect` authenticates ADB and names its address,
    // then every frame comes straight from adb without nbc.
    const phoneFrame = async (selection: MultiloginProfileSelection) => {
      let serial = knownAdbSerial(selection.id);
      if (!serial && shouldConnectAdb(selection.id)) {
        const result = await nextctlRun(cloudPhoneAdbConnectArgs(selection), undefined, { timeoutMs: ADB_CONNECT_TIMEOUT_MS }).catch(() => undefined);
        serial = result?.code === 0 ? adbSerialFromConnect(result.stdout) : undefined;
        if (serial) rememberAdbSerial(selection.id, serial);
      }
      if (!serial || disposed) return undefined;
      try {
        const { data } = await invoke<{ data: string }>("cloud_phone_frame", { serial });
        return await h264FrameDataUrl(base64Bytes(data));
      } catch {
        // The connection dropped; connect again on a later refresh.
        forgetAdbSerial(selection.id);
        return undefined;
      }
    };
    let fast = false;
    const capture = async () => {
      if (document.hidden) return;
      const { target } = session;
      let url = target.runtime === "multilogin" && phone ? await phoneFrame(target.selection) : undefined;
      fast = !!url;
      if (!url && !disposed) url = await shot();
      if (disposed) return;
      if (url) { setImage(url); setFailed(false); }
      else setFailed(true);
    };
    const refresh = async () => {
      await capture();
      if (!disposed) timer = window.setTimeout(refresh, !phone ? PREVIEW_REFRESH_MS : fast ? PHONE_FRAME_REFRESH_MS : PHONE_PREVIEW_REFRESH_MS);
    };
    void refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      if (requestId) void cancelNextctlRun(requestId).catch(() => undefined);
    };
    // `args` already names the session target that `capture` reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args]);

  return <div className="live-session-preview">
    {image ? <><img alt="" src={image} draggable={false} />{failed && <small>{translate("Last available preview")}</small>}</> : <span>
      <ScreenIcon session={session} size={26} />
      {failed ? translate("Preview unavailable") : translate("Loading preview…")}
    </span>}
  </div>;
}

type LiveKind = "all" | "browsers" | "phones";

export function LiveSessionsGrid({ sessions, onOpen }: { sessions: LiveSessionOption[]; onOpen: (key: string) => void }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<LiveKind>("all");
  const phones = useCloudPhones();
  // Once the phone list is loaded, phones get their own portrait cards instead of a browser-shaped one.
  const { browsers, phoneCount, total } = useProcessTotals(sessions);
  const filtered = useVisibleProfiles(browsers, query);
  const tabs: { id: LiveKind; label: string; count?: number }[] = [
    { id: "all", label: "All", count: total },
    { id: "browsers", label: "Browsers", count: browsers.filter(session => !isPhone(session)).length },
    { id: "phones", label: "Phones", count: phoneCount },
  ];
  const browserCards = kind === "browsers" ? filtered.filter(session => !isPhone(session)) : filtered;
  const showPhones = kind === "phones" || (kind === "all" && !!phoneCount);
  return <section className="live-sessions-overview" aria-label={translate("Processes")}>
    <header className="live-sessions-header">
      <div className="live-sessions-title">
        <h1>{translate("Processes")}</h1>
        <div className="multilogin-chat-tabs live-kind-tabs" role="tablist" aria-label={translate("Process type")}>
          {tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={kind === tab.id}
            className={kind === tab.id ? "active" : ""} onClick={() => setKind(tab.id)}>
            {translate(tab.label)}{tab.count !== undefined && <span>{tab.count}</span>}
          </button>)}
        </div>
      </div>
      <ProfileListTools query={query} onChange={setQuery} phone={kind === "phones" && phoneCount !== undefined}
        onCreate={kind === "phones" && phoneCount !== undefined ? createCloudPhone : createLiveProfile} />
    </header>
    {kind === "all" && showPhones && <div className="live-section-title"><h2>{translate("Browsers")}</h2></div>}
    {kind !== "phones" && (browserCards.length > 0 ? <div className="live-sessions-grid">
      {browserCards.map(session => <ProfileCard key={session.key} session={session} onOpen={onOpen} />)}
    </div> : <p className="live-session-empty">{query.trim() ? translate("No matching profiles") : translate("No profiles yet. Create a browser profile to get started.")}</p>)}
    {kind === "all" && showPhones && <div className="live-section-title">
      <h2>{translate("Phones")}</h2>
      <IconButton label={translate("Create cloud phone")} text={translate("Create cloud phone")} appearance="glass" size="small" onClick={createCloudPhone}>
        <Icon name="plus" size={14} />
      </IconButton>
    </div>}
    {showPhones && <CloudPhonesGrid data={phones} query={query} onOpen={onOpen} />}
  </section>;
}

function ProfileCard({ session, onOpen }: { session: LiveSessionOption; onOpen: (key: string) => void }) {
  const name = session.target.runtime === "multilogin" ? undefined : session.target.profile || "__default";
  const profile = useStore(s => s.profiles.find(profile => profile.name === name));
  const selected = useStore(s => name && s.selectedProfile === name);
  const [menuOpen, setMenuOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [error, setError] = useState<string>();
  const settings = (element: HTMLElement) => {
    if (name) openProfileActions(name, element);
    else { setAnchor(element); setMenuOpen(true); }
  };
  const connection = profile?.proxy_mode === "manual" ? "Personal proxy" : profile?.proxy_mode === "direct" ? "No proxy" : profile ? "Managed proxy" : "";
  return <article className="live-session-card" onContextMenu={event => {
    event.preventDefault(); settings(event.currentTarget.querySelector<HTMLButtonElement>(".live-session-open")!);
  }} onKeyDown={event => {
    if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault(); settings(event.currentTarget.querySelector<HTMLButtonElement>(".live-session-open")!);
    }
  }}>
    <button type="button" className="live-session-open" data-profile-key={session.key} aria-label={translate("Open %1", session.label)} onClick={() => onOpen(session.key)}>
      {session.running ? <SessionPreview session={session} /> : <div className="live-session-preview"><span><ScreenIcon session={session} size={26} />{translate("Stopped · Click to open")}</span></div>}
      <span className="live-session-card-label"><strong>{session.label}</strong><small>{liveRuntimeLabel(session.target)} · {session.running ? translate("Running") : translate("Stopped")}{selected ? translate(" · Selected for chat") : ""}</small>
        {connection && <small>{connection}{profile?.country ? ` · ${profile.country.toUpperCase()}` : ""}</small>}
      </span>
    </button>
    <IconButton label={translate("Settings for %1", session.label)} appearance="plain" size="small" className="profile-card-settings" onClick={event => settings(event.currentTarget)}><Glyph name="sliders" size={17} /></IconButton>
    {session.target.runtime === "multilogin" && <Popover label={translate("Profile actions for %1", session.label)} open={menuOpen} onOpenChange={setMenuOpen}
      anchorElement={anchor} trigger={() => null} className="profile-actions-popover" side="bottom" align="end">
      <strong>{session.label}</strong>
      <button className="live-session-row" onClick={() => {
        if (session.target.runtime !== "multilogin") return;
        const workspaceId = useStore.getState().activeWorkspaceId;
        if (!workspaceId) return;
        useStore.getState().selectProfile(undefined);
        setMultiloginSelection(workspaceId, { ...session.target.selection, active: true });
        setMenuOpen(false);
      }}>{translate("Use in chat")}</button>
      <button className="live-session-row" onClick={() => { setMenuOpen(false); useStore.getState().setTab("connectors"); }}>{translate("Connection settings")}</button>
      {session.running && <button className="live-session-row" onClick={async () => {
        if (session.target.runtime !== "multilogin") return;
        try { await useStore.getState().setMultiloginRunning(session.target.selection, false); setMenuOpen(false); }
        catch { setError(translate("Could not stop this profile. Try again.")); }
      }}>{translate("Stop profile")}</button>}
      {!session.running && <button className="live-session-row" onClick={() => { clearMultiloginSelection(useStore.getState().activeWorkspaceId); setMenuOpen(false); }}>{translate("Remove from workspace")}</button>}
      {error && <p role="alert">{error}</p>}
    </Popover>}
  </article>;
}
