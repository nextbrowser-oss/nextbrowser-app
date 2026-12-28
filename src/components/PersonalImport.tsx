import { translate } from "../shared/lib/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { ArchiveRestore, Bookmark, Check, ChevronRight, Clock3, Cookie, Download, FileUp, FolderOpen, Image, ListChecks, Loader, PanelsTopLeft, RefreshCw, TrendingUp, TriangleAlert } from "lucide-react";
import { invoke } from "../electronBridge";
import { Button } from "../shared/ui";
import { BrowserMark } from "./BrowserMark";

export const categories = { bookmarks: "Bookmarks", history: "Browsing and download history", tabs: "Open tabs", favicons: "Site icons", topSites: "Frequently visited sites", cookies: "Signed-in sites (cookies)" };
export type Category = keyof typeof categories;
/** Short names for the data chips of an imported profile. */
export const shortLabels: Record<Category,string> = { bookmarks: "Bookmarks", history: "History", tabs: "Tabs", favicons: "Icons", topSites: "Top sites", cookies: "Sign-ins" };
export interface PersonalProfile {
  id: string; name: string; imported: Category[];
  source?: {id: string; browser?: string; name?: string};
  importedAt?: string; backedUpAt?: string; via?: "archive" | "bookmarks";
  /** The ClawBrowser profile in Processes that runs this personal profile. */
  process?: string;
  backup?: {archivePath: string; keyPath: string};
  pendingBackup?: boolean;
  counts?: Partial<Record<Category,number>>;
}
interface Source {
  id: string; browser: string; name: string;
  previouslyImported?: boolean;
  items: Partial<Record<Category,{busy?: boolean; imported: boolean; updated?: boolean; unreadable?: boolean}>>;
}
/** What became of the Processes profile made right after the last import. */
export interface ProcessNote { state: "creating" | "done" | "failed"; name?: string }
interface Props {
  workspaceId: string; owner: string; initialSource?: string; disabled: boolean; processNote?: ProcessNote;
  /** askName: the import chose the name itself, so the person is offered to rename it. */
  onSaved: (profile: PersonalProfile, askName?: boolean) => void; onRestore: () => void; onBusy: (pending: boolean) => void;
}
const kinds = Object.keys(categories) as Category[];
const categoryIcons = { bookmarks:Bookmark, history:Clock3, tabs:PanelsTopLeft, favicons:Image, topSites:TrendingUp, cookies:Cookie };
const limited = (browser?: string) => browser === "Firefox" || browser === "Safari";
export const categoryLabel = (kind:Category,browser?:string) => limited(browser) && kind === "history" ? "Browsing history" : categories[kind];
const label = (s: Source) => s.browser + " · " + s.name;
const readyCount = (s: Source) => Object.values(s.items).filter(item => item && !item.busy && !item.unreadable && !item.imported).length;

