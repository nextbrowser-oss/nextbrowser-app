import { invoke } from "../electronBridge";
import type { Conversation } from "../types";
import { normalizeConversation, serializeConversations } from "./persistence";

// Keep the original records in conversations.json until the installation has
// durably accepted them. The marker survives a subsequent account owner stamp;
// it is never attached to a live conversation or sent to the backend.
type CacheRow = Conversation & { pendingLocalHome?: boolean };
// The store edits rows immutably, so the original normalized object also
// distinguishes an untouched legacy row from an unsaved user edit on retry.
const source = new Map<Conversation, CacheRow>();
const pendingDeletes = new Set<string>();
let installed = new Map<string, Conversation>();

export function forgetLocalSession(id: string) {
  pendingDeletes.add(id);
}

export function hasPendingLocalChanges() {
  return source.size > 0 || pendingDeletes.size > 0;
}

export function splitConversationCache(rows: CacheRow[], unowned: boolean) {
  const guestOnly = unowned && rows.every(c => c.workspaceId == null);
  const guest = (c: CacheRow) => guestOnly || (c.pendingLocalHome === true && c.workspaceId == null);
  const account: Conversation[] = [];
  for (const row of rows) {
    const { pendingLocalHome: _, ...raw } = row;
    const conversation = normalizeConversation(raw);
    if (guest(row)) source.set(conversation, row);
    else account.push(conversation);
  }
  return { account, legacy: [...source.keys()] };
}

export function accountSnapshot(conversations: Conversation[]) {
  const pending = Array.from(source.values(), c => ({ ...c, pendingLocalHome: true }));
  return [...serializeConversations(conversations), ...pending];
}

// Touch only the original rows: even a previously empty account may have
// written a cache in the meantime. Never use saveJson's browser fallback.
async function updateSource(action: "mark" | "remove") {
  const name = "conversations.json";
  const raw = await invoke<string | null>("app_data_read", { name });
  if (raw == null) return;
  const rows: CacheRow[] = JSON.parse(raw);
  const originals = new Set(Array.from(source.values(), row => JSON.stringify(row)));
  const next = rows.flatMap(row => {
    if (!originals.has(JSON.stringify(row))) return [row];
    return action === "mark" ? [{ ...row, pendingLocalHome: true }] : [];
  });
  if (next.length !== rows.length || next.some((c, i) => c !== rows[i])) {
    await invoke("app_data_write", { name, content: JSON.stringify(next) });
  }
}

export async function protectUnmigratedSessions() {
  // An unmarked source was necessarily the whole, unstamped cache. Do this
  // before stamping it for a signed-in user, even if sync never makes a write.
  if (![...source.values()].some(c => !c.pendingLocalHome)) return;
  await updateSource("mark");
  for (const [key, row] of source) source.set(key, { ...row, pendingLocalHome: true });
}

export async function readLocalSessions(): Promise<Conversation[]> {
  const raw = await invoke<string | null>("local_home_sessions");
  if (raw === null) return [];
  const rows: Conversation[] = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.some(c => c?.workspaceId != null || typeof c?.id !== "string" ||
    typeof c.agent !== "string" || !Array.isArray(c.messages) || c.messages.some(m =>
      typeof m?.id !== "string" || typeof m.text !== "string"))) throw Error("Invalid local sessions.");
  return rows.map(normalizeConversation);
}

// Replay only changes since the last successful read/write. A stream update
// can clone unrelated rows, and timestamps alone can tie within a second.
export function replayLocalEdits(stored: Conversation[], edits: Conversation[]) {
  const merged = new Map(stored.map(c => [c.id, c]));
  for (const c of edits) {
    const original = installed.get(c.id);
    if (original && (original === c || JSON.stringify(original) === JSON.stringify(c))) continue;
    const existing = merged.get(c.id);
    if (!existing || !source.has(c) || c.updatedAt > existing.updatedAt) merged.set(c.id, c);
  }
  installed = new Map(stored.map(c => [c.id, c]));
  for (const id of pendingDeletes) merged.delete(id);
  return [...merged.values()];
}

export async function saveLocalSessions(conversations: Conversation[]) {
  const content = JSON.stringify(serializeConversations(conversations));
  await invoke("local_home_sessions", { content });
  installed = new Map(conversations.map(c => [c.id, c]));
  for (const id of pendingDeletes) {
    if (!conversations.some(c => c.id === id)) pendingDeletes.delete(id);
  }

  if (!source.size) return;
  await updateSource("remove");
  source.clear();
}