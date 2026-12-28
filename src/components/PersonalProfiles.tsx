import { getLanguage, translate } from "../shared/lib/i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Archive, Check, Download, Ellipsis, FolderKey, KeyRound, Lock, LockOpen, Monitor, Pencil, ScanSearch, Trash2, TriangleAlert, X } from "lucide-react";
import { Menu, MenuItem, MenuTrigger, Popover, Pressable } from "react-aria-components";
import { invoke } from "../electronBridge";
import { useStore } from "../store";
import { Button, Dialog, glassSurfaceClassName, IconButton } from "../shared/ui";
import { PersonalImport, shortLabels, type Category, type PersonalProfile as Profile } from "./PersonalImport";
import { BrowserMark } from "./BrowserMark";

/** Profiles shown before "Show more", and how many each press adds. */
const STEP = 3;

const formatDate = (iso?: string) => {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(getLanguage(), { day: "numeric", month: "short" });
};
const formatSize = (bytes: number) => {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return value.toLocaleString(getLanguage(), { maximumFractionDigits: unit ? 1 : 0 }) + " " + units[unit];
};
// Where a profile came from: the browser it was scanned from, else how it was created.
function origin(p: Profile) {
  if (p.source?.browser) return p.source.browser;
  if (p.via === "archive") return translate("Restored");
  if (p.via === "bookmarks") return translate("Bookmarks file");
  return translate("This device");
}
function dataChips(p: Pick<Profile, "imported" | "counts">) {
  return p.imported.map(kind => {
    const count = p.counts?.[kind];
    return translate(shortLabels[kind]) + (typeof count === "number" ? " " + count.toLocaleString(getLanguage()) : "");
  });
}

