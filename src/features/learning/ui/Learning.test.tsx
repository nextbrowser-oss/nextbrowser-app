// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEVELS } from "../model/levels";
import { useLearning } from "../model/progress";
import { LearningView } from "./LearningView";
import { PracticeCoach } from "./PracticeCoach";

const state = vi.hoisted(() => ({
  tab: "guide",
  utilityDialog: undefined as string | undefined,
  accountOwnerId: "owner",
  accountName: "Ann",
  accountEmail: "ann@example.com",
  ready: false,
  agentReady() { return this.ready; },
  setTab: vi.fn(),
  showLiveOverview: vi.fn(),
  setTerminalChat: vi.fn(),
}));

vi.mock("../../../store", () => {
  const useStore = Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state });
  return { useStore };
});
vi.mock("../../../lib/analytics", () => ({ trackEvent: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  state.tab = "guide";
  state.ready = false;
  useLearning.setState({ ownerId: "owner", completed: new Set(), practice: undefined, celebrate: undefined, selectedLevelId: LEVELS[0].id });
  // jsdom lays nothing out; treat every element as on screen.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Learning mode", () => {
  it.each([0, 2, 7])("moves badges into an illustrated gallery with %i earned", done => {
    useLearning.setState({ completed: new Set(LEVELS.slice(0, done).map(level => level.id)) });
    render(<LearningView onReadArticle={vi.fn()} />);
    const rank = document.querySelector(".learn-rank")!;
    expect(rank.querySelector(".learn-badges")).toBeNull();
    expect(rank.querySelector(".learn-rank-count")?.textContent).toBe(`${done} of ${LEVELS.length} levels`);
    fireEvent.click(screen.getByRole("button", { name: "Achievements" }));
    const gallery = screen.getByRole("dialog", { name: "Achievements" });
    expect(gallery.querySelectorAll("li.is-earned")).toHaveLength(done);
    expect(gallery.querySelectorAll("li:not(.is-earned)")).toHaveLength(LEVELS.length - done);
    for (const [index, item] of [...gallery.querySelectorAll("li")].entries()) {
      expect(item.querySelector("svg.level-art")).toBeTruthy();
      expect(item.querySelector("h3")?.textContent).toBe(LEVELS[index].badge);
      expect(item.querySelector("p")?.textContent).toBeTruthy();
    }
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Achievements" })).toBeNull();
    expect(useLearning.getState().completed.size).toBe(done);
  });

  it("shows the path with only the first level open", () => {
    render(<LearningView onReadArticle={vi.fn()} />);
    const nodes = screen.getAllByRole("button", { name: /^Level \d/ });
    expect(nodes).toHaveLength(LEVELS.length);
    expect(nodes[0].getAttribute("aria-label")).toMatch(/Ready to play/);
    expect(nodes[1].getAttribute("aria-label")).toMatch(/Locked/);

    fireEvent.click(nodes[1]);
    expect(screen.getByRole("button", { name: /Finish “Find your way” first/ })).toHaveProperty("disabled", true);
    // The description scrolls on its own and is reachable by keyboard.
    expect(screen.getByLabelText("Level description").tabIndex).toBe(0);
  });

  it("opens the article for the level", () => {
    const onReadArticle = vi.fn();
    render(<LearningView onReadArticle={onReadArticle} />);
    fireEvent.click(screen.getByRole("button", { name: "Read the theory" }));
    expect(onReadArticle).toHaveBeenCalledWith(LEVELS[0].articleId);
  });

  it("counts a step when the user does it in the app, then rewards the level", () => {
    render(<><LearningView onReadArticle={vi.fn()} /><PracticeCoach /></>);
    fireEvent.click(screen.getByRole("button", { name: "Start level" }));
    expect(screen.getByRole("dialog", { name: "Open your projects" })).toBeTruthy();

    // The step points at the real control and waits for the list to open.
    const control = document.createElement("button");
    control.setAttribute("data-learn", "nav-projects");
    document.body.append(control);
    act(() => { vi.advanceTimersByTime(300); });
    expect(document.querySelector(".learn-spotlight")).toBeTruthy();
    expect(document.querySelector(".learn-shade")).toBeTruthy();
    expect(useLearning.getState().practice?.stepIndex).toBe(0);

    const list = document.createElement("div");
    list.className = "recent-projects";
    list.setAttribute("role", "dialog");
    document.body.append(list);
    act(() => { vi.advanceTimersByTime(300); });
    act(() => { vi.advanceTimersByTime(800); });
    expect(useLearning.getState().practice?.stepIndex).toBe(1);

    state.tab = "live";
    act(() => { vi.advanceTimersByTime(300); });
    act(() => { vi.advanceTimersByTime(800); });

    expect(screen.getByRole("dialog", { name: "Level complete!" })).toBeTruthy();
    expect(useLearning.getState().completed.has(LEVELS[0].id)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Next level/ }));
    expect(useLearning.getState().practice).toMatchObject({ levelId: LEVELS[1].id, stepIndex: 0 });
    // Processes was taught already, so the next level opens it by itself.
    expect(state.showLiveOverview).toHaveBeenCalledOnce();
    list.remove();
    control.remove();
  });

  it("passes over a step that is already done", () => {
    state.ready = true;
    state.tab = "chat";
    const chatLevel = LEVELS.find((level) => level.id === "agent-chat")!;
    useLearning.setState({ completed: new Set(LEVELS.slice(0, 3).map((level) => level.id)) });
    render(<PracticeCoach />);
    act(() => { useLearning.getState().startPractice(chatLevel.id); });
    act(() => { vi.advanceTimersByTime(300); });
    act(() => { vi.advanceTimersByTime(800); });
    // "Open the project chat" was already true, then "Connect the agent" is skipped.
    act(() => { vi.advanceTimersByTime(300); });
    expect(chatLevel.steps[useLearning.getState().practice!.stepIndex].id).toBe("picker");
  });

  it("lifts the shade while another window covers the control", () => {
    const control = document.createElement("button");
    control.setAttribute("data-learn", "nav-projects");
    const cover = document.createElement("div");
    document.body.append(control, cover);
    let onTop: Element = control;
    document.elementFromPoint = () => onTop;
    try {
      render(<PracticeCoach />);
      act(() => { useLearning.getState().startPractice(LEVELS[0].id); });
      expect(document.querySelector(".learn-shade")).toBeTruthy();
      onTop = cover;
      act(() => { vi.advanceTimersByTime(300); });
      expect(document.querySelector(".learn-shade")).toBeNull();
    } finally {
      delete (document as Partial<Document>).elementFromPoint;
      control.remove();
      cover.remove();
    }
  });

  it("ends the course with an example task, unless a message is already begun", () => {
    const finish = () => act(() => useLearning.setState({
      practice: { levelId: LEVELS[6].id, stepIndex: 2, finished: true, courseFinished: true },
    }));
    const staged = vi.fn();
    window.addEventListener("nextbrowser:guide-draft", staged);
    const composer = document.createElement("textarea");
    composer.setAttribute("data-learn", "composer");
    document.body.append(composer);
    try {
      render(<PracticeCoach />);
      finish();
      expect(screen.getByRole("dialog", { name: "Learning complete!" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Start your first task" }));
      expect(staged).toHaveBeenCalledOnce();
      expect(state.setTab).toHaveBeenLastCalledWith("chat");
      expect(screen.queryByRole("dialog")).toBeNull();

      composer.value = "My own message";
      finish();
      fireEvent.click(screen.getByRole("button", { name: "Start your first task" }));
      expect(staged).toHaveBeenCalledOnce();
    } finally {
      composer.remove();
      window.removeEventListener("nextbrowser:guide-draft", staged);
    }
  });

  it("can be left at any step", () => {
    render(<PracticeCoach />);
    act(() => { useLearning.getState().startPractice(LEVELS[0].id); });
    fireEvent.click(screen.getByRole("button", { name: "Leave the level" }));
    expect(useLearning.getState().practice).toBeUndefined();
    expect(useLearning.getState().completed.size).toBe(0);
  });
});
