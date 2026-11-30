import { useEffect, useState } from 'react';
import { invoke } from '../../electronBridge';
import { translate } from '../../shared/lib/i18n';

type Warning = { app: string; reason: string; at: string };
const advice: Record<string, string> = {
  app_busy: 'Run one sync pass per collection and coalesce overlapping calls.',
  app_cooldown: 'Pause new sync attempts until the retry interval expires.',
  request_rate: 'Batch edits and back off before retrying.',
  size_or_quota:
    'Check the document size and the database quota before retrying.',
  time_budget: 'Reduce work per sync pass and respect the retry interval.',
};

export function PublisherWarnings({ owner }: { owner: string }) {
  const [warnings, setWarnings] = useState<Warning[]>([]);
  useEffect(() => {
    if (!owner.startsWith('account/')) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const items = await invoke<Warning[]>('mini_apps_publisher_warnings', {
          owner,
        });
        if (active && Array.isArray(items)) setWarnings(items);
      } catch {
        /* Keep the last successful snapshot when the service is unavailable. */
      } finally {
        if (active) timer = setTimeout(refresh, 60000);
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [owner]);
  if (!warnings.length) return null;
  return (
    <section aria-live="polite">
      <h2>{translate('Sync warnings for your published mini apps')}</h2>
      <ul>
        {warnings.map((w) => (
          <li key={w.app}>
            <strong>{w.app}</strong>
            {' · '}
            <time dateTime={w.at}>{new Date(w.at).toLocaleString()}</time>
            {' — '}
            {translate(
              advice[w.reason] ??
                'Review the sync requests made by this mini app.',
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
