import { humanBytes } from "../types";
import { translate } from "../shared/lib/i18n";

/**
 * The GitHub star reward, as the main process reads it from the backend.
 *
 * An account that signed in with GitHub starts with a tiny proxy limit. It is
 * asked to star the Nextbrowser repository; the backend checks the star and
 * raises the limit to `rewardBytes`, once. `required` is true while the
 * account is still below the reward and has not claimed it.
 *
 * The reward lasts while the star does. Removing it freezes the limit at the
 * traffic already spent and the status turns `revoked` (still `required`, no
 * longer `claimed`); starring again and checking restores it, usage kept.
 */
export interface GitHubStarStatus {
  githubUserId?: string;
  githubLogin?: string;
  required: boolean;
  claimed: boolean;
  /** The star was removed after the reward was claimed. */
  revoked: boolean;
  repoUrl: string;
  rewardBytes: number;
}

/** Asks the header to read the repository's star count again. */
export const GITHUB_STARS_REFRESH_EVENT = "nextbrowser:github-stars-refresh";

/** "1 GB", or a neutral fallback when the backend did not say. */
export function githubStarRewardLabel(status?: GitHubStarStatus | null): string {
  if (!status || status.rewardBytes <= 0 || status.rewardBytes === 1_000_000_000) return translate("1 GB");
  return humanBytes(status.rewardBytes);
}

/** The repository as "owner/name" for the link text. */
export function githubStarRepoName(status?: GitHubStarStatus | null): string {
  return (status?.repoUrl ?? "").replace(/^https:\/\/github\.com\//, "") || "nextbrowser-oss/nextbrowser-app";
}

/** A star prompt belongs on screen only while the reward is still to claim. */
export function shouldAskForGitHubStar(status?: GitHubStarStatus | null): boolean {
  return status?.required === true && !status.claimed;
}

const fallbackCheckError = "We couldn't check your star. Try again in a minute.";

/**
 * The backend's reason for a failed check, without the prefix Electron adds
 * to an error that crossed IPC ("Error invoking remote method ...: Error:").
 */
export function githubStarErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const message = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").trim();
  return message || fallbackCheckError;
}
