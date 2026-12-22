import type { ProxyTraffic } from "../types";

/**
 * Free traffic gate.
 *
 * New accounts start with a small proxy limit (1 MiB) and are shown exactly
 * that: the full 1 GiB is a reward (a GitHub star, or an admin grant), not
 * traffic they already hold. When the small limit is reached the traffic
 * pauses until the limit is raised.
 *
 * Migrated legacy accounts retain their exact balance, which can be less than
 * the new-account review threshold. The backend marks them explicitly.
 */
export const freeTrafficAllowanceBytes = 1024 * 1024 * 1024;
const nodeMavenTrialBytes = 1_000_000_000;

export type TrafficGateState =
  /** No proxy allocation is known yet. */
  | "unknown"
  /** The account has no enforced traffic limit at all. */
  | "unlimited"
  /** The account holds at least the full free allowance. */
  | "open"
  /** The account is inside the gate but still has traffic left. */
  | "gated"
  /** The gate closed: traffic is paused until an admin grants more. */
  | "blocked";

export function trafficGateState(proxyTraffic?: ProxyTraffic | null): TrafficGateState {
  if (!proxyTraffic) return "unknown";
  if (!proxyTraffic.limited) return "unlimited";
  if (proxyTraffic.limit_bytes == null) return "unknown";
  if (proxyTraffic.provider === "nodemaven" && proxyTraffic.legacy_migrated) return "open";
  // NodeMaven allocates its reseller trial in decimal GB. Do not classify
  // that full 1 GB allocation as the older small-allocation Discord gate.
  if (proxyTraffic.provider === "nodemaven" && proxyTraffic.limit_bytes >= nodeMavenTrialBytes) return "open";
  if (proxyTraffic.limit_bytes >= freeTrafficAllowanceBytes) return "open";

  const remainingBytes =
    proxyTraffic.remaining_bytes ?? proxyTraffic.limit_bytes - proxyTraffic.used_bytes;
  return remainingBytes > 0 ? "gated" : "blocked";
}

/** The allocation the account is shown: its real proxy limit. */
export function trafficAllowanceBytes(proxyTraffic?: ProxyTraffic | null): number | null {
  switch (trafficGateState(proxyTraffic)) {
    case "gated":
    case "blocked":
    case "open":
      return proxyTraffic?.limit_bytes ?? null;
    default:
      return null;
  }
}

export function trafficAllowanceRemainingBytes(proxyTraffic?: ProxyTraffic | null): number | null {
  const allowanceBytes = trafficAllowanceBytes(proxyTraffic);
  if (allowanceBytes == null || !proxyTraffic) return null;
  const state = trafficGateState(proxyTraffic);
  // Nothing is usable while the gate is closed.
  if (state === "blocked") return 0;
  if (proxyTraffic.remaining_bytes != null) return Math.max(proxyTraffic.remaining_bytes, 0);
  return Math.max(allowanceBytes - proxyTraffic.used_bytes, 0);
}

export function trafficAllowanceFraction(proxyTraffic?: ProxyTraffic | null): number {
  const allowanceBytes = trafficAllowanceBytes(proxyTraffic);
  if (!allowanceBytes || !proxyTraffic) return 0;
  return Math.min(Math.max(proxyTraffic.used_bytes / allowanceBytes, 0), 1);
}

export function trafficGateStateLabel(proxyTraffic?: ProxyTraffic | null): string {
  const state = trafficGateState(proxyTraffic);
  if (state === "blocked") return "paused";
  if (state === "gated") return "ok";
  return proxyTraffic?.state ?? "unknown";
}

export type TrafficGateTone = "ok" | "warn" | "paused" | "neutral";

/** How the state label should look: only traffic that can still be used looks healthy. */
export function trafficGateStateTone(proxyTraffic?: ProxyTraffic | null): TrafficGateTone {
  const state = trafficGateState(proxyTraffic);
  if (state === "blocked") return "paused";
  if (state === "gated") return "ok";
  switch (proxyTraffic?.state) {
    case "ok": return "ok";
    case "near_limit": return "warn";
    case "exhausted": return "paused";
    default: return "neutral";
  }
}