export function PersonalImport({workspaceId,owner,initialSource,disabled,processNote,onSaved,onRestore,onBusy}: Props) {
  const [sources,setSources] = useState<Source[]>([]);
  const [active,setActive] = useState("");
  const [name,setName] = useState("");
  const [selected,setSelected] = useState<Category[]>([]);
  const [pending,setPending] = useState(true);
  const [error,setError] = useState("");
  const [unavailable,setUnavailable] = useState<string[]>([]);
  const [needsAccess,setNeedsAccess] = useState<string[]>([]);
  const [importing,setImporting] = useState(false);
  const [done,setDone] = useState<PersonalProfile | null>(null);
  const generation = useRef(0);
  const statusId = useId();
  const scope = {workspaceId,owner:"account/"+owner};
  const source = sources.find(s => s.id === active);
  const locked = pending || disabled;
  // Data the chosen browser can give, and of it what can still be imported now.
  const shownKinds = source ? kinds.filter(kind => limited(source.browser)
    ? ["bookmarks","history","tabs"].includes(kind) || (source.browser === "Safari" && kind === "cookies")
    : kind !== "cookies") : [];
  const importable = shownKinds.filter(kind => { const item = source?.items[kind]; return !!item && !item.busy && !item.unreadable && !item.imported; });
  const allSelected = importable.length > 0 && importable.every(kind => selected.includes(kind));
  useEffect(() => { onBusy(pending); return () => onBusy(false); }, [pending,onBusy]);
  function choose(s?: Source) {
    setActive(s?.id ?? ""); setName(s ? label(s).slice(0,80) : ""); setSelected([]);
  }
  async function scan(preferred?: string) {
    const ticket = ++generation.current;
    setPending(true); setError("");
    try {
      const result = await invoke<{sources:Source[];unavailable:string[];needsAccess:string[]}>("personal_profiles_scan",scope);
      if (ticket !== generation.current) return;
      const ranked = [...result.sources].sort((a,b) => readyCount(b) - readyCount(a));
      setSources(ranked); setUnavailable(result.unavailable); setNeedsAccess(result.needsAccess);
      choose(ranked.find(s => s.id === preferred) ?? ranked[0]);
    } catch (e) { if (ticket === generation.current) setError((e as Error).message); }
    finally { if (ticket === generation.current) setPending(false); }
  }
  useEffect(() => {
    void scan(initialSource);
    return () => { generation.current++; };
  }, [workspaceId,owner,initialSource]); // A new account starts a separate scan.
  async function pickFolder() {
    const ticket = ++generation.current;
    setPending(true); setError(""); setDone(null);
    try {
      const picked = await invoke<Source | null>("personal_profiles_choose_source",scope);
      if (ticket !== generation.current || !picked) return;
      setSources(list => [...list.filter(s => s.id !== picked.id),picked]); choose(picked);
    } catch (e) { if (ticket === generation.current) setError((e as Error).message); }
    finally { if (ticket === generation.current) setPending(false); }
  }
  async function importFile() {
    const ticket = ++generation.current;
    setPending(true); setError(""); setDone(null);
    try {
      const profile = await invoke<PersonalProfile | null>("personal_profiles_import_bookmarks_file",scope);
      if (ticket === generation.current && profile) { onSaved(profile,true); setDone(profile); }
    } catch (e) { if (ticket === generation.current) setError((e as Error).message); }
    finally { if (ticket === generation.current) setPending(false); }
  }
  async function save() {
    if (locked || !source || !selected.length) return;
    const ticket = ++generation.current;
    setPending(true); setError(""); setDone(null); setImporting(true);
    try {
      const profile = await invoke<PersonalProfile>("personal_profiles_import_source",{...scope,sourceId:source.id,selected,name});
      if (ticket !== generation.current) return;
      onSaved(profile); setDone(profile); setImporting(false);
      await scan(source.id);
    } catch (e) { if (ticket === generation.current) setError((e as Error).message); }
    finally { setImporting(false); if (ticket === generation.current) setPending(false); }
  }

  return <form className="personal-import" tabIndex={-1} data-autofocus aria-label={translate("Import browser data")} aria-busy={pending} onSubmit={e => { e.preventDefault(); void save(); }}>
    <div className="personal-profile-actions">
      <Button disabled={locked} onClick={() => void scan(active)}><RefreshCw/>{translate("Scan again")}</Button>
      <Button disabled={locked} onClick={() => void pickFolder()}><FolderOpen/>{translate("Choose another folder…")}</Button>
      <Button disabled={locked} onClick={() => void importFile()}><FileUp/>{translate("Import bookmarks file…")}</Button>
      <Button disabled={locked} onClick={onRestore}><ArchiveRestore/>{translate("Restore from archive…")}</Button>
    </div>
    {unavailable.length > 0 && <p>{translate("Could not scan")} {unavailable.join(", ")}.</p>}
    {needsAccess.length > 0 && <p>{translate("Allow Full Disk Access for NextBrowser to import from %1, then reopen NextBrowser.",needsAccess.join(", "))}{" "}
      <Button disabled={locked} onClick={() => void invoke("personal_profiles_open_privacy",scope)}>{translate("Open System Settings")}</Button></p>}
    {source ? <div className="personal-source-layout">
      <div className="personal-source-column">
        <h4>{translate("Browser profiles")} <span>{sources.length}</span></h4>
        <ul aria-label={translate("Browser profiles on this device")} className="personal-source-list">
          {sources.map(s => {
            return <li key={s.id}><button type="button" aria-pressed={s.id === active} disabled={locked}
              onClick={() => { if (s.id !== active) choose(s); setError(""); }}>
              <BrowserMark browser={s.browser} size={17}/>
              <span><strong>{s.name}</strong><small>{s.browser} · {readyCount(s)} {translate("available")}</small></span>
              {s.previouslyImported || Object.values(s.items).some(item => item?.imported)
                ? <small className="personal-imported-badge"><Check size={12} aria-hidden="true"/>{translate("Imported")}</small>
                : s.id === active && <ChevronRight size={15} aria-hidden="true"/>}
            </button></li>;
          })}
        </ul>
      </div>
      <div className="personal-source-detail">
        <fieldset className="personal-source-items">
          <legend>{translate("Data to import")}</legend>
          {importable.length > 1 && <label className="personal-data-row personal-data-all">
            <ListChecks size={15} aria-hidden="true"/><span>{translate("Import everything")}</span><small>{translate("%1 of %2", selected.length, importable.length)}</small>
            <span className="toggle"><input type="checkbox" role="switch" aria-label={translate("Import everything")}
              disabled={locked} checked={allSelected} onChange={e => setSelected(e.target.checked ? importable : [])}/>
              <span className="toggle-track"><span className="toggle-knob"/></span>
            </span>
          </label>}
          {shownKinds.map(kind => {
            const item = source.items[kind];
            const title = translate(categoryLabel(kind,source.browser));
            const status = translate(!item ? "No data found" : item.imported ? "Imported" : item.unreadable ? "Unreadable" : item.busy ? "Close browser and rescan" : item.updated ? "Changed since import" : "Available");
            const Icon = categoryIcons[kind];
            return <label key={kind} className="personal-data-row">
              <Icon size={15} aria-hidden="true"/><span>{title}</span><small id={statusId + kind}>{status}</small>
              <span className="toggle"><input type="checkbox" role="switch" aria-label={title} aria-describedby={statusId + kind}
                disabled={locked || !item || item.busy || item.unreadable || item.imported} checked={!!item?.imported || selected.includes(kind)}
                onChange={e => { const checked = e.target.checked; setSelected(list => checked ? [...list,kind] : list.filter(k => k !== kind)); }}/>
                <span className="toggle-track"><span className="toggle-knob"/></span>
              </span>
            </label>;
          })}
        </fieldset>
        <label className="personal-profile-name">{translate("New personal profile name")}<input className="shared-text-field" maxLength={80} required value={name} disabled={locked} onChange={e => setName(e.target.value)}/>
        </label>
        <div className="personal-import-footer">
          <p>{selected.includes("cookies") ? translate("Only on this device, encrypted. Sites stay signed in.") : translate("Only on this device, encrypted.")}</p>
          <Button type="submit" className="primary personal-import-submit" disabled={locked || !name.trim() || !selected.length}><Download/><span>{importing ? translate("Importing…") : translate("Import selected data")}</span></Button>
        </div>
      </div>
    </div> : <p>{pending ? translate("Scanning local browser profiles…") : translate("No browser profiles found. Choose a Firefox or Chromium profile folder to scan.")}</p>}
    <p role="status" className="personal-import-done">{done && <><Check size={14} aria-hidden="true"/><span>{translate("Imported into %1:",done.name)}{" "}
      {done.imported.map(k => translate(categoryLabel(k,done.source?.browser)) + " — " + (done.counts?.[k]?.toLocaleString() ?? "✓")).join(" · ")}</span></>}</p>
    {done && processNote && <p className={"personal-import-done personal-import-process" + (processNote.state === "failed" ? " is-failed" : "")} role="status">
      {processNote.state === "creating" ? <Loader size={14} aria-hidden="true"/> : processNote.state === "done" ? <Check size={14} aria-hidden="true"/> : <TriangleAlert size={14} aria-hidden="true"/>}
      <span>{processNote.state === "creating" ? translate("Creating a ClawBrowser profile in Processes…")
        : processNote.state === "done" ? translate("Profile “%1” created in Processes: ClawBrowser, no proxy.", processNote.name ?? "")
        : translate("The profile could not be added to Processes.")}</span>
    </p>}
    {error && <p role="alert">{error}</p>}
  </form>;
}
