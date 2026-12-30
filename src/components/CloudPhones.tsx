import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { translate } from "../shared/lib/i18n";
import { invoke } from "../electronBridge";
import { useStore } from "../store";
import { Button, Glyph, IconButton, Tooltip } from "../shared/ui";
import type { MultiloginConnectionStatus, MultiloginFolder, MultiloginProfileSummary } from "../lib/multiloginProfiles";
import { MULTILOGIN_SELECTION_EVENT, multiloginSelectionForWorkspace, setMultiloginSelection } from "../lib/multiloginSelection";
import type { MultiloginSessionStatus } from "../lib/multiloginSession";
import { multiloginTargetKey } from "../lib/liveProfileSwitch";
import { cloudPhoneInChat, cloudPhoneSelection, cloudPhoneStatus, filterCloudPhones, sortCloudPhones } from "../lib/cloudPhones";
import { createCloudPhone, SessionPreview } from "./LiveSessions";
import "./cloudPhones.css";

export interface CloudPhonesData {
  status?: MultiloginConnectionStatus;
  folders: MultiloginFolder[];
  loading: boolean;
  error?: string;
  refresh: () => void;
}

type CloudPhonesSnapshot = Omit<CloudPhonesData, "refresh">;

// One list for the whole app: loaded at startup, so Processes shows phones and
// counts at once and only refreshes them in the background.
let snapshot: CloudPhonesSnapshot = { folders: [], loading: false };
let inflight: Promise<void> | undefined;
const listeners = new Set<() => void>();

function update(next: Partial<CloudPhonesSnapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Takes a status another screen already loaded, such as after connecting, instead of asking again. */
export function rememberCloudPhones(status: MultiloginConnectionStatus) {
  // A quick local check (multilogin_local_status) knows the connection but not the phones:
  // it must not empty the list Processes counts. A disconnection still clears it.
  if (status.connected && !Array.isArray(status.cloudPhones)) return;
  update({ status, ...(status.connected ? {} : { folders: [] }), error: undefined });
}

/** Reads the cloud phones of the connected Multilogin workspace. Concurrent calls share one request. */
export function loadCloudPhones(): Promise<void> {
  if (inflight) return inflight;
  update({ loading: true, error: undefined });
  inflight = invoke<MultiloginConnectionStatus>("multilogin_status")
    .then(async status => {
      update({ status });
      // Folder names are only a label; the cards work without them.
      if (status.connected) await invoke<MultiloginFolder[]>("multilogin_folders_list").then(folders => update({ folders }), () => undefined);
    })
    .catch(reason => update({ error: reason instanceof Error ? reason.message : String(reason) }))
    .finally(() => {
      inflight = undefined;
      update({ loading: false });
    });
  return inflight;
}

/** The shared phone list as it is, without asking Multilogin again. */
export function useCloudPhonesSnapshot(): CloudPhonesSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}

/** The shared phone list, refreshed in the background whenever a caller mounts. */
export function useCloudPhones(): CloudPhonesData {
  const data = useSyncExternalStore(subscribe, () => snapshot);
  useEffect(() => { void loadCloudPhones(); }, []);
  return { ...data, refresh: () => void loadCloudPhones() };
}

const STATUS_LABELS: Record<MultiloginSessionStatus, string> = {
  running: "Running", starting: "Starting…", stopping: "Stopping…", stopped: "Stopped", error: "Error", unknown: "Stopped",
};

export function CloudPhonesGrid({ data, query, onOpen }: { data: CloudPhonesData; query: string; onOpen: (key: string) => void }) {
  const { status, folders, loading, error, refresh } = data;
  const checked = useStore(s => s.multiloginStatuses);
  const workspaceId = useStore(s => s.activeWorkspaceId);
  const [selection, setSelection] = useState(() => multiloginSelectionForWorkspace(workspaceId));
  useEffect(() => {
    const update = () => setSelection(multiloginSelectionForWorkspace(workspaceId));
    update();
    window.addEventListener(MULTILOGIN_SELECTION_EVENT, update);
    return () => window.removeEventListener(MULTILOGIN_SELECTION_EVENT, update);
  }, [workspaceId]);

  const statusOf = useCallback((phone: MultiloginProfileSummary) => cloudPhoneStatus(phone, checked[phone.id]), [checked]);
  const phones = useMemo(() => sortCloudPhones(status?.cloudPhones ?? [], statusOf), [status, statusOf]);
  const visible = useMemo(() => filterCloudPhones(phones, query), [phones, query]);
  useSettlingStatus(phones, statusOf);

  // Live and chat work with the workspace's phone, so opening a phone makes it that phone.
  const open = (phone: MultiloginProfileSummary) => {
    if (!workspaceId) return;
    useStore.getState().selectProfile(undefined);
    setMultiloginSelection(workspaceId, { ...cloudPhoneSelection(phone), active: true });
    onOpen(multiloginTargetKey(cloudPhoneSelection(phone)));
  };

  if (!status && loading) return <p className="live-session-empty">{translate("Loading…")}</p>;
  // A failed background refresh keeps the phones already shown.
  if (!status) {
    return <CloudPhonesEmpty title={translate("Could not load cloud phones.")} text={error}
      action={<Button onClick={refresh}>{translate("Retry")}</Button>} />;
  }
  if (!status.connected) {
    return <CloudPhonesEmpty title={translate("Multilogin is not connected")}
      text={translate("Connect your Multilogin account to see and start cloud phones.")}
      action={<Button className="primary" onClick={() => useStore.getState().setTab("connectors")}>{translate("Connect Multilogin")}</Button>} />;
  }
  if (!phones.length) {
    return <CloudPhonesEmpty title={translate("No cloud phones yet")} text={status.cloudPhonesError}
      action={status.cloudPhonesError ? <Button onClick={refresh}>{translate("Retry")}</Button>
        : <Button className="primary" onClick={createCloudPhone}>{translate("Create cloud phone")}</Button>} />;
  }
  if (!visible.length) return <p className="live-session-empty">{translate("No matching profiles")}</p>;
  return <div className="cloud-phone-grid">
    {visible.map(phone => <CloudPhoneCard key={phone.id} phone={phone} status={statusOf(phone)}
      folder={folders.find(folder => folder.id === phone.folderId)?.name}
      inChat={cloudPhoneInChat(phone, selection)} onOpen={() => open(phone)} />)}
  </div>;
}

