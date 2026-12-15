// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { GITHUB_ACCOUNT_CHANGED, GITHUB_STAR_OPENED, GITHUB_STAR_RETRY, githubAccountKey, watchGitHubStar } from "./githubStarWatcher";

vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));

const key = githubAccountKey("owner");
const info = { githubUserId: "42", required: true, claimed: false, revoked: false, rewardBytes: 1_000_000_000, repoUrl: "https://github.com/nextbrowser-oss/nextbrowser-app" };
const makeActions = () => ({
  active: () => true,
  status: vi.fn(async () => info),
  verify: vi.fn(async () => ({ ...info, required: false, claimed: true })),
  refreshTraffic: vi.fn(async () => {}),
  report: vi.fn(),
});
let stop: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockResolvedValue({ id: "42" });
  localStorage.setItem(key, "selected");
});
afterEach(() => {
  stop?.();
  localStorage.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("refreshes newly granted traffic and observes later revocation without using gh", async () => {
  const actions = makeActions();
  stop = watchGitHubStar("owner", actions);
  await vi.advanceTimersByTimeAsync(0);
  expect(actions.report).toHaveBeenLastCalledWith(expect.objectContaining({ state: "pending" }));
  actions.status.mockResolvedValue({ ...info, claimed: true, required: false });
  await vi.advanceTimersByTimeAsync(240_000);
  expect(actions.refreshTraffic).toHaveBeenCalledOnce();
  expect(actions.report).toHaveBeenLastCalledWith(expect.objectContaining({ state: "claimed" }));
  actions.status.mockResolvedValue({ ...info, revoked: true });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(actions.report).toHaveBeenLastCalledWith(expect.objectContaining({ state: "revoked" }));
  expect(actions.verify).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it("uses only a verified server identity for the manual check", async () => {
  const actions = makeActions();
  actions.status.mockResolvedValueOnce({ ...info, githubUserId: "" });
  stop = watchGitHubStar("owner", actions);
  await vi.advanceTimersByTimeAsync(0);
  expect(actions.report).toHaveBeenLastCalledWith(expect.objectContaining({ state: "unconfirmed" }));
  expect(actions.verify).not.toHaveBeenCalled();
  window.dispatchEvent(new Event(GITHUB_ACCOUNT_CHANGED));
  window.dispatchEvent(new Event(GITHUB_STAR_RETRY));
  await vi.advanceTimersByTimeAsync(0);
  expect(actions.verify).toHaveBeenCalledOnce();
  expect(actions.report).toHaveBeenLastCalledWith(expect.objectContaining({ state: "claimed" }));
});

it("checks once on return from GitHub even when the last poll was recent", async () => {
  const actions = makeActions();
  stop = watchGitHubStar("owner", actions);
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(new CustomEvent(GITHUB_STAR_OPENED, { detail: "42" }));
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(new Event("focus"));
  expect(actions.verify).toHaveBeenCalledOnce();
  expect(actions.report).toHaveBeenLastCalledWith(expect.objectContaining({ state: "claimed" }));
});

it("does not verify a changed identity or promise a grant without an eligible balance", async () => {
  const actions = makeActions();
  stop = watchGitHubStar("owner", actions);
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(new CustomEvent(GITHUB_STAR_OPENED, { detail: "99" }));
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  expect(actions.verify).not.toHaveBeenCalled();
  actions.status.mockResolvedValue({ ...info, required: false });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(actions.report).toHaveBeenLastCalledWith(expect.objectContaining({ state: "unavailable" }));
});

it("ignores late results after sign-out", async () => {
  const actions = makeActions();
  stop = watchGitHubStar("owner", actions);
  stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(actions.report).toHaveBeenLastCalledWith(undefined);
  expect(actions.verify).not.toHaveBeenCalled();
});
