import { GUIDE_FEATURE_GROUPS, type GuideFeature, type GuideFeatureGroup } from "./guideFeatures";

/**
 * Features the Guide suggests next, most useful first. Profiles, the agent and
 * Chat are left out: the Get started steps already lead to them.
 */
export const GUIDE_SUGGESTION_ORDER = [
  "skills",
  "automation",
  "identity",
  "personal-proxies",
  "scheduled",
  "projects",
  "traffic",
  "mini-apps",
  "workspaces",
  "connectors",
  "extensions",
] as const;

export const GUIDE_SUGGESTION_LIMIT = 3;

export interface GuideUsageSignals {
  scheduledRuns: number;
  personalProxies: number;
  workspaces: number;
  /** Projects (conversations) in the active workspace. */
  projects: number;
  /** The Get started steps: once done, their features are no longer new. */
  profiles?: number;
  agentReady?: boolean;
  sessionStarted?: boolean;
  firstTaskSent?: boolean;
}

/** Features the account already uses, read from app state rather than Guide clicks. */
export function guideFeaturesInUse(signals: GuideUsageSignals): Set<string> {
  const used = new Set<string>();
  if (signals.scheduledRuns > 0) used.add("scheduled");
  if (signals.personalProxies > 0) used.add("personal-proxies");
  if (signals.workspaces > 1) used.add("workspaces");
  if (signals.projects > 1) used.add("projects");
  if ((signals.profiles ?? 0) > 0) used.add("profiles");
  if (signals.agentReady) used.add("agents");
  if (signals.sessionStarted) used.add("live");
  if (signals.firstTaskSent) used.add("conversations");
  return used;
}

export function pickGuideSuggestions(
  explored: ReadonlySet<string>,
  inUse: ReadonlySet<string>,
  limit = GUIDE_SUGGESTION_LIMIT,
): GuideFeature[] {
  const byId = new Map(GUIDE_FEATURE_GROUPS.flatMap((group) => group.features).map((feature) => [feature.id, feature]));
  return GUIDE_SUGGESTION_ORDER
    .filter((id) => !explored.has(id) && !inUse.has(id))
    .map((id) => byId.get(id))
    .filter((feature): feature is GuideFeature => !!feature)
    .slice(0, limit);
}

export type GuideGroupFilter = "all" | string;

/** Groups narrowed to one section and to features whose title, caption or keywords contain the query. */
export function filterGuideGroups(
  groups: readonly GuideFeatureGroup[],
  filter: GuideGroupFilter,
  query: string,
): GuideFeatureGroup[] {
  const needle = query.trim().toLocaleLowerCase();
  return groups
    .filter((group) => filter === "all" || group.id === filter)
    .map((group) => ({
      ...group,
      features: group.features.filter((feature) => !needle
        || `${feature.title} ${feature.caption} ${feature.keywords ?? ""}`.toLocaleLowerCase().includes(needle)),
    }))
    .filter((group) => group.features.length > 0);
}

type ExploredStorage = Pick<Storage, "getItem" | "setItem">;

const exploredKey = (ownerId?: string) => `guide:explored:${ownerId || "local"}`;

/** Features this account has opened from the Guide. */
export function readGuideExplored(storage: ExploredStorage, ownerId?: string): Set<string> {
  try {
    const value: unknown = JSON.parse(storage.getItem(exploredKey(ownerId)) ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function rememberGuideExplored(storage: ExploredStorage, ownerId: string | undefined, featureId: string): Set<string> {
  const explored = readGuideExplored(storage, ownerId);
  explored.add(featureId);
  try {
    storage.setItem(exploredKey(ownerId), JSON.stringify([...explored]));
  } catch {
    // The suggestion then reappears next time; nothing else depends on it.
  }
  return explored;
}
