// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GitHubStarStatus } from "../lib/githubStarReward";
import { GITHUB_STARS_REFRESH_EVENT } from "../lib/githubStarReward";
import { discordUrl, repoUrl } from "../constants";
import { TooltipProvider } from "../shared/ui";
import { CommunityControls } from "./CommunityControls";

const fixture = vi.hoisted(() => ({
  githubStar: undefined as GitHubStarStatus | null | undefined,
  invoke: vi.fn(async () => 67),
  verifyGitHubStar: vi.fn(async () => undefined),
}));
vi.mock("../store", () => ({ useStore: (select: (state: typeof fixture) => unknown) => select(fixture) }));
vi.mock("../electronBridge", () => ({ invoke: fixture.invoke }));
vi.mock("../lib/analytics", () => ({ trackEvent: vi.fn() }));
const status: GitHubStarStatus = { required: true, claimed: false, revoked: false, repoUrl, rewardBytes: 1_000_000_000 };
const view = () => <TooltipProvider><CommunityControls /></TooltipProvider>;
afterEach(() => { cleanup(); vi.restoreAllMocks(); fixture.invoke.mockClear(); fixture.verifyGitHubStar.mockReset(); fixture.githubStar = undefined; });

it("offers a decimal GB and checks once on return from GitHub", async () => {
  fixture.githubStar = status;
  const { rerender } = render(view());
  fireEvent.click(screen.getByRole("button", { name: "Get 1 GB" }));
  expect(screen.getByRole("dialog", { name: "Get 1 GB" }).textContent).toContain("GitHub connected");
  fireEvent(window, new Event("focus"));
  expect(fixture.verifyGitHubStar).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Open GitHub" }));
  expect(fixture.invoke).toHaveBeenCalledWith("open_external", { url: repoUrl });
  await act(async () => { fireEvent(window, new Event("focus")); });
  await act(async () => { fireEvent(window, new Event("focus")); });
  expect(fixture.verifyGitHubStar).toHaveBeenCalledTimes(1);
  fixture.githubStar = { ...status, required: false, claimed: true };
  rerender(view());
  expect(screen.queryByText("Get 1 GB")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("allows manual verification and does not retry on focus afterwards", async () => {
  fixture.githubStar = status;
  fixture.verifyGitHubStar.mockRejectedValueOnce(new Error("Star missing"));
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Get 1 GB" }));
  fireEvent.click(screen.getByRole("button", { name: "Open GitHub" }));
  fireEvent.click(screen.getByRole("button", { name: "Check and get 1 GB" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Star missing");
  await act(async () => { fireEvent(window, new Event("focus")); });
  expect(fixture.verifyGitHubStar).toHaveBeenCalledTimes(1);
});

it("keeps the star status and its tooltip on GitHub while Discord stays neutral", async () => {
  fixture.githubStar = status;
  const { rerender } = render(view());
  const github = screen.getByRole("button", { name: "Star Nextbrowser on GitHub" });
  const discord = screen.getByRole("button", { name: "Join Nextbrowser on Discord" });
  const discordClasses = discord.className;
  expect(github.className).toContain("community-github--missing");
  fireEvent.pointerOver(github);
  expect((await screen.findByRole("tooltip")).textContent).toContain("Star Nextbrowser on GitHub and get 1 GB of free proxy traffic");
  fixture.githubStar = { ...status, required: false, claimed: true };
  rerender(view());
  expect(github.className).toContain("community-github--verified");
  expect(github.querySelector(".github-star-count")?.textContent).toBe("67");
  expect(screen.getByRole("tooltip").textContent).toBe("Star reward confirmed.");
  expect(discord.className).toBe(discordClasses);
  fixture.githubStar = { ...status, claimed: true, revoked: true };
  rerender(view());
  expect(github.className).toContain("community-github--missing");
  expect(screen.getByRole("tooltip").textContent).toBe("You removed your GitHub star");
  expect(discord.className).toBe(discordClasses);
  fireEvent.pointerOut(github);
  fireEvent.pointerOver(discord);
  await screen.findByText("Join Nextbrowser on Discord");
});

it("shows the red GitHub offer even when the server does not require a star", async () => {
  fixture.githubStar = { ...status, required: false };
  render(view());
  const github = screen.getByRole("button", { name: "Star Nextbrowser on GitHub" });
  expect(github.className).toContain("community-github--missing");
  fireEvent.pointerOver(github);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Star Nextbrowser on GitHub and get 1 GB of free proxy traffic");
});

it.each([undefined, null])("keeps unavailable account status neutral (%s)", async value => {
  fixture.githubStar = value;
  render(view());
  const github = screen.getByRole("button", { name: "Star Nextbrowser on GitHub" });
  expect(github.className).toContain("community-github--unknown");
  fireEvent.pointerOver(github);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Star Nextbrowser on GitHub and get 1 GB of free proxy traffic");
});

it("retains the repository count, refresh signal and separate community destinations", async () => {
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  render(view());
  await screen.findByText("67");
  fireEvent.click(screen.getByRole("button", { name: "Star Nextbrowser on GitHub" }));
  fireEvent.click(screen.getByRole("button", { name: "Join Nextbrowser on Discord" }));
  expect(open.mock.calls.map(call => call[0])).toEqual([repoUrl, discordUrl]);
  fireEvent(window, new Event(GITHUB_STARS_REFRESH_EVENT));
  expect(fixture.invoke).toHaveBeenLastCalledWith("github_stars", { refresh: true });
  await act(async () => {});
});