export function PersonalProfiles({ owner }: { owner: string }) {
  const workspaceId = useStore(s => s.activeWorkspaceId);
  const [profiles,setProfiles] = useState<Profile[]>([]);
  const [form,setForm] = useState(false);
  const [initialSource,setInitialSource] = useState<string>();
  const [scanning,setScanning] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [recovery,setRecovery] = useState<string>();
  const [passwords,setPasswords] = useState<{id: string; count?: number; file?: string}>();
  const [renaming,setRenaming] = useState<{id: string; value: string}>();
  const [confirm,setConfirm] = useState<string>();
  const [shown,setShown] = useState(STEP);
  const [revealFrom,setRevealFrom] = useState(Infinity);
  const mac = (window.nextbrowser?.platform ?? (/Mac/.test(navigator.platform) ? "darwin" : "")) === "darwin";
  const generation = useRef(0);
  const scope = { workspaceId, owner: "account/" + owner };
  // Newest imports first; profiles from before import dates keep their order at the end.
  const sorted = useMemo(() => [...profiles].sort((a, b) => (b.importedAt ?? "").localeCompare(a.importedAt ?? "")), [profiles]);
  useEffect(() => {
    let alive = true;
    generation.current++;
    setProfiles([]); setRecovery(undefined); setPasswords(undefined); setRenaming(undefined); setConfirm(undefined); setForm(false); setInitialSource(undefined);
    setBusy(false); setNotice(""); setError(""); setShown(STEP); setRevealFrom(Infinity);
    // Let the shell publish its account/workspace scope in this React commit first.
    let revision = 0;
    async function refresh() {
      const ticket = ++revision;
      try {
        const list = await invoke<Profile[]>("personal_profiles_list", { workspaceId, owner: "account/" + owner });
        if (!alive || ticket !== revision) return;
        setProfiles(list);
      } catch (e) { if (alive) setError(e instanceof Error ? e.message : translate("Could not load personal profiles.")); }
    }
    if (workspaceId) void Promise.resolve().then(() => { if (alive) return refresh(); });
    const unsubscribe = window.nextbrowser?.on("personal-profiles:changed", refresh);
    return () => { alive = false; generation.current++; unsubscribe?.(); };
  }, [workspaceId, owner]);
  const save = (profile: Profile) => setProfiles(list => [...list.filter(p => p.id !== profile.id), profile]);
  async function run(action: "open" | "backup" | "restore", id?: string) {
    const seq = generation.current;
    setBusy(true); setError(""); setNotice("");
    try {
      const args = {...scope,id};
      if (action === "open") { await invoke("personal_profiles_open",args); return; }
      const profile = await invoke<Profile | null>("personal_profiles_" + action,args);
      if (seq !== generation.current || !profile) return;
      save(profile);
      setForm(false);
      if (action === "restore") { setNotice(translate("Restored into a separate profile.")); setRenaming({id:profile.id,value:profile.name}); }
      else if (profile.backup) setRecovery(profile.id);
    } catch (e) { if (seq === generation.current) setError(e instanceof Error ? e.message : translate("Could not open the profile.")); }
    finally { if (seq === generation.current) setBusy(false); }
  }
  // Safari keeps passwords in the iCloud Keychain, so they arrive as a CSV the person exports.
  async function passwordStep(action: "open_passwords_app" | "import_passwords" | "trash_passwords_file", id: string) {
    const seq = generation.current;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await invoke<{count: number; file: string} | boolean | null>("personal_profiles_" + action,{...scope,id});
      if (seq !== generation.current) return;
      if (action === "import_passwords" && result && typeof result === "object") setPasswords({id,...result});
      if (action === "trash_passwords_file") { setPasswords({id}); if (result) setNotice(translate("The passwords file was moved to the Trash.")); }
    } catch (e) { if (seq === generation.current) setError(e instanceof Error ? e.message : translate("Could not import passwords.")); }
    finally { if (seq === generation.current) setBusy(false); }
  }
  async function rename() {
    if (!renaming) return;
    const seq = generation.current, {id,value} = renaming;
    setBusy(true); setError(""); setNotice("");
    try {
      const profile = await invoke<Profile>("personal_profiles_rename",{...scope,id,name:value});
      if (seq !== generation.current) return;
      setProfiles(list => list.map(p => p.id === profile.id ? {...p,...profile} : p));
      setRenaming(undefined);
    } catch (e) { if (seq === generation.current) setError(e instanceof Error ? e.message : translate("Could not rename the profile.")); }
    finally { if (seq === generation.current) setBusy(false); }
  }
  // The profile folder holds its encrypted archive, so both go to the Trash together.
  async function remove(id: string) {
    const seq = generation.current;
    setBusy(true); setError(""); setNotice("");
    try {
      await invoke("personal_profiles_delete",{...scope,id});
      if (seq !== generation.current) return;
      setProfiles(list => list.filter(p => p.id !== id));
      setConfirm(undefined);
    } catch (e) { if (seq === generation.current) { setConfirm(undefined); setError(e instanceof Error ? e.message : translate("Could not delete.")); } }
    finally { if (seq === generation.current) setBusy(false); }
  }
  function openImport(source?: string) {
    setInitialSource(source);
    setError("");
    setForm(true);
  }
  const visible = sorted.slice(0, Math.max(shown, STEP));
  const more = Math.min(STEP, sorted.length - visible.length);
  const recoveryProfile = profiles.find(p => p.id === recovery && p.backup);
  const confirmProfile = profiles.find(p => p.id === confirm);
  return <section className="personal-profiles account-network-section">
    <header><h3>{translate("Personal browser profiles")}{profiles.length > 0 && <span className="personal-profiles-count">{profiles.length}</span>}</h3>
      <Button className="personal-import-trigger" disabled={busy || scanning || !workspaceId}
        aria-haspopup="dialog" aria-expanded={form} onClick={() => openImport()}>
        <Download size={14} aria-hidden="true"/>{translate("Import browser data")}
      </Button>
    </header>
    {form && workspaceId && (
      <Dialog title={translate("Import browser data")} closeLabel={translate("Close import")}
        className="account-import-dialog" dismissible={!busy && !scanning} onClose={() => { setForm(false); setError(""); }}>
        <PersonalImport workspaceId={workspaceId} owner={owner} initialSource={initialSource} disabled={busy}
          onBusy={setScanning} onRestore={() => void run("restore")} onSaved={(profile,askName) => {
            save(profile); setError(""); setNotice("");
            if (askName) { setForm(false); setRenaming({id:profile.id,value:profile.name}); }
          }}/>
        {error && <p role="alert">{error}</p>}
      </Dialog>
    )}
    <ul className="personal-profile-list" aria-label={translate("Personal browser profiles")}>
      {visible.map((p, index) => {
        const backedUp = !!p.backup && !p.pendingBackup;
        const date = formatDate(p.importedAt);
        return <li key={p.id} className={index >= revealFrom ? "personal-profile-item is-revealed" : "personal-profile-item"}>
          <div className="personal-profile-row">
            <span className="personal-profile-mark">{p.source?.browser ? <BrowserMark browser={p.source.browser} size={17}/> : <Monitor size={17} aria-hidden="true"/>}</span>
            <div className="personal-profile-main">
              {renaming?.id === p.id ? <form className="personal-profile-rename" onSubmit={event => { event.preventDefault(); void rename(); }}>
                <input className="shared-text-field" aria-label={translate("Profile name")} autoFocus maxLength={80} required value={renaming.value} disabled={busy}
                  onFocus={event => event.target.select()} onChange={event => setRenaming({id:p.id,value:event.target.value})}
                  onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); setRenaming(undefined); } }}/>
                <IconButton label={translate("Save")} size="small" appearance="plain" disabled={busy || !renaming.value.trim()} onClick={() => void rename()}><Check size={15}/></IconButton>
                <IconButton label={translate("Cancel")} size="small" appearance="plain" onClick={() => setRenaming(undefined)}><X size={14}/></IconButton>
              </form> : <div className="personal-profile-title">
                <strong>{p.name}</strong><small>{[origin(p), date].filter(Boolean).join(" · ")}</small>
              </div>}
              {p.imported.length > 0 && <div className="personal-profile-chips">{dataChips(p).map(chip => <span key={chip}>{chip}</span>)}</div>}
            </div>
            <button type="button" className={"personal-profile-backup" + (backedUp ? " is-saved" : "")} disabled={busy || scanning}
              onClick={() => backedUp ? setRecovery(p.id) : void run("backup", p.id)}>
              {backedUp ? <Lock size={13} aria-hidden="true"/> : <LockOpen size={13} aria-hidden="true"/>}
              {backedUp ? translate("Backup") : translate("No backup")}
            </button>
            <Button className="personal-profile-open" disabled={busy || scanning} onClick={() => void run("open", p.id)}>{translate("Open")}</Button>
            <MenuTrigger>
              <Pressable>
                <IconButton appearance="plain" size="small" label={translate("Actions for %1", p.name)} hint={translate("Profile actions")}>
                  <Ellipsis size={18} aria-hidden="true"/>
                </IconButton>
              </Pressable>
              <Popover placement="bottom end" offset={4} className={`${glassSurfaceClassName} personal-profile-menu`}>
                <Menu aria-label={translate("Actions for %1", p.name)}>
                  <MenuItem textValue="Rename" isDisabled={busy || scanning} onAction={() => { setError(""); setRenaming({id:p.id,value:p.name}); }}>
                    <Pencil/>{translate("Rename")}</MenuItem>
                  <MenuItem textValue="Scan browser data" isDisabled={busy || scanning} onAction={() => openImport(p.source?.id)}>
                    <ScanSearch/>{translate("Scan browser data…")}</MenuItem>
                  <MenuItem textValue="Import passwords" isDisabled={busy || scanning} onAction={() => setPasswords(passwords?.id === p.id ? undefined : {id:p.id})}>
                    <KeyRound/>{passwords?.id === p.id ? translate("Hide password import") : translate("Import passwords (CSV)…")}</MenuItem>
                  {backedUp && <MenuItem textValue="Recovery files" onAction={() => setRecovery(p.id)}>
                    <FolderKey/>{translate("Recovery files")}</MenuItem>}
                  {!backedUp && <MenuItem isDisabled={busy} textValue={p.pendingBackup ? "Finish backup" : "Create encrypted archive"} onAction={() => void run("backup", p.id)}>
                    <Archive/>{p.pendingBackup ? translate("Finish backup") : translate("Create encrypted archive")}
                  </MenuItem>}
                  <MenuItem className="personal-profile-menu-danger" textValue="Delete profile" isDisabled={busy || scanning} onAction={() => setConfirm(p.id)}>
                    <Trash2/>{translate("Delete profile")}</MenuItem>
                </Menu>
              </Popover>
            </MenuTrigger>
          </div>
          {passwords?.id === p.id && <section className="personal-passwords" aria-label={translate("Import passwords (CSV)…")}>
            <p>{translate("Passwords come from a CSV export: other apps cannot read the iCloud Keychain.")}</p>
            {mac && <div><span>{translate("1. Passwords → File → Export All Passwords.")}</span>
              <Button disabled={busy} onClick={() => void passwordStep("open_passwords_app",p.id)}>{translate("Open Passwords")}</Button></div>}
            <div><span>{translate("2. Choose the CSV, then pick it again in the browser that opens.")}</span>
              <Button disabled={busy} onClick={() => void passwordStep("import_passwords",p.id)}>{translate("Choose CSV file…")}</Button></div>
            {passwords.count !== undefined && <div><span>{translate("Found %1 passwords. Delete the CSV after the import: it is not encrypted.",passwords.count.toLocaleString(getLanguage()))}</span>
              <Button disabled={busy} onClick={() => void passwordStep("trash_passwords_file",p.id)}>{translate("Move file to Trash")}</Button></div>}
          </section>}
        </li>;
      })}
    </ul>
    {sorted.length > STEP && <button type="button" className="personal-profile-more" onClick={() => {
      if (more > 0) { setRevealFrom(visible.length); setShown(visible.length + more); }
      else { setRevealFrom(Infinity); setShown(STEP); }
    }}>{more > 0 ? translate("Show %1 more", more) : translate("Show less")}</button>}
    {confirmProfile && <Dialog title={translate("Delete profile?")}
      className="personal-confirm-dialog" dismissible={!busy} onClose={() => setConfirm(undefined)}>
      <p>{translate("“%1” and its backup will move to the Trash.", confirmProfile.name)}</p>
      <div className="personal-confirm-actions">
        <Button disabled={busy} onClick={() => setConfirm(undefined)}>{translate("Cancel")}</Button>
        <Button className="primary danger" disabled={busy} onClick={() => void remove(confirmProfile.id)}>{translate("Delete")}</Button>
      </div>
    </Dialog>}
    {recoveryProfile && <RecoveryDialog scope={scope} profile={recoveryProfile} onClose={() => setRecovery(undefined)}/>}
    {notice && <p role="status">{notice}</p>}{!form && error && <p role="alert">{error}</p>}
  </section>;
}

