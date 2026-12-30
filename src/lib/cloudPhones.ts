// The Processes page lists every Multilogin cloud phone of the connected
// workspace, not only the one a workspace has picked for chat. These helpers
// keep that list's order, status and selection rules out of the component.

import type { MultiloginProfileSummary } from "./multiloginProfiles";
import type { MultiloginProfileSelection } from "./multiloginSelection";
import { multiloginSessionStatus, type MultiloginSessionStatus } from "./multiloginSession";

/** A phone's status: a live status check wins over the status the list reported. */
export function cloudPhoneStatus(
  phone: MultiloginProfileSummary,
  checked?: MultiloginSessionStatus,
): MultiloginSessionStatus {
  if (checked && checked !== "unknown") return checked;
  return multiloginSessionStatus({ status: phone.status });
}

const ACTIVE: ReadonlySet<MultiloginSessionStatus> = new Set(["running", "starting", "stopping"]);
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Running and changing phones first, then the rest by name. */
export function sortCloudPhones(
  phones: MultiloginProfileSummary[],
  statusOf: (phone: MultiloginProfileSummary) => MultiloginSessionStatus,
): MultiloginProfileSummary[] {
  return [...phones].sort((a, b) => {
    const active = Number(ACTIVE.has(statusOf(b))) - Number(ACTIVE.has(statusOf(a)));
    return active || names.compare(a.name, b.name);
  });
}

export function filterCloudPhones(phones: MultiloginProfileSummary[], query: string): MultiloginProfileSummary[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return phones.filter(phone => words.every(word => phone.name.toLocaleLowerCase().includes(word)));
}

export function cloudPhoneSelection(phone: MultiloginProfileSummary): MultiloginProfileSelection {
  return { kind: "mobile", id: phone.id, name: phone.name, folderId: phone.folderId };
}

/** True when the workspace's chat target is this phone. */
export function cloudPhoneInChat(phone: MultiloginProfileSummary, selection?: MultiloginProfileSelection): boolean {
  return selection?.kind === "mobile" && selection.id === phone.id && selection.active !== false;
}

/** nextctl arguments that connect and authenticate ADB, which a phone's screenshot preview needs. */
export function cloudPhoneAdbConnectArgs(selection: MultiloginProfileSelection): string[] {
  const folder = selection.folderId ? ["--multilogin-folder-id", selection.folderId] : [];
  return ["--runtime", "multilogin", ...folder, "--format", "json", "mobile", "adb", "connect", selection.id];
}

const ADB_RETRY_MS = 60_000;
const adbAttempts = new Map<string, number>();

/** True when ADB for this phone was not tried in the last minute; records the attempt. */
export function shouldConnectAdb(phoneId: string, now = Date.now()): boolean {
  const last = adbAttempts.get(phoneId);
  if (last !== undefined && now - last < ADB_RETRY_MS) return false;
  adbAttempts.set(phoneId, now);
  return true;
}

const ADB_SERIAL = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?:\d{1,5}$/;

/** The phone's ADB address (host:port) from `nbc mobile adb connect --format json`.
 *  Keys that name an address or serial win over any other host:port in the reply. */
export function adbSerialFromConnect(stdout: string): string | undefined {
  let payload: unknown;
  try { payload = JSON.parse(stdout); } catch { return undefined; }
  const found: { key: string; value: string }[] = [];
  const visit = (value: unknown, key: string, depth: number) => {
    if (depth > 8 || value == null) return;
    if (typeof value === "string") { if (ADB_SERIAL.test(value.trim())) found.push({ key, value: value.trim() }); return; }
    if (Array.isArray(value)) { value.forEach(item => visit(item, key, depth + 1)); return; }
    if (typeof value === "object") for (const [name, child] of Object.entries(value)) visit(child, name, depth + 1);
  };
  visit(payload, "", 0);
  return (found.find(item => /serial|address|adb|device|endpoint/i.test(item.key)) ?? found[0])?.value;
}

const adbSerials = new Map<string, string>();
export const knownAdbSerial = (phoneId: string) => adbSerials.get(phoneId);
export const rememberAdbSerial = (phoneId: string, serial: string) => { adbSerials.set(phoneId, serial); };
export const forgetAdbSerial = (phoneId: string) => { adbSerials.delete(phoneId); };
