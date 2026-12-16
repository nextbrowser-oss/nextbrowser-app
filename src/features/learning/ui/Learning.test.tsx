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
  it("keeps a zoomed level card within the path after scrolling", () => {
    const { container } = render(<div className="guide-page"><LearningView onReadArticle={vi.fn()} /></div>);
    const page = container.querySelector<HTMLElement>(".guide-page")!;
    const frame = container.querySelector<HTMLElement>(".learn-level-frame")!;
    frame.style.position = "absolute";
    Object.defineProperty(frame, "currentCSSZoom", { value: 1.5 });
    vi.spyOn(page, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1200, 700));
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -180, 800, 900));

    fireEvent.scroll(page);
    act(() => vi.advanceTimersByTime(32));

    // The sticky top is 40 + 12 * 1.5. The path ends at 720.
    expect(frame.style.getPropertyValue("--level-card-height")).toBe("441px");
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
    state.tab = "guide";
    act(() => { vi.advanceTimersByTime(300); });
    act(() => { vi.advanceTimersByTime(800); });

    expect(screen.getByRole("dialog", { name: "Level complete!" })).toBeTruthy();
    expect(useLearning.getState().completed.has(LEVELS[0].id)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Next level/ }));
    expect(useLearning.getState().practice).toMatchObject({ levelId: LEVELS[1].id, stepIndex: 0 });
    list.remove();
    control.remove();
  });

  it("passes over a step that is already done", () => {
    state.ready = true;
    state.tab = "chat";
    const chatLevel = LEVELS.find((level) => level.id === "agent-chat")!;
    useLearning.setState({ completed: new Set(LEVELS.slice(0, 2).map((level) => level.id)) });
    render(<PracticeCoach />);
    act(() => { useLearning.getState().startPractice(chatLevel.id); });
    act(() => { vi.advanceTimersByTime(300); });
    act(() => { vi.advanceTimersByTime(800); });
    // "Open the project chat" was already true, then "Connect the agent" is skipped.
    act(() => { vi.advanceTimersByTime(300); });
    expect(chatLevel.steps[useLearning.getState().practice!.stepIndex].id).toBe("picker");
  });

  it("can be left at any step", () => {
    render(<PracticeCoach />);
    act(() => { useLearning.getState().startPractice(LEVELS[0].id); });
    fireEvent.click(screen.getByRole("button", { name: "Leave the level" }));
    expect(useLearning.getState().practice).toBeUndefined();
    expect(useLearning.getState().completed.size).toBe(0);
  });
});