// A long folder path shows two lines ending in "…"; pressing it shows the whole path.
function RecoveryPath({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null);
  const [expanded,setExpanded] = useState(false);
  const [overflow,setOverflow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && !expanded) setOverflow(element.scrollHeight > element.clientHeight + 1);
  }, [text, expanded]);
  const className = "personal-recovery-path" + (expanded ? "" : " is-clamped");
  if (!overflow) return <span ref={ref} className={className}>{text}</span>;
  return <button type="button" ref={ref as RefObject<HTMLButtonElement>} className={className} aria-expanded={expanded}
    onClick={() => setExpanded(value => !value)}>{text}</button>;
}

interface RecoveryFile { name: string; path: string; folder?: string; size: number }
interface RecoveryInfo { archive?: RecoveryFile; key?: RecoveryFile; backedUpAt?: string; imported: Category[]; counts: Partial<Record<Category, number>> }

function RecoveryDialog({ scope, profile, onClose }: { scope: Record<string, unknown>; profile: Profile; onClose: () => void }) {
  const [info,setInfo] = useState<RecoveryInfo>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    invoke<RecoveryInfo>("personal_profiles_recovery_info",{...scope,id:profile.id})
      .then(result => { if (alive) setInfo(result); })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : translate("Could not read the recovery files.")); });
    return () => { alive = false; };
  // The dialog belongs to one profile; reopening it reloads the files.
  }, [profile.id]);
  async function act(command: "reveal" | "save_recovery", file: "archive" | "key") {
    setBusy(true); setError("");
    try { await invoke("personal_profiles_" + command,{...scope,id:profile.id,file}); }
    catch (e) { setError(e instanceof Error ? e.message : translate("Could not open the file.")); }
    finally { setBusy(false); }
  }
  const files: [("archive" | "key"), string, RecoveryFile | undefined, string?][] = [
    ["archive", translate("Encrypted archive"), info?.archive],
    ["key", translate("Recovery key"), info?.key, translate("One key for every profile of this account.")],
  ];
  const date = formatDate(info?.backedUpAt ?? profile.backedUpAt);
  return <Dialog title={translate("Recovery files")} className="personal-recovery-dialog" onClose={onClose}>
    <div className="personal-recovery-head">
      <span className="personal-profile-mark">{profile.source?.browser ? <BrowserMark browser={profile.source.browser} size={18}/> : <Monitor size={18} aria-hidden="true"/>}</span>
      <div><strong>{profile.name}</strong><small>{[origin(profile), date && translate("backup of %1", date)].filter(Boolean).join(" · ")}</small></div>
    </div>
    <p className="personal-recovery-lead">{translate("The archive opens only with this key. Copy both to a drive or cloud folder, kept apart, so the profile survives a lost disk.")}</p>
    {files.map(([kind, title, file, note]) => <div key={kind} className="personal-recovery-file">
      <span className="personal-recovery-icon">{kind === "key" ? <KeyRound size={17} aria-hidden="true"/> : <Archive size={17} aria-hidden="true"/>}</span>
      <div>
        <strong>{title}</strong>
        {file ? <div className="personal-recovery-location">
          <span className="personal-recovery-name">{file.name}<span> · {formatSize(file.size)}</span></span>
          <RecoveryPath text={file.folder ?? file.path}/>
        </div> : <small>{info ? translate("File not found. Use your saved copy.") : translate("Loading…")}</small>}
        {note && <small>{note}</small>}
        <div className="personal-recovery-actions">
          <Button disabled={busy || !file} onClick={() => void act("reveal", kind)}>{translate("Show in folder")}</Button>
          <Button disabled={busy || !file} onClick={() => void act("save_recovery", kind)}>{translate("Copy to…")}</Button>
        </div>
      </div>
    </div>)}
    {info && info.imported.length > 0 && <div className="personal-profile-chips"><small>{translate("In the backup:")}</small>{dataChips(info).map(chip => <span key={chip}>{chip}</span>)}</div>}
    <p className="personal-recovery-warning"><TriangleAlert size={15} aria-hidden="true"/>{translate("A lost key cannot be recovered.")}</p>
    {error && <p role="alert">{error}</p>}
    <div className="personal-recovery-footer"><Button className="primary" onClick={onClose}>{translate("Done")}</Button></div>
  </Dialog>;
}
