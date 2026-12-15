import { useEffect, useState } from "react";
import { Button, Dialog, Tooltip } from "../../shared/ui";
import { languageNames as languages, matchLanguage } from "../../shared/lib/i18n";

type Phase = "account" | "options" | "install" | "survey" | "saving" | "done";
type State = {
  phase: Phase; directory: string; localBrowsers: boolean; runtimes: string[]; checks: string[]; current: string;
  waiting: boolean; error: string; language: string; diagnostics: boolean; testing: boolean;
};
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
const sources = ["From a friend", "I work on this product", "X (Twitter)", "Discord", "Other"];
const headings: Record<Phase, string> = { account: "Welcome to Nextbrowser", options: "Install Nextbrowser", install: "Installing Nextbrowser",
  survey: "How did you hear about us?", saving: "How did you hear about us?", done: "Nextbrowser is ready" };

export function MacSetup() {
  const [state, setState] = useState<State | null>(null);
  const [lang, setLang] = useState("en");
  const [optional, setOptional] = useState<string[]>([]);
  const [diagnostics, setDiagnostics] = useState(true);
  const [confirmOff, setConfirmOff] = useState(false);
  const [help, setHelp] = useState(false);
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
  async function act(action: string, value?: unknown) {
    if (busy) return;
    setBusy(true); setProblem(false);
    if (action === "install" && state) setState({ ...state, phase: "install", current: "app", checks: [], error: "" });
    try { setState(await window.macSetup(action, value)); } catch { setProblem(true); }
    finally { setBusy(false); }
  }
  const phase = state?.phase ?? "account";
  const survey = phase === "survey" || phase === "saving";
  return <main className="setup-shell">
    <header><div className="setup-help">
      <Button aria-expanded={help} onClick={() => setHelp(!help)}>{t("Need help?")}</Button>
      {help && <div className="setup-menu">{[["email", "Email support"], ["discord", "Discord"]].map(([id, label]) =>
        <Button key={id} onClick={() => { setHelp(false); void act("help", id); }}>{t(label)}</Button>)}</div>}
    </div><select aria-label={t("Interface language")} value={lang} onChange={e => {
      const next = e.target.value; setLang(next); document.documentElement.lang = next; localStorage.setItem("nb.setup.language", next);
    }}>{Object.entries(languages).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></header>
    <section aria-busy={!state}>
      <h1>{t(headings[phase])}</h1>
      {state && phase === "account" && <><p>{t("Sign in or create an account, then choose where to install Nextbrowser.")}</p>
        <Button className="primary" disabled={busy} onClick={() => void act("signIn")}>{t(state.waiting ? "Reopen browser" : "Sign in or create an account")}</Button>
        {state.waiting && <p role="status">{t("Waiting for confirmation in your browser…")}</p>}</>}
      {state && phase === "options" && <>
        <div className="setup-field"><span>{t("Installation folder")}</span><div className="setup-path"><code>{state.directory}</code>
          <Button disabled={busy} onClick={() => void act("folder")}>{t("Browse…")}</Button></div></div>
        {state.localBrowsers ? <fieldset><legend>{t("Components")}</legend>
          <label><input type="checkbox" checked disabled />Clawbrowser</label>
          {["camoufox", "dasbrowser"].map(id => <Tooltip key={id} content={t(id === "camoufox" ? "A Firefox-based browser for profiles that need the Gecko engine. Downloaded separately." :
            "An alternative Chromium browser for Nextbrowser profiles. Downloaded separately.")}><label>
            <input type="checkbox" checked={optional.includes(id)} onChange={e => setOptional(e.target.checked ? [...optional, id] : optional.filter(item => item !== id))} />{names[id]}
          </label></Tooltip>)}</fieldset> : <p>{intelNote[lang]}</p>}
        <Tooltip content={t("Send technical error reports to Nextbrowser. You can change this in Settings.")}><label>
          <input type="checkbox" checked={diagnostics} onChange={e => e.target.checked ? setDiagnostics(true) : setConfirmOff(true)} />{t("Send diagnostic reports")}</label></Tooltip>
        <footer><Button className="primary" disabled={busy || confirmOff} onClick={() => void act("install", { runtimes: optional, diagnostics })}>{t("Install")}</Button>
          <Button disabled={busy} onClick={() => void act("downloadMultilogin")}>{t("Download Multilogin")}</Button></footer>
      </>}
      {state && phase === "install" && <div role="status"><progress aria-label={t("Installing Nextbrowser")}
        value={state.current === "app" ? undefined : 1 + state.checks.length} max={1 + state.runtimes.length} />
        <p>{names[state.current] ? t(state.testing ? "Opening a test page in {0}…" : "Preparing {0}…").replace("{0}", names[state.current]) :
          t(state.current === "account" ? "Account connected" : "Unpacking the application…")}</p>
        {state.checks.map(id => <p key={id}>✓ {names[id]} · {t("Test page opened")}</p>)}</div>}
      {survey && <><fieldset className="setup-survey">{sources.map(item => <label key={item}><input type="radio" name="source" checked={source === item}
        onChange={() => setSource(item)} />{t(item)}</label>)}</fieldset>
        {source === "Other" && <input className="setup-detail" aria-label={t("Enter your source")} placeholder={t("Enter your source")} maxLength={200} value={detail} onChange={e => setDetail(e.target.value)} />}
        <footer><Button className="primary" disabled={busy || !source || (source === "Other" && !detail.trim())} onClick={() => void act("survey", { source, detail })}>{t("Continue")}</Button></footer></>}
      {phase === "done" && <>{state?.checks.map(id => <p key={id}>✓ {names[id]} · {t("Test page opened")}</p>)}<Button className="primary" disabled={busy} onClick={() => void act("open")}>{t("Open Nextbrowser")}</Button></>}
      {(problem || state?.error) && <p role="alert">{t(state?.error || "Setup needs attention")}</p>}
    </section>
    {confirmOff && <Dialog className="setup-confirm" title={t("Are you sure?") + " 🥺"} closeLabel={t("Close")} onClose={() => setConfirmOff(false)}>
      <p>{t("We use error reports to find and fix bugs. We do not send these reports from the app to third parties.")}</p>
      <p>{t("Our mission is to make Nextbrowser better for you.")}</p>
      <Button onClick={() => { setDiagnostics(false); setConfirmOff(false); }}>{t("Yes, stop sending data")}</Button></Dialog>}
  </main>;
}
