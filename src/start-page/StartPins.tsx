import { useEffect, useState, type FormEvent } from 'react';
import { translate } from '../shared/lib/i18n';
import { Dialog, Glyph, Popover } from '../shared/ui';
import type { StartPin } from '../lib/startPageModel';
import './startPins.css';

export type PinSnapshot = { pins: StartPin[]; pinsRevision: string };
export type PinSaveResult = PinSnapshot & { conflict?: true };

function PinLabel({ pin }: { pin: StartPin }) {
  return <><span className="start-site-icon">{pin.name[0].toUpperCase()}</span>
    <strong>{pin.name}</strong><small>{new URL(pin.url).hostname}</small></>;
}

export function StartPins({ snapshot, saving, onSave, onOpen, caption }: {
  snapshot?: PinSnapshot;
  saving: boolean;
  onSave: (next: StartPin[], expectedRevision: string) => Promise<PinSaveResult>;
  onOpen?: (pin: StartPin) => void;
  caption?: string;
}) {
  const pins = snapshot?.pins;
  const [editor, setEditor] = useState<StartPin>();
  const [original, setOriginal] = useState<StartPin>();
  // A poll or Desktop notification may replace the list while the dialog is open.
  const current = pins?.find(pin => pin.id === editor?.id);
  const stale = original?.name !== current?.name || original?.url !== current?.url;
  const [editorError, setEditorError] = useState('');
  const [dragged, setDragged] = useState<string>();
  const [pinMenu, setPinMenu] = useState<string>();
  useEffect(() => { setPinMenu(undefined); setDragged(undefined); }, [snapshot?.pinsRevision]);
  async function savePins(next: StartPin[]) {
    if (saving || !snapshot) return false;
    setEditorError('');
    try {
      const result = await onSave(next, snapshot.pinsRevision);
      if (!result.conflict) return true;
      setEditorError(`${translate("Could not save this change on your device.")} ${translate("Review and retry")}`);
      return false;
    } catch { setEditorError(translate("Could not complete this action.")); return false; }
  }
  function movePin(id: string, beforeId: string) {
    if (!pins || saving) return;
    const next = [...pins], from = next.findIndex(p => p.id === id), to = next.findIndex(p => p.id === beforeId);
    if (from < 0 || to < 0 || from === to) return;
    const [pin] = next.splice(from, 1); next.splice(to, 0, pin); void savePins(next);
  }
  async function saveEditor(event: FormEvent) {
    event.preventDefault(); if (!editor || !pins || stale) return;
    if (/^[a-z][a-z\d+.-]*:/i.test(editor.url.trim()) && !/^https?:\/\//i.test(editor.url.trim()) && !/^[\w.-]+:\d+(?:[/?#]|$)/.test(editor.url.trim())) {
      setEditorError(translate("Use HTTP or HTTPS without credentials.")); return;
    }
    let url: URL;
    try { url = new URL(/^https?:\/\//i.test(editor.url) ? editor.url : `https://${editor.url}`); }
    catch { setEditorError(translate("Enter a valid website address.")); return; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) { setEditorError(translate("Use HTTP or HTTPS without credentials.")); return; }
    const pin = { ...editor, name: editor.name.trim(), url: url.href };
    if (!pin.name) { setEditorError(translate("Give this shortcut a name.")); return; }
    const next = original ? pins.map(p => p.id === pin.id ? pin : p) : [...pins, pin];
    if (await savePins(next)) setEditor(undefined);
  }
  const edit = (pin?: StartPin) => {
    setPinMenu(undefined); setEditorError(''); setOriginal(pin);
    setEditor(pin || { id: crypto.randomUUID(), name: '', url: '' });
  };
  return <>
    <section className="start-shortcuts" aria-label={translate("Pinned sites")}>
      <div className="start-section-head"><h2>{translate("Pinned sites")}</h2><span>{caption ?? translate("Just for this profile")}</span></div>
      <div className="start-pin-grid">{pins?.map((pin, index) => <div key={pin.id} className={`start-pin ${dragged === pin.id ? 'dragging' : ''}`}
        draggable={!saving} onDragStart={event => { setDragged(pin.id); event.dataTransfer.setData('application/x-nextbrowser-pin', pin.id); event.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => setDragged(undefined)}
        onDragOver={event => { if (dragged) event.preventDefault(); }} onDrop={event => { event.preventDefault(); const id = event.dataTransfer.getData('application/x-nextbrowser-pin'); if (id === dragged) movePin(id, pin.id); setDragged(undefined); }}>
        {onOpen ? <button className="start-pin-open" type="button" onClick={() => onOpen(pin)}><PinLabel pin={pin} /></button>
          : <a href={pin.url} rel="noreferrer" draggable={false}><PinLabel pin={pin} /></a>}
        <Popover label={translate("Edit %1", pin.name)} open={pinMenu === pin.id} onOpenChange={open => setPinMenu(open ? pin.id : undefined)} className="start-pin-menu" align="end"
          trigger={props => <button {...props} className="start-pin-options" aria-label={translate("Options for %1", pin.name)}><Glyph name="sliders" size={14} /></button>}>
          <button onClick={() => edit(pin)}>{translate("Edit shortcut")}</button>
          <button disabled={!index || saving} onClick={() => { movePin(pin.id, pins[index - 1].id); setPinMenu(undefined); }}>{translate("Move earlier")}</button>
          <button disabled={index === pins.length - 1 || saving} onClick={() => { movePin(pin.id, pins[index + 1].id); setPinMenu(undefined); }}>{translate("Move later")}</button>
          <button disabled={saving} onClick={() => { void savePins(pins.filter(p => p.id !== pin.id)); setPinMenu(undefined); }}>{translate("Remove shortcut")}</button>
        </Popover>
      </div>)}
        <button className="start-add-pin" onClick={() => edit()} disabled={!pins || saving || pins.length >= 24}><span className="start-site-icon"><Glyph name="plus" size={21} /></span><strong>{translate("Add a site")}</strong><small>{pins?.length ? translate("Pin a shortcut") : translate("Keep your essentials close")}</small></button>
      </div>
      {editorError && !editor && <p className="error small" role="alert">{editorError}</p>}
    </section>
    {editor && <Dialog title={original ? translate("Edit shortcut") : translate("Add a site")} onClose={() => { if (!saving) setEditor(undefined); }} className="start-pin-dialog">
      <form onSubmit={saveEditor}><label>{translate("Name")}<input data-autofocus value={editor.name} maxLength={80} required onChange={e => setEditor({ ...editor, name: e.target.value })} placeholder={translate("My workspace")} /></label>
        <label>{translate("Website")}<input value={editor.url} maxLength={2048} required onChange={e => setEditor({ ...editor, url: e.target.value })} placeholder="https://example.com" /></label>
        {stale ? <p role="alert">{translate("Pinned sites")}: {current ? `${translate("Updated")}. ${translate("Review and retry")}` : translate("Not available")}</p>
          : editorError && <p role="alert">{editorError}</p>}
        <div className="start-dialog-actions">
          <button type="button" disabled={saving} onClick={() => setEditor(undefined)}>{translate("Cancel")}</button>
          {stale ? current && <button type="button" key="reload" className="start-primary" disabled={saving} onClick={() => edit(current)}>{translate("Reload")}</button>
            : <button type="submit" className="start-primary" disabled={!pins || saving}>{saving ? translate("Saving…") : translate("Save shortcut")}</button>}
        </div>
      </form>
    </Dialog>}
  </>;
}
