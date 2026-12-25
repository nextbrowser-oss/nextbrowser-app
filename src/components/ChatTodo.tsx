import { ArrowUpRight, Plus } from "lucide-react";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { invoke } from "../electronBridge";
import { LOCAL_HOME } from "../lib/localHome";
import { useMiniAppsOwner } from "../lib/miniAppLibrary";
import { translate } from "../shared/lib/i18n";
import { Button, IconButton } from "../shared/ui";
import { useStore } from "../store";
import { SessionMiniApps } from "./SessionMiniApps";

type Task = { id: string; title: string; stage: "To do" | "In progress" | "Done" };
type Board = { generation: string; revision: number; cards: Task[]; conflict?: boolean };
type Edit = { action: "add"; title: string } | { action: "move"; cardId: string; stage: Task["stage"] };

export function ChatTodo({ workspaceId }: { workspaceId?: string }) {
  const owner = useMiniAppsOwner();
  const installed = useContext(SessionMiniApps)?.apps.find(app => app.id === "kanban");
  if (workspaceId === undefined) return <TaskList key={LOCAL_HOME} owner={LOCAL_HOME} />;
  if (!owner || !installed) return null;
  return <TaskList key={JSON.stringify([owner, workspaceId, installed.generation])} owner={owner} workspaceId={workspaceId} />;
}

function TaskList({ owner, workspaceId }: { owner: string; workspaceId?: string }) {
  const [board, setBoard] = useState<Board>();
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const request = useRef(0);
  const setTab = useStore(state => state.setTab);
  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const latest = await invoke<Board>("mini_apps_todo", { owner, workspaceId, action: "list" });
      if (id === request.current) { setBoard(latest); setError(""); }
    } catch {
      if (id === request.current) setError(translate("Could not load"));
    }
  }, [owner, workspaceId]);
  useEffect(() => {
    // Let the shell publish the account/workspace context before the first read.
    let active = true;
    queueMicrotask(() => { if (active) void refresh(); });
    const unsubscribe = window.nextbrowser?.on("mini-apps:kanban-changed", refresh);
    return () => { active = false; ++request.current; unsubscribe?.(); };
  }, [refresh]);

  async function edit(change: Edit) {
    if (!board || saving) return;
    setSaving(true);
    const id = ++request.current;
    try {
      const next = await invoke<Board>("mini_apps_todo", { owner, workspaceId, ...change,
        generation: board.generation, revision: board.revision });
      if (id === request.current) setBoard(next);
      if (!next.conflict && change.action === "add") setDraft("");
      setError(next.conflict ? translate("The board changed. Try again.") : "");
    } catch { setError(translate("Could not save this change on your device.")); }
    finally { setSaving(false); }
  }

  const cards = board?.cards ?? [];
  const pending = cards.filter(card => card.stage !== "Done");
  const done = cards.filter(card => card.stage === "Done");
  return <section className="chat-todo" aria-label={translate("Tasks")}>
    <div className="start-section-head">
      <h2>{translate("Tasks")}{cards.length > 0 && <span> · {done.length}/{cards.length}</span>}</h2>
      <button className="chat-todo-open" aria-label={translate("Open %1", "Kanban")}
        onClick={() => setTab("mini-apps", { owner, id: "kanban" })}>Kanban <ArrowUpRight size={14} /></button>
    </div>
    <div className="chat-todo-body">
      <form onSubmit={event => {
        event.preventDefault();
        if (draft.trim()) void edit({ action: "add", title: draft.trim() });
      }}>
        <input aria-label={translate("Add a task")} placeholder={translate("Add a task")} value={draft} maxLength={160}
          autoComplete="off" readOnly={saving} onChange={event => setDraft(event.target.value)} />
        <IconButton label={translate("Add")} size="small" appearance="plain" type="submit"
          disabled={!draft.trim() || !board || saving}><Plus size={17} /></IconButton>
      </form>
      {error && <div role="alert">{error} <Button onClick={refresh}>{translate("Retry")}</Button></div>}
      {cards.length > 0 && <div className="chat-todo-list shared-scrollbarless">
        {[...pending, ...done].map(card => <label key={card.id}>
          <input type="checkbox" aria-label={card.title} checked={card.stage === "Done"} disabled={saving}
            onChange={event => void edit({ action: "move", cardId: card.id, stage: event.target.checked ? "Done" : "To do" })} />
          <span>{card.title}</span>
          {card.stage === "In progress" && <small>{translate("In progress")}</small>}
        </label>)}
      </div>}
    </div>
  </section>;
}
