import type { GitHubStarStatus } from "./githubStarReward";

export const githubAccountKey = (owner: string) => "nextbrowser.personal.github." + owner;
export const GITHUB_ACCOUNT_CHANGED = "nextbrowser:github-account-changed";
export const GITHUB_STAR_OPENED = "nextbrowser:github-star-opened";
export const GITHUB_STAR_RETRY = "nextbrowser:github-star-retry";
export type StarWatchState = "checking" | "missing" | "unconfirmed" | "pending" | "claimed" | "revoked" | "unavailable";
export type StarWatchResult = { owner: string; login: string; state: StarWatchState };

type WatchActions = {
  active: () => boolean;
  status: () => Promise<GitHubStarStatus | null | undefined>;
  verify: () => Promise<GitHubStarStatus>;
  refreshTraffic: () => Promise<void>;
  report: (result?: StarWatchResult) => void;
};

// The server owns the reward. Poll status only, including after a claim,
// so revocation, restoration and grants made on other devices are visible.
export function watchGitHubStar(owner: string, actions: WatchActions) {
  let generation = 0;
  let busy = false;
  let lastCheck = 0;
  let previous = "";
  let awaitingReturn = "";
  const check = async (manual = false, expectedId = "") => {
    if (busy || !actions.active()) return;
    const ticket = generation;
    const current = () => ticket === generation && actions.active();
    let login = "";
    const report = (state: StarWatchState) => {
      if (current()) actions.report({ owner, login, state });
    };
    busy = true;
    lastCheck = Date.now();
    if (manual) report("checking");
    try {
      let status = await actions.status();
      if (!current()) return;
      if (!status) return report("unavailable");
      if (!status.githubUserId) return report("unconfirmed");
      login = status.githubLogin || "#" + status.githubUserId;
      if (manual && (!expectedId || expectedId === status.githubUserId) && status.required && !status.claimed) {
        report("checking");
        const id = status.githubUserId;
        try {
          status = await actions.verify();
        } catch (error) {
          if (/not.starred|stargazers/i.test(String(error))) return report(status.revoked ? "revoked" : "missing");
          throw error;
        }
        if (!current() || status.githubUserId !== id) return report("unavailable");
      }
      const state = status.revoked ? "revoked" : status.claimed ? "claimed" : status.required ? "pending" : "unavailable";
      if (state !== previous && (state === "claimed" || state === "revoked")) await actions.refreshTraffic();
      if (!current()) return;
      previous = state;
      report(state);
    } catch {
      report("unavailable");
    } finally {
      if (ticket === generation) busy = false;
    }
  };
  const reset = () => {
    generation++;
    busy = false;
    previous = "";
    awaitingReturn = "";
    actions.report(undefined);
    void check(true);
  };
  const opened = (event: Event) => { awaitingReturn = (event as CustomEvent<string>).detail; };
  const focus = () => {
    if (awaitingReturn) {
      const id = awaitingReturn;
      awaitingReturn = "";
      void check(true, id);
    } else if (Date.now() - lastCheck >= 15_000) void check();
  };
  const retry = () => void check(true);
  window.addEventListener(GITHUB_ACCOUNT_CHANGED, reset);
  window.addEventListener(GITHUB_STAR_RETRY, retry);
  window.addEventListener(GITHUB_STAR_OPENED, opened);
  window.addEventListener("focus", focus);
  const timer = window.setInterval(() => void check(), 120_000);
  void check();
  return () => {
    generation++;
    window.clearInterval(timer);
    window.removeEventListener(GITHUB_ACCOUNT_CHANGED, reset);
    window.removeEventListener(GITHUB_STAR_RETRY, retry);
    window.removeEventListener(GITHUB_STAR_OPENED, opened);
    window.removeEventListener("focus", focus);
    actions.report(undefined);
  };
}
