// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLearning } from "../features/learning";
import { GuideUsageSection } from "./GuideUsageDemos";
import { GuideView } from "./GuideView";

const state = vi.hoisted(() => ({
  showOnboardingAgain: vi.fn(),
  setTab: vi.fn(),
  openLiveSession: vi.fn(),
  setTerminalChat: vi.fn(),
  setDashboardKeyPromptOpen: vi.fn(),
  setSidebarCollapsed: vi.fn(),
  authed: true,
  agentId: "claude",
  agentReady: () => true,
  profiles: [{ name: "work" }],
  workspaces: [{ id: "ws", profileNames: ["work"] }],
  activeWorkspaceId: "ws",
  selectedProfile: "work",
  statuses: { work: "stopped" } as Record<string, string>,
  profileSessions: {},
  defaultSession: undefined,
  accountOwnerId: "owner",
  conversations: [],
  scheduledRuns: [],
  personalProxies: [],
}));

vi.mock("../store", () => ({ useStore: (select: (s: typeof state) => unknown) => select(state) }));
vi.mock("../lib/analytics", () => ({ trackEvent: vi.fn() }));

const events: string[] = [];
const record = (event: Event) => events.push(event.type);

beforeEach(() => {
  vi.clearAllMocks();
  // These cover the Documentation side of the Guide; Learning has its own tests.
  useLearning.setState({ mode: "docs", articleId: undefined });
  events.length = 0;
  // Reduced motion keeps the example animations still; Guide events then run at once.
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  for (const name of ["nextbrowser:open-personal-proxies", "nextbrowser:start-selected-profile"]) window.addEventListener(name, record);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const name of ["nextbrowser:open-personal-proxies", "nextbrowser:start-selected-profile"]) window.removeEventListener(name, record);
});

const card = (id: string) => document.querySelector<HTMLButtonElement>(`[data-guide-feature="${id}"]`)!;

it("opens a view straight away when the action only navigates", () => {
  render(<GuideView onOpenAgentSettings={vi.fn()} />);

  fireEvent.click(card("automation"));
  expect(state.setTab).toHaveBeenCalledWith("automation");
  fireEvent.click(card("personal-proxies"));
  expect(events).toEqual(["nextbrowser:open-personal-proxies"]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("still asks before the Guide starts a profile", () => {
  render(<GuideView onOpenAgentSettings={vi.fn()} />);

  fireEvent.click(screen.getByRole("button", { name: /^Start session\./ }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(events).toEqual([]);
});

it("asks before a Chat example replaces the current draft", () => {
  render(<GuideUsageSection />);

  fireEvent.click(screen.getByRole("button", { name: "Browse skills: Run a reusable skill" }));
  expect(state.setTab).toHaveBeenCalledWith("skills");
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Prepare in Chat: Collect a live list" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("suggests three features above the full Explore list", () => {
  localStorage.removeItem("guide:explored:owner");
  render(<GuideView onOpenAgentSettings={vi.fn()} />);

  expect(screen.getByText("Try next")).toBeTruthy();
  expect(document.querySelectorAll(".guide-suggestions .guide-suggestion")).toHaveLength(3);
  expect(screen.getByRole("heading", { name: "Explore" })).toBeTruthy();
  expect(document.querySelectorAll(".guide-feature-group .feature-card")).toHaveLength(15);
});

it("hides the suggestions once every one has been explored", () => {
  localStorage.setItem("guide:explored:owner", JSON.stringify([
    "skills", "automation", "identity", "personal-proxies", "scheduled", "projects",
    "traffic", "mini-apps", "workspaces", "connectors", "extensions",
  ]));
  render(<GuideView onOpenAgentSettings={vi.fn()} />);

  expect(screen.queryByText("Try next")).toBeNull();
  expect(document.querySelectorAll(".guide-feature-group .feature-card")).toHaveLength(15);
  localStorage.removeItem("guide:explored:owner");
});

it("marks unopened features as new and counts the rest as explored", () => {
  localStorage.setItem("guide:explored:owner", JSON.stringify(["skills"]));
  render(<GuideView onOpenAgentSettings={vi.fn()} />);

  // Skills was opened; profiles, the agent and the first session come from Get started.
  const newIds = [...document.querySelectorAll(".guide-feature-group .feature-card")]
    .filter((element) => element.querySelector(".feature-new-badge"))
    .map((element) => element.getAttribute("data-guide-feature"));
  expect(newIds).not.toContain("skills");
  expect(newIds).not.toContain("profiles");
  expect(newIds).toContain("automation");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(String(15 - newIds.length));
  localStorage.removeItem("guide:explored:owner");
});

it("narrows the list by section and by search text", () => {
  render(<GuideView onOpenAgentSettings={vi.fn()} />);
  const shown = () => [...document.querySelectorAll(".guide-feature-group .feature-card")]
    .map((element) => element.getAttribute("data-guide-feature"));

  fireEvent.click(screen.getByRole("button", { name: "Integrations" }));
  expect(shown()).toEqual(["connectors", "extensions"]);

  fireEvent.click(screen.getByRole("button", { name: "All" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search features" }), { target: { value: "cron" } });
  expect(shown()).toEqual(["scheduled"]);

  fireEvent.change(screen.getByRole("searchbox", { name: "Search features" }), { target: { value: "zzz" } });
  expect(shown()).toEqual([]);
  expect(screen.getByRole("status").textContent).toContain("zzz");
});
