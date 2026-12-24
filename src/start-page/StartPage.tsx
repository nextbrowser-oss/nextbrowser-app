import { applyLanguage, getLanguage, matchLanguage, subscribeLanguage, translate } from "../shared/lib/i18n";
import { StartProfile, StartSessions, StartSuggestions } from './StartElements';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Glyph, IconButton } from '../shared/ui';
import { StartPins, type PinSnapshot, type PinSaveResult } from './StartPins';
import { webDestination, type StartPin, type StartSnapshot } from '../lib/startPageModel';

const endpoint = location.pathname.replace(/\/$/, '') + '/';
async function api<T>(route: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(endpoint + route, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-Nextbrowser-Start': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json();
  if (route === 'pins' && response.status === 409 && data.conflict === true) return data;
  if (!response.ok) throw new Error(data.error || 'Nextbrowser is unavailable. Reopen Live from the app.');
  return data;
}

export function StartPage() {
  useSyncExternalStore(subscribeLanguage, getLanguage);
  const [data, setData] = useState<Omit<StartSnapshot, 'pins'>>();
  const [shortcuts, setShortcuts] = useState<PinSnapshot>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<'search' | 'agent'>('search');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const pinsVersion = useRef(0);
  const apply = (snapshot: Omit<StartSnapshot, 'pins'>) => {
    setData(snapshot);
    document.documentElement.dataset.theme = snapshot.theme;
    void applyLanguage(matchLanguage([snapshot.language || "", ...navigator.languages]));
  };
  useEffect(() => {
    let alive = true;
    const load = () => {
      const version = pinsVersion.current;
      if (!document.hidden && !savingRef.current) void api<StartSnapshot & PinSnapshot>('state').then(({ pins, pinsRevision, ...snapshot }) => {
        if (alive && !savingRef.current && version === pinsVersion.current) {
          setShortcuts({ pins, pinsRevision }); apply(snapshot); setError('');
        }
      }, reason => { if (alive) setError(reason.message); });
    };
    load(); const interval = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(interval); };
  }, []);

  async function action(type: string, extra: Record<string, string> = {}) {
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await api<StartSnapshot>('action', 'POST', { type, ...extra });
      if (type === 'refresh') { apply(result); setNotice(translate("Browser status updated. Exit details show the last recorded check.")); }
      else setNotice(type === 'draft' ? translate("Your draft is ready in Nextbrowser chat.") : translate("Session opened in Nextbrowser."));
      return true;
    } catch (reason) { setError(reason instanceof Error ? reason.message : translate("Could not complete this action.")); return false; }
    finally { setBusy(false); }
  }
  async function savePins(pins: StartPin[], expectedRevision: string) {
    if (savingRef.current) throw new Error("Shortcut save in progress");
    savingRef.current = true; pinsVersion.current += 1; setSaving(true); setError('');
    try {
      const result = await api<PinSaveResult>('pins', 'PUT', { pins, expectedRevision });
      setShortcuts(result);
      return result;
    } finally { savingRef.current = false; setSaving(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'agent') { if (await action('draft', { text: query.trim() })) setQuery(''); return; }
    const url = webDestination(query);
    if (url) location.assign(url); else setError(translate("Enter a search or an HTTP / HTTPS address without credentials."));
  }
  return <main className="start-shell">
    <header className="start-topline">
      <a className="start-brand" href={location.pathname}><img src="/nextbrowser-logo.svg" alt="" /><span>Nextbrowser</span></a>
      {data && <StartProfile data={data} busy={busy} onRefresh={() => void action('refresh')} />}
    </header>
    <section className="start-hero">
      <p className="start-eyebrow">{data?.workspace || translate("YOUR WORKSPACE")}</p>
      <h1>{translate("Where do we go next?")}</h1>
      <p className="start-subtitle">{translate("A place to explore. An agent to get things done.")}</p>
      <form className="start-composer" onSubmit={submit}>
        <div className="start-modes" role="tablist" aria-label={translate("Search or agent task")}>
          <button type="button" role="tab" aria-selected={mode === 'search'} onClick={() => { setMode('search'); input.current?.focus(); }}><Glyph name="search" size={16} />{translate("Search the web")}</button>
          <button type="button" role="tab" aria-selected={mode === 'agent'} onClick={() => { setMode('agent'); input.current?.focus(); }}><Glyph name="sparkles" size={16} />{translate("Ask your agent")}</button>
        </div>
        <div className="start-query"><input ref={input} aria-label={mode === 'search' ? translate("Search or enter an address") : translate("Task for your agent")}
          placeholder={mode === 'search' ? translate("Search anything, or paste a link") : translate("What would you like to get done?")} value={query} maxLength={12000} onChange={event => setQuery(event.target.value)} />
          <IconButton label={mode === 'search' ? translate("Search") : translate("Continue in chat")} type="submit" disabled={!query.trim() || busy || (mode === 'agent' && !data)} appearance="embedded" className="start-submit"><Glyph name="arrow-right" size={21} /></IconButton>
        </div>
        <div className="start-composer-footer"><span>{mode === 'search' ? translate("Google search · links open in this profile") : translate("%1 · review your draft in chat before sending", data?.agent || 'Your agent')}</span><kbd>↵</kbd></div>
      </form>
      {mode === 'agent' && <StartSuggestions onChoose={text => { setQuery(text); input.current?.focus(); }} />}
      {(error || notice) && <p className={`start-message ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}>{error || notice}</p>}
    </section>
    <StartPins snapshot={shortcuts} saving={saving} onSave={savePins} />
    {data && <StartSessions sessions={data.sessions} busy={busy} onResume={id => void action('resume', { id })} />}
    {data && <footer className="start-footnote"><Glyph name="network" size={14} /><span>{data.connection}{data.country ? ` · ${data.country.toUpperCase()}` : ''}</span><span className="start-footnote-separator">·</span><span>{data.runtime}</span><span className="start-footnote-separator">·</span><span>{data.status === 'running' ? translate("Browser running") : translate("Browser %1", data.status)}</span></footer>}
  </main>;
}
