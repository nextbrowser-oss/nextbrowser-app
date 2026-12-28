import { beforeEach, describe, expect, it, vi } from "vitest";
import { LEVELS } from "./levels";
import { readCompletedLevels, useLearning } from "./progress";

vi.mock("../../../store", () => ({ useStore: { getState: vi.fn() } }));

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => data.clear(),
    key: () => null,
    get length() { return data.size; },
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  useLearning.setState({ ownerId: undefined, completed: new Set(), practice: undefined, celebrate: undefined, mode: "learn" });
});

describe("learning progress", () => {
  it("walks through a level's steps and completes it once", () => {
    const level = LEVELS[0];
    useLearning.getState().load("owner-a");
    useLearning.getState().startPractice(level.id);
    for (let step = 0; step < level.steps.length; step++) {
      expect(useLearning.getState().practice).toMatchObject({ levelId: level.id, stepIndex: step, finished: false });
      useLearning.getState().advancePractice();
    }
    expect(useLearning.getState().practice?.finished).toBe(true);
    expect(useLearning.getState().completed.has(level.id)).toBe(true);
    expect(useLearning.getState().celebrate).toBe(level.id);
    expect(readCompletedLevels(localStorage, "owner-a")).toEqual(new Set([level.id]));

    // Playing it again is not a second first time.
    useLearning.getState().clearCelebration();
    useLearning.getState().completeLevel(level.id);
    expect(useLearning.getState().celebrate).toBeUndefined();
  });

  it("finishes the course once, with whichever level is left", () => {
    const [left, ...others] = [LEVELS[3], ...LEVELS.filter((level) => level !== LEVELS[3])];
    const play = () => {
      useLearning.getState().startPractice(left.id);
      left.steps.forEach(() => useLearning.getState().advancePractice());
      return useLearning.getState().practice;
    };
    useLearning.setState({ completed: new Set(others.slice(1).map((level) => level.id)) });
    expect(play()).toMatchObject({ finished: true, courseFinished: false });
    useLearning.setState({ completed: new Set(others.map((level) => level.id)) });
    expect(play()).toMatchObject({ finished: true, courseFinished: true });
    expect(play()).toMatchObject({ finished: true, courseFinished: false });
  });

  it("keeps progress per account and picks the next level to show", () => {
    localStorage.setItem("learning:progress:owner-b", JSON.stringify([LEVELS[0].id, "unknown-level", 7]));
    useLearning.getState().load("owner-b");
    expect([...useLearning.getState().completed]).toEqual([LEVELS[0].id]);
    expect(useLearning.getState().selectedLevelId).toBe(LEVELS[1].id);
    useLearning.getState().load("owner-c");
    expect(useLearning.getState().completed.size).toBe(0);
    expect(useLearning.getState().selectedLevelId).toBe(LEVELS[0].id);
  });

  it("remembers the chosen Guide mode", () => {
    useLearning.getState().setMode("docs");
    expect(localStorage.getItem("learning:guide-mode")).toBe("docs");
    expect(useLearning.getState().mode).toBe("docs");
  });

  it("starts over", () => {
    useLearning.getState().completeLevel(LEVELS[0].id);
    useLearning.getState().resetProgress();
    expect(useLearning.getState().completed.size).toBe(0);
    expect(readCompletedLevels(localStorage)).toEqual(new Set());
  });
});
