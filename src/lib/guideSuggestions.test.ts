import { describe, expect, it } from "vitest";
import { GUIDE_FEATURE_GROUPS } from "./guideFeatures";
import {
  GUIDE_SUGGESTION_ORDER,
  guideFeaturesInUse,
  pickGuideSuggestions,
  readGuideExplored,
  rememberGuideExplored,
} from "./guideSuggestions";

const memory = () => {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
};
const none = new Set<string>();

describe("Guide suggestions", () => {
  it("only suggests real features, never the Get started basics", () => {
    const ids = new Set(GUIDE_FEATURE_GROUPS.flatMap((group) => group.features.map((feature) => feature.id)));
    expect(GUIDE_SUGGESTION_ORDER.filter((id) => !ids.has(id))).toEqual([]);
    expect(GUIDE_SUGGESTION_ORDER).not.toContain("profiles");
    expect(GUIDE_SUGGESTION_ORDER).not.toContain("agents");
    expect(GUIDE_SUGGESTION_ORDER).not.toContain("conversations");
  });

  it("starts with the three most useful features", () => {
    expect(pickGuideSuggestions(none, none).map((feature) => feature.id)).toEqual(["skills", "automation", "identity"]);
  });

  it("skips features the account already uses or opened from the Guide", () => {
    const inUse = guideFeaturesInUse({ scheduledRuns: 2, personalProxies: 1, workspaces: 1, projects: 1 });
    expect([...inUse].sort()).toEqual(["personal-proxies", "scheduled"]);

    const picked = pickGuideSuggestions(new Set(["skills", "identity"]), inUse);
    expect(picked.map((feature) => feature.id)).toEqual(["automation", "projects", "traffic"]);
  });

  it("suggests nothing once everything has been explored", () => {
    expect(pickGuideSuggestions(new Set(GUIDE_SUGGESTION_ORDER), none)).toEqual([]);
  });

  it("remembers explored features per account and survives bad storage", () => {
    const storage = memory();
    rememberGuideExplored(storage, "a", "skills");
    rememberGuideExplored(storage, "a", "automation");
    expect([...readGuideExplored(storage, "a")]).toEqual(["skills", "automation"]);
    expect(readGuideExplored(storage, "b").size).toBe(0);

    storage.setItem("guide:explored:c", "{not json");
    expect(readGuideExplored(storage, "c").size).toBe(0);
  });
});
