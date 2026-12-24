import { useState } from 'react';
import { Search, Table2, Tags } from 'lucide-react';
import { formattingLocale, translate } from '../shared/lib/i18n';
import { Glyph, Popover } from '../shared/ui';
import type { StartProfileSummary } from '../lib/startPageModel';
import './startElements.css';

export function StartProfile({ data, busy, onRefresh }: {
  data: StartProfileSummary;
  busy: boolean;
  onRefresh: () => void;
}) {
  const [details, setDetails] = useState(false);
  const status = data.status === 'running' ? translate('Browser running') :
    data.status === 'stopped' ? translate('Stopped') :
    data.status === 'starting' ? translate('Starting…') :
    data.status === 'unknown' ? translate('Not available') : data.status;

  return <Popover label={translate("Profile connection")} open={details} onOpenChange={setDetails}
    align="end" className="start-status-popover"
    trigger={props => <button {...props} className="start-profile">
      <span className={data.status === 'running' ? 'start-dot running' : 'start-dot'} />
      <span>{data.profile}</span><Glyph name="chevron-down" size={14} />
    </button>}>
    <strong>{data.profile}</strong>
    <dl>
      <dt>{translate("Workspace")}</dt><dd>{data.workspace}</dd>
      <dt>{translate("Browser")}</dt><dd>{data.runtime} · {status}</dd>
      <dt>{translate("Connection")}</dt><dd>{data.connection}</dd>
      <dt>{data.verified ? translate("Last recorded exit") : translate("Configured country")}</dt>
      <dd>{data.country?.toUpperCase() || translate("Not available")}{data.verified && data.ip && ` · ${data.ip}`}</dd>
    </dl>
    <button className="start-soft-button" disabled={busy} onClick={onRefresh}>
      <Glyph name="refresh" size={14} />{translate("Refresh browser status")}
    </button>
  </Popover>;
}

export function StartSuggestions({ onChoose }: { onChoose: (text: string) => void }) {
  const tasks = [
    { icon: Search, text: translate("Research a topic and collect sources") },
    { icon: Tags, text: translate("Compare products and prices") },
    { icon: Table2, text: translate("Extract page data into a table") },
  ];
  return <div className="start-suggestions" role="group" aria-label={translate("Ask your agent")}>
    {tasks.map(({ icon: Icon, text }) => <button type="button" key={text} onClick={() => onChoose(text)}>
      <Icon size={17} strokeWidth={1.7} aria-hidden="true" />{text}
    </button>)}
  </div>;
}

export function StartSessions({ sessions, busy, onResume, caption, empty }: {
  sessions: StartProfileSummary['sessions'];
  busy: boolean;
  onResume: (id: string) => void;
  caption?: string;
  empty?: string;
}) {
  if (!sessions.length && !empty) return null;
  return <section className="start-resume" aria-label={translate("Continue working")}>
    <div className="start-section-head">
      <h2>{translate("Continue where you left off")}</h2><span>{caption ?? translate("This profile’s sessions")}</span>
    </div>
    {!sessions.length && <p className="start-no-sessions">{empty}</p>}
    <div className="start-session-grid">
      {sessions.map(session => <button key={session.id} className="start-session" disabled={busy} onClick={() => onResume(session.id)}>
        <span className="start-session-top">
          <Glyph name="folder" size={18} />
          <time dateTime={new Date(session.updatedAt).toISOString()}>{new Date(session.updatedAt).toLocaleDateString(formattingLocale(), { month: 'short', day: 'numeric' })}</time>
          <Glyph name="arrow-right" size={16} />
        </span>
        <strong>{session.title}</strong>
        <p>{session.preview || translate("Open this conversation")}</p>
        <small>{session.messages} {translate("messages · Open session")}</small>
      </button>)}
    </div>
  </section>;
}
