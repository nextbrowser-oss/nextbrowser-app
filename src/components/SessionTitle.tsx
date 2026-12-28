import { translate } from "../shared/lib/i18n";
import { useRef, useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import { useStore } from "../store";
import { entityNameLimits } from "../lib/entityValidation";
import { sessionName } from "../lib/sessionTitle";
import { IconButton, Tooltip } from "../shared/ui";

export function SessionTitle() {
  const session = useStore(state => state.activeConversation());
  if (!session) return <span className="session-name-empty">{translate("New session")}</span>;
  return <EditableTitle key={session.id} id={session.id} name={sessionName(session)} />;
}

export function EditableTitle({ id, name, compact }: { id: string; name: string; compact?: boolean }) {
  const [draft, setDraft] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  function finish(save = false, restoreFocus = true) {
    if (save && draft?.trim() && draft.trim() !== name) useStore.getState().renameSession(id, draft.trim());
    setDraft(undefined);
    if (restoreFocus) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  if (draft === undefined) return <Tooltip content={translate("Rename session · %1", name)}>
    <button type="button" ref={trigger} className="session-name-trigger" aria-label={translate("Rename session: %1", name)}
      onClick={() => setDraft(name)}>{!compact && <span>{name}</span>}<Pencil size={12} aria-hidden="true" /></button>
  </Tooltip>;
  return <form className="session-name-form" onSubmit={event => {
    event.preventDefault();
    if (draft.trim()) finish(true);
  }} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) finish(true, false);
  }} onKeyDown={event => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    finish();
  }}>
    <input className="shared-text-field" aria-label={translate("Session name")} placeholder={translate("Session name")} autoFocus
      autoComplete="off" spellCheck={false} onFocus={event => {
        event.target.select();
        event.currentTarget.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }}
      maxLength={entityNameLimits.session} value={draft} onChange={event => setDraft(event.target.value)} />
    <IconButton label={translate("Save session name")} type="submit" size="small" appearance="plain"
      disabled={!draft.trim()}><Check size={13} strokeWidth={2.4} /></IconButton>
    <IconButton label={translate("Cancel rename")} size="small" appearance="plain" onClick={() => finish()}><X size={12} /></IconButton>
  </form>;
}