const SETTLE_CHECK_MS = 5_000;
const SETTLE_LIMIT_MS = 5 * 60_000;

/** A phone starts with `--no-wait`, so keep asking for its status until it leaves starting or stopping. */
function useSettlingStatus(phones: MultiloginProfileSummary[], statusOf: (phone: MultiloginProfileSummary) => MultiloginSessionStatus) {
  const changing = phones.filter(phone => statusOf(phone) === "starting" || statusOf(phone) === "stopping");
  const ids = changing.map(phone => phone.id).join(",");
  const since = useRef(new Map<string, number>());
  useEffect(() => {
    if (!ids) { since.current.clear(); return undefined; }
    const now = Date.now();
    for (const phone of changing) if (!since.current.has(phone.id)) since.current.set(phone.id, now);
    for (const id of since.current.keys()) if (!ids.split(",").includes(id)) since.current.delete(id);
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      for (const phone of changing) {
        if (Date.now() - (since.current.get(phone.id) ?? 0) > SETTLE_LIMIT_MS) continue;
        void useStore.getState().refreshMultiloginStatus(cloudPhoneSelection(phone));
      }
    }, SETTLE_CHECK_MS);
    return () => window.clearInterval(timer);
    // `ids` names exactly the phones in `changing`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
}

function CloudPhoneCard({ phone, status, folder, inChat, onOpen }: {
  phone: MultiloginProfileSummary; status: MultiloginSessionStatus; folder?: string; inChat: boolean; onOpen: () => void;
}) {
  const setRunning = useStore(s => s.setMultiloginRunning);
  const [error, setError] = useState<string>();
  const running = status === "running";
  const busy = status === "starting" || status === "stopping";
  const session = useMemo(() => ({
    key: multiloginTargetKey(cloudPhoneSelection(phone)), label: phone.name, running,
    target: { runtime: "multilogin" as const, selection: cloudPhoneSelection(phone) },
  }), [phone, running]);
  const toggle = async () => {
    setError(undefined);
    try {
      await setRunning(cloudPhoneSelection(phone), !running);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "";
      setError(message || translate(running ? "Could not stop this profile. Try again." : "Could not start this phone. Try again."));
    }
  };
  return <article className="live-session-card cloud-phone-card">
    <button type="button" className="live-session-open" aria-label={translate("Open %1", phone.name)} onClick={onOpen}>
      {running ? <SessionPreview session={session} /> : <div className="live-session-preview"><span>
        <Glyph name="phone" size={26} />{translate(busy ? STATUS_LABELS[status] : "Stopped · Click to open")}</span></div>}
      <span className="live-session-card-label">
        <strong>{phone.name}</strong>
        <small>{translate(STATUS_LABELS[error ? "error" : status])}{folder ? ` · ${folder}` : ""}</small>
        {/* Always three lines, so cards keep one height whatever this line holds. */}
        {error ? <Tooltip content={error}><small className="cloud-phone-error" role="alert">{error}</small></Tooltip>
          : <small aria-hidden={!inChat}>{inChat ? translate("Used in chat") : "\u00a0"}</small>}
      </span>
    </button>
    <IconButton className="profile-card-settings" appearance="plain" size="small" disabled={busy}
      label={translate(running ? "Stop" : "Start") + ` · ${phone.name}`} onClick={() => void toggle()}>
      <Glyph name={running ? "square" : "play"} size={15} />
    </IconButton>
  </article>;
}

function CloudPhonesEmpty({ title, text, action }: { title: string; text?: string; action: ReactNode }) {
  return <div className="cloud-phones-empty">
    <Glyph name="phone" size={24} />
    <strong>{title}</strong>
    {text && <p>{text}</p>}
    {action}
  </div>;
}
