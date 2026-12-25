import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ARTICLES } from "./articles";
import { LEVELS, RANKS, levelStates, rankFor, stepTargets } from "./levels";

vi.mock("../../../store", () => ({ useStore: { getState: vi.fn() } }));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [file] : [];
  });
}

/** Every `data-learn` value the interface renders, with the dynamic ones expanded. */
function renderedTargets(): Set<string> {
  const source = sourceFiles(path.resolve(__dirname, "../../../components")).map((file) => readFileSync(file, "utf8")).join("\n");
  const targets = new Set([...source.matchAll(/data-learn="([^"]+)"/g)].map((match) => match[1]));
  const dynamic: Array<[RegExp, string[]]> = [
    [/data-learn=\{tab === returnTab \? "nav-home" : undefined\}/, ["nav-home"]],
    [/data-learn=\{`nav-\$\{item\.id\}`\}/, ["scheduled", "guide", "live", "skills", "mini-apps", "connectors", "mcp"].map((id) => `nav-${id}`)],
    [/data-learn=\{`skills-tab-\$\{item\.id\}`\}/, ["skills-tab-my-skills"]],
    [/data-learn=\{`automation-\$\{item\}`\}/, ["recorder", "workflows", "artifacts"].map((id) => `automation-${id}`)],
  ];
  for (const [pattern, values] of dynamic) {
    if (pattern.test(source)) values.forEach((value) => targets.add(value));
  }
  return targets;
}

describe("Guide levels", () => {
  it("opens levels one after another", () => {
    expect(levelStates(new Set())).toEqual(["available", ...Array(LEVELS.length - 1).fill("locked")]);
    expect(levelStates(new Set([LEVELS[0].id])).slice(0, 3)).toEqual(["complete", "available", "locked"]);
    // A replayed or imported later level does not unlock the ones in between.
    expect(levelStates(new Set([LEVELS[2].id])).slice(0, 4)).toEqual(["available", "locked", "complete", "available"]);
  });

  it("raises the rank with completed levels", () => {
    expect(rankFor(0).current).toBe(RANKS[0]);
    expect(rankFor(0).next).toBe(RANKS[1]);
    expect(rankFor(LEVELS.length).current).toBe(RANKS[RANKS.length - 1]);
    expect(rankFor(LEVELS.length).next).toBeUndefined();
    expect(RANKS.map((rank) => rank.minLevels)).toEqual([0, 2, 4, 6, 7]);
  });

  it("gives every level text, a reward, an article and practice steps", () => {
    expect(new Set(LEVELS.map((level) => level.id)).size).toBe(LEVELS.length);
    for (const level of LEVELS) {
      expect(level.title && level.summary && level.outcome && level.badge).toBeTruthy();
      expect(level.description.length).toBeGreaterThan(0);
      expect(ARTICLES.some((article) => article.id === level.articleId), level.id).toBe(true);
      expect(level.steps.length).toBeGreaterThanOrEqual(2);
      expect(new Set(level.steps.map((step) => step.id)).size).toBe(level.steps.length);
      for (const step of level.steps) expect(step.title && step.hint, `${level.id}/${step.id}`).toBeTruthy();
    }
  });

  it("teaches every step only once", () => {
    const steps = LEVELS.flatMap((level) => level.steps);
    expect(new Set(steps.map((step) => step.title)).size).toBe(steps.length);
    expect(new Set(steps.map((step) => step.hint)).size).toBe(steps.length);
  });

  it("points only at controls the interface really renders", () => {
    const rendered = renderedTargets();
    const missing = LEVELS.flatMap((level) => level.steps.flatMap((step) => stepTargets(step)
      .filter((target) => !rendered.has(target)).map((target) => `${level.id}/${step.id}: ${target}`)));
    expect(missing).toEqual([]);
  });
});

it("guides a disconnected user to the composer while the connect action is inside the picker", () => {
  const connect = LEVELS.find(level => level.id === "agent-chat")!.steps.find(step => step.id === "connect")!;
  expect(stepTargets(connect)).toEqual(["agent-connect", "agent-picker"]);
});
