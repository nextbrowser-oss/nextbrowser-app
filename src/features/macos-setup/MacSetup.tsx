import { useEffect, useState } from "react";
import { Button, Dialog, Tooltip } from "../../shared/ui";
import { matchLanguage } from "../../shared/lib/i18n";

import { SetupHeader } from "./SetupHeader";

type Phase = "account" | "options" | "install" | "installed" | "survey" | "saving" | "done";
type State = {
  phase: Phase; directory: string; localBrowsers: boolean; runtimes: string[]; checks: string[]; current: string;
  waiting: boolean; error: string; language: string; diagnostics: boolean; testing: boolean;
  download?: Download | null; sizes?: Record<string, number>; stopping?: boolean; results?: Record<string, BrowserResult>;
};
type Download = { step: string; phase: string; receivedBytes?: number; totalBytes?: number; bytesPerSecond?: number; stalled: boolean };
type BrowserResult = "installed" | "updated" | "existing";
declare global { interface Window { macSetup(action: string, value?: unknown): Promise<State> } }

const dictionaries = import.meta.glob<Record<string, string>>("../../../build/windows-setup-locales/*.json", { eager: true, import: "default" });
const intelNote: Record<string, string> = {
  en: "Local browser profiles are unavailable on Intel Macs in this preview.",
  ru: "В этой версии локальные браузерные профили недоступны на Mac с Intel.",
  de: "Lokale Browserprofile sind in dieser Vorschau auf Intel-Macs nicht verfügbar.",
  ja: "このプレビュー版では、Intel Mac でローカルのブラウザープロファイルを使用できません。",
  zh: "此预览版暂不支持在 Intel Mac 上使用本地浏览器配置文件。",
  uk: "У цій версії локальні профілі браузера недоступні на Mac з Intel.",
  vi: "Bản xem trước này chưa hỗ trợ hồ sơ trình duyệt cục bộ trên máy Mac dùng chip Intel.",
  tr: "Bu önizleme sürümünde Intel Mac’lerde yerel tarayıcı profilleri kullanılamaz.",
};
const names: Record<string, string> = { clawbrowser: "Clawbrowser", camoufox: "Camoufox", dasbrowser: "DasBrowser" };
const resultLabels: Record<BrowserResult, string> = { installed: "Installed", updated: "Updated", existing: "Already installed" };
const megabytes = (bytes: number) => bytes >= 1 << 30 ? (bytes / (1 << 30)).toFixed(2) + " GB" : Math.round(bytes / (1 << 20)) + " MB";
const size = (bytes: number | undefined) => bytes ? <span className="setup-size">{megabytes(bytes)}</span> : null;
const sources = ["From a friend", "I work on this product", "X (Twitter)", "Discord", "Other"];
const headings: Record<Phase, string> = { account: "Welcome to Nextbrowser", options: "Install Nextbrowser", install: "Installing Nextbrowser", installed: "Installation complete",
  survey: "How did you hear about us?", saving: "How did you hear about us?", done: "Nextbrowser is ready" };

