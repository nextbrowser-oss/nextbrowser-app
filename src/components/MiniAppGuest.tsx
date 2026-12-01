import { translate } from "../shared/lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WebviewTag } from 'electron';
import { invoke } from '../electronBridge';
import { Button } from '../shared/ui';
import { syncMiniAppPalette } from '../lib/miniAppPalette';
type Guest = { id: string; src: string; partition: string };

export function OpenGuest({ id, owner, name, blockId, surface, popover = false, onReady }: { id: string; owner: string; name: string; blockId?: string; surface?: string; popover?: boolean; onReady?: (id: string) => void }) {
  const [guest, setGuest] = useState<Guest>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setGuest(undefined);
    invoke<Omit<Guest, 'id'>>('mini_apps_open', { owner, id, blockId, surface, popover }).then(target => {
      if (active) setGuest({ id, ...target });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [id, owner, blockId, surface, popover, attempt]);
  if (failed) return <p role="alert">{translate("Could not open")} {name}. <Button onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>{translate("Retry")}</Button></p>;
  return guest ? <GuestView guest={guest} name={name} popover={popover} onReady={onReady} onRetry={() => setAttempt(n => n + 1)} /> : <p role="status">{translate("Opening")} {name}…</p>;
}

function GuestView({ guest, name, popover, onReady, onRetry }: { guest: Guest; name: string; popover: boolean; onReady?: (id: string) => void; onRetry: () => void }) {
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    if (!popover) return;
    return window.nextbrowser?.on('mini-apps:popover-size', payload => {
      const data = payload as {partition?: string; height?: number} | null;
      if (data?.partition === guest.partition && typeof data.height === 'number') setHeight(data.height);
    });
  }, [guest.partition, popover]);
  const ref = useRef<WebviewTag>(null);
  useLayoutEffect(() => {
    if (ref.current) return syncMiniAppPalette(ref.current);
  }, []);
  const [ready, setReady] = useState(false);
  useEffect(() => { if (ready) onReady?.(guest.id); }, [ready, guest.id, onReady]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const view = ref.current;
    const loaded = () => setReady(true);
    const fail = (event: Event & { isMainFrame?: boolean; errorCode?: number }) => {
      if (event.isMainFrame === false || event.errorCode === -3) return;
      setReady(false); setFailed(true);
    };
    view?.addEventListener('dom-ready', loaded);
    view?.addEventListener('render-process-gone', fail);
    view?.addEventListener('did-fail-load', fail);
    return () => {
      view?.removeEventListener('dom-ready', loaded);
      view?.removeEventListener('render-process-gone', fail);
      view?.removeEventListener('did-fail-load', fail);
    };
  }, []);
  return failed ? <p role="alert">{translate("Could not load")} {name}. <Button onClick={onRetry}>{translate("Retry")}</Button></p>
    : <webview ref={ref} className="mini-apps-guest" aria-label={name} style={height ? {height:'min(' + height + 'px, calc(100dvh - 70px))'} : undefined} partition={guest.partition} src={guest.src} />;
}
