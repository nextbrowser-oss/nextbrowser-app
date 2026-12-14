import { create } from "zustand";
import { LEVELS } from "./levels";

export type GuideMode = "learn" | "docs";

type ProgressStorage = Pick<Storage, "getItem" | "setItem">;

const progressKey = (ownerId?: string) => `learning:progress:${ownerId || "local"}`;
const MODE_KEY = "learning:guide-mode";

export function readCompletedLevels(storage: ProgressStorage, ownerId?: string): Set<string> {
  try {
    const value: unknown = JSON.parse(storage.getItem(progressKey(ownerId)) ?? "[]");
    const known = new Set(LEVELS.map((level) => level.id));
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && known.has(id)) : []);
  } catch {
    return new Set();
  }
}

function writeCompletedLevels(storage: ProgressStorage, ownerId: string | undefined, completed: ReadonlySet<string>) {
  try {
    storage.setItem(progressKey(ownerId), JSON.stringify([...completed]));
  } catch {
    // Progress then lasts until the app restarts.
  }
}

function readMode(storage: ProgressStorage): GuideMode {
  try {
    return storage.getItem(MODE_KEY) === "docs" ? "docs" : "learn";
  } catch {
    return "learn";
  }
}

export interface Practice {
  levelId: string;
  stepIndex: number;
  /** Set when the last step is done; the coach then shows the reward. */
  finished: boolean;
  /** Set when that step also completed the last open level of the whole path. */
  courseFinished?: boolean;
}

interface LearningState {
  ownerId?: string;
  completed: Set<string>;
  mode: GuideMode;
  selectedLevelId: string;
  /** Article open in Documentation, if any. */
  articleId?: string;
  practice?: Practice;
  /** Level whose completion is being celebrated in the Guide. */
  celebrate?: string;
  load: (ownerId?: string) => void;
  setMode: (mode: GuideMode) => void;
  selectLevel: (levelId: string) => void;
  openArticle: (articleId?: string) => void;
  startPractice: (levelId: string) => void;
  advancePractice: () => void;
  stopPractice: () => void;
  completeLevel: (levelId: string) => void;
  clearCelebration: () => void;
  resetProgress: () => void;
}

const storage = (): ProgressStorage | undefined => (typeof localStorage === "undefined" ? undefined : localStorage);

/** The first level that is not done yet, or the last one when all are. */
function nextLevelId(completed: ReadonlySet<string>) {
  return (LEVELS.find((level) => !completed.has(level.id)) ?? LEVELS[LEVELS.length - 1]).id;
}

export const useLearning = create<LearningState>((set, get) => {
  const initial = storage() ? readCompletedLevels(storage()!) : new Set<string>();
  return {
    completed: initial,
    mode: storage() ? readMode(storage()!) : "learn",
    selectedLevelId: nextLevelId(initial),
    load: (ownerId) => {
      if (get().ownerId === ownerId && get().completed.size) return;
      const completed = storage() ? readCompletedLevels(storage()!, ownerId) : new Set<string>();
      set({ ownerId, completed, selectedLevelId: nextLevelId(completed) });
    },
    setMode: (mode) => {
      try { storage()?.setItem(MODE_KEY, mode); } catch { /* the default returns next time */ }
      set({ mode });
    },
    selectLevel: (selectedLevelId) => set({ selectedLevelId }),
    openArticle: (articleId) => set({ articleId }),
    startPractice: (levelId) => set({ practice: { levelId, stepIndex: 0, finished: false }, selectedLevelId: levelId }),
    advancePractice: () => {
      const practice = get().practice;
      if (!practice || practice.finished) return;
      const level = LEVELS.find((item) => item.id === practice.levelId);
      if (!level) return;
      if (practice.stepIndex + 1 < level.steps.length) {
        set({ practice: { ...practice, stepIndex: practice.stepIndex + 1 } });
        return;
      }
      const firstTime = !get().completed.has(level.id);
      get().completeLevel(level.id);
      const courseFinished = firstTime && LEVELS.every((item) => get().completed.has(item.id));
      set({ practice: { ...practice, finished: true, courseFinished } });
    },
    stopPractice: () => set({ practice: undefined }),
    completeLevel: (levelId) => {
      const completed = new Set(get().completed);
      const firstTime = !completed.has(levelId);
      completed.add(levelId);
      const target = storage();
      if (target) writeCompletedLevels(target, get().ownerId, completed);
      set({ completed, celebrate: firstTime ? levelId : get().celebrate });
    },
    clearCelebration: () => set({ celebrate: undefined }),
    resetProgress: () => {
      const completed = new Set<string>();
      const target = storage();
      if (target) writeCompletedLevels(target, get().ownerId, completed);
      set({ completed, selectedLevelId: nextLevelId(completed), practice: undefined, celebrate: undefined });
    },
  };
});