export function MacSetup() {
  const [state, setState] = useState<State | null>(null);
  const [lang, setLang] = useState("en");
  const [optional, setOptional] = useState<string[]>([]);
  const [diagnostics, setDiagnostics] = useState(true);
  const [confirmOff, setConfirmOff] = useState(false);
  const [source, setSource] = useState("");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  const dict = dictionaries["../../../build/windows-setup-locales/" + lang + ".json"] ?? {};
  const t = (key: string) => dict[key] || key;

  useEffect(() => {
    window.macSetup("state").then(initial => {
      setState(initial); setDiagnostics(initial.diagnostics);
      setOptional(initial.runtimes.filter(id => id !== "clawbrowser"));
      const selected = matchLanguage([localStorage.getItem("nb.setup.language") || initial.language]);
      setLang(selected); document.documentElement.lang = selected;
    }).catch(() => setProblem(true));
  }, []);
  useEffect(() => {
    if (!state?.waiting && state?.phase !== "install") return;
    let active = true, reading = false;
    const timer = setInterval(async () => {
      if (reading) return;
      reading = true;
      try { const result = await window.macSetup(state.waiting ? "poll" : "state"); if (active) setState(result); }
      catch { if (active) setProblem(true); }
      finally { reading = false; }
    }, 650);
    return () => { active = false; clearInterval(timer); };
  }, [state?.waiting, state?.phase]);
  // The component sizes arrive once the options step opens.
  const needSizes = state?.phase === "options" && state.localBrowsers && !Object.keys(state.sizes ?? {}).length;
  useEffect(() => {
    if (!needSizes) return;
    let active = true;
    window.macSetup("sizes").then(result => { if (active && result.sizes) setState(prev => prev && { ...prev, sizes: result.sizes }); }).catch(() => undefined);
    return () => { active = false; };
  }, [needSizes]);
  async function act(action: string, value?: unknown) {
    if (busy) return;
    setBusy(true); setProblem(false);
    if (action === "install" && state) setState({ ...state, phase: "install", current: "app", checks: [], error: "" });
    try { setState(await window.macSetup(action, value)); } catch { setProblem(true); }
    finally { setBusy(false); }
  }
  const phase = state?.phase ?? "account";
  const survey = phase === "survey" || phase === "saving";
  const checks = state?.checks ?? [];
  const setupError = state?.error || (problem ? "Setup needs attention" : "");
  const accountStatus = state?.waiting ? "Waiting for confirmation in your browser…" : busy ? "Opening sign-in…" : "";
  const installStatus = state && (names[state.current] ? t("Installing browsers…")
    : t(state.current === "account" ? "Connecting your account…" : "Unpacking the application…"));
  // One line per browser: waiting, downloaded / total and speed, installing, checking, done.
  function browserStatus(id: string) {
    if (!state) return null;
    if (checks.includes(id)) return <span className="setup-browser-done">✓ {t(resultLabels[state.results?.[id] ?? "installed"])}</span>;
    if (state.current !== id) return <span className="setup-browser-wait">{t("Waiting")}</span>;
    const download = state.download?.step === id ? state.download : undefined;
    if (state.testing || download?.phase === "verifying") return <span>{t("Checking…")}</span>;
    if (download?.phase === "downloading" && download.receivedBytes !== undefined) {
      const amount = megabytes(download.receivedBytes) + (download.totalBytes ? " / " + megabytes(download.totalBytes) : "");
      const speed = download.stalled ? t("Waiting for network…")
        : download.bytesPerSecond !== undefined ? (download.bytesPerSecond / (1 << 20)).toFixed(1) + " MB/s" : "";
      return <span>{amount}{speed && " · " + speed}</span>;
    }
    // Camoufox "preparing" builds its Python environment, which is part of installing it.
    if (download?.phase === "installing" || (download?.phase === "preparing" && id === "camoufox")) return <span>{t("Installing…")}</span>;
    return <span>{t("Preparing…")}</span>;
  }

  return <main className="setup-shell">
    <div className="setup-wallpaper" aria-hidden="true"><span className="setup-mark" /></div>
    <SetupHeader lang={lang} t={t} onHelp={contact => void act("help", contact)} onLanguage={next => {
      setLang(next); document.documentElement.lang = next; localStorage.setItem("nb.setup.language", next);
    }} />
    <section className="setup-content" aria-labelledby="setup-heading" aria-busy={!state}>
      <h1 id="setup-heading">{t(headings[phase])}</h1>
      {state && phase === "account" && <p>{t("Sign in or create an account, then choose where to install Nextbrowser.")}</p>}
      {state && phase === "options" && <>
        <div className="setup-folder">
          <div className="setup-label">{t("Installation folder")}</div>
          <div className="setup-path"><span>{state.directory}</span>
            <Button disabled={busy} onClick={() => void act("folder")}>{t("Browse…")}</Button>
          </div>
        </div>
        {state.localBrowsers ? <fieldset className="setup-components"><legend>{t("Components")}</legend>
          <label><input type="checkbox" checked disabled />Clawbrowser{size(state.sizes?.clawbrowser)}</label>
          {["camoufox", "dasbrowser"].map(id => <Tooltip key={id} content={t(id === "camoufox" ? "A Firefox-based browser for profiles that need the Gecko engine. Downloaded separately." :
            "An alternative Chromium browser for Nextbrowser profiles. Downloaded separately.")}><label>
              <input type="checkbox" checked={optional.includes(id)} onChange={e => setOptional(e.target.checked ? [...optional, id] : optional.filter(item => item !== id))} />{names[id]}{size(state.sizes?.[id])}
            </label></Tooltip>)}
        </fieldset> : <p>{intelNote[lang]}</p>}
        <Tooltip content={t("Send technical error reports to Nextbrowser. You can change this in Settings.")}><label>
          <input type="checkbox" checked={diagnostics} onChange={e => e.target.checked ? setDiagnostics(true) : setConfirmOff(true)} />{t("Send diagnostic reports")}
        </label></Tooltip>
      </>}
      {phase === "install" && <p role="status">{state?.stopping ? t("Stopping…") : installStatus}</p>}
      {(phase === "install" || phase === "installed") && state && state.runtimes.length > 0 && <ul className="setup-browsers">{state.runtimes.map(id =>
        <li key={id}><span>{names[id]}</span>{browserStatus(id)}</li>)}</ul>}
      {survey && <><fieldset className="setup-survey" aria-labelledby="setup-heading">{sources.map(item =>
        <label key={item}><input type="radio" name="source" checked={source === item} onChange={() => setSource(item)} />{t(item)}</label>)}</fieldset>
        {source === "Other" && <input className="setup-detail" aria-label={t("Enter your source")} placeholder={t("Enter your source")}
          maxLength={200} value={detail} onChange={e => setDetail(e.target.value)} />}</>}
    </section>
    <footer className="setup-footer">
      {state && (phase === "options" || phase === "install" || phase === "installed") && <progress aria-label={t("Installing Nextbrowser")}
        value={phase === "options" ? 0 : phase === "installed" ? 1 + state.runtimes.length : state.current === "app" ? undefined : 1 + checks.length}
        max={1 + state.runtimes.length} />}
      <div className="setup-actions">
        {setupError ? <span className="setup-error" role="alert">{t(setupError)}</span> :
          <span className="setup-status" role="status">{phase === "account" && accountStatus && t(accountStatus)}</span>}
        {phase === "account" && <Button id="setup-sign-in" className="primary" disabled={!state || busy} onClick={() => void act("signIn")}>
          {t(state?.waiting ? "Reopen browser" : "Sign in or create an account")}</Button>}
        {phase === "options" && <><Button disabled={busy} onClick={() => void act("downloadMultilogin")}>{t("Download Multilogin")}</Button>
          <Button className="primary" disabled={busy || confirmOff} onClick={() => void act("install", { runtimes: optional, diagnostics })}>{t("Install")}</Button></>}
        {phase === "install" && <><Button disabled={state?.stopping} onClick={() => void window.macSetup("back").then(setState, () => setProblem(true))}>
          {t(state?.stopping ? "Stopping…" : "Back")}</Button>
          <Button className="primary" disabled>{t("Install")}</Button></>}
        {phase === "installed" && <Button className="primary" disabled={busy} onClick={() => void act("continue")}>{t("Continue")}</Button>}
        {survey && <Button className="primary" disabled={busy || !source || (source === "Other" && !detail.trim())}
          onClick={() => void act("survey", { source, detail })}>{t("Continue")}</Button>}
        {phase === "done" && <Button className="primary" disabled={busy} onClick={() => void act("open")}>{t("Open Nextbrowser")}</Button>}
      </div>
    </footer>
    {confirmOff && <Dialog className="setup-confirm" title={t("Are you sure?")} closeLabel={t("Close")} onClose={() => setConfirmOff(false)}>
      <p>{t("We use error reports to find and fix bugs. We do not send these reports from the app to third parties.")}</p>
      <p>{t("Our mission is to make Nextbrowser better for you.")} 🥺</p>
      <Button className="primary" onClick={() => { setDiagnostics(false); setConfirmOff(false); }}>{t("Yes, stop sending data")}</Button>
    </Dialog>}
  </main>;
}
