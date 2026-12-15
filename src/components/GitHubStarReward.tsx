import { translate } from "../shared/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../electronBridge";
import { trackEvent } from "../lib/analytics";
import {
  githubStarErrorMessage,
  githubStarRepoName,
  githubStarRewardLabel,
  shouldAskForGitHubStar,
  type GitHubStarStatus,
} from "../lib/githubStarReward";
import { shouldDismissModalWithEscape } from "../lib/modalKeyboard";
import { useStore } from "../store";
import { Icon } from "./Icon";

function useGitHubStarCheck(surface: "launch_modal" | "usage_card" | "header") {
  const verify = useStore((s) => s.verifyGitHubStar);
  const current = useStore((s) => s.githubStar);
  const pendingReturn = useRef<GitHubStarStatus>();
  const busy = useRef(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();

  const openRepo = (status: GitHubStarStatus) => {
    pendingReturn.current = status;
    trackEvent("github_star_repo_opened", { surface });
    void invoke("open_external", { url: status.repoUrl }).catch(() =>
      window.open(status.repoUrl, "_blank", "noopener,noreferrer"),
    );
  };

  const check = useCallback(async () => {
    pendingReturn.current = undefined;
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    setError(undefined);
    trackEvent("github_star_check_started", { surface });
    try {
      await verify();
    } catch (cause) {
      setError(githubStarErrorMessage(cause));
      trackEvent("github_star_check_failed", { surface });
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }, [surface, verify]);

  // One check per trip to GitHub, only for the account that opened the link.
  useEffect(() => {
    if (pendingReturn.current !== current) pendingReturn.current = undefined;
    const onFocus = () => {
      if (pendingReturn.current === current && shouldAskForGitHubStar(current)) void check();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [check, current]);

  return { checking, error, openRepo, check };
}

/** A removed star gets its own words: that account already had the reward. */
function githubStarTitle(status: GitHubStarStatus): string {
  return status.revoked
    ? translate("You removed your GitHub star")
    : translate("Star Nextbrowser on GitHub to get %1 free", githubStarRewardLabel(status));
}

function checkLabel(status: GitHubStarStatus, checking: boolean) {
  if (checking) return translate("Checking...");
  return status.revoked ? translate("I starred it, check") : translate("Check and get %1", githubStarRewardLabel(status));
}

function GitHubStarCopy({ status }: { status: GitHubStarStatus }) {
  const reward = githubStarRewardLabel(status);
  if (status.revoked) {
    return (
      <p className="github-star-copy">{translate("Your proxy traffic is paused at what you've already used. Star")}{" "}
        <strong>{githubStarRepoName(status)}</strong> {translate("again and check it here to get the rest of your")} {reward} {translate("back.")}</p>
    );
  }
  return (
    <p className="github-star-copy">{translate("Accounts that sign in with GitHub start with 1 MB of proxy traffic. Star")}{" "}
      <strong>{githubStarRepoName(status)}</strong> {translate("on GitHub, check it here, and your limit goes up to")} {reward} {translate("of free proxy traffic.")}</p>
  );
}

/**
 * Asked once per launch, after sign-in and setup, while a GitHub sign-up has
 * not claimed its star reward, or has lost it by removing the star. It can be
 * closed: the same ask stays next to the proxy traffic on the Usage page.
 */
export function GitHubStarModal({ suppressed = false }: { suppressed?: boolean }) {
  const status = useStore((s) => s.githubStar);
  const open = useStore((s) => s.githubStarPromptOpen);
  const setOpen = useStore((s) => s.setGitHubStarPromptOpen);
  const { checking, error, openRepo, check } = useGitHubStarCheck("launch_modal");
  // Another blocking dialog (the agent connection gate) goes first; the ask
  // stays pending and shows once that one is closed.
  const visible = open && !suppressed && shouldAskForGitHubStar(status);

  useEffect(() => {
    if (!visible) return;
    const dismiss = (event: KeyboardEvent) => {
      if (!shouldDismissModalWithEscape(event)) return;
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [visible, setOpen]);

  if (!visible || !status) return null;

  return (
    <div className="modal-overlay github-star-overlay">
      <section
        aria-labelledby="github-star-title"
        aria-modal="true"
        className="modal-card github-star-modal"
        role="dialog"
      >
        <div className="modal-title-row">
          <Icon name="star.fill" size={18} />
          <div>
            <strong id="github-star-title">{githubStarTitle(status)}</strong>
          </div>
        </div>
        <GitHubStarCopy status={status} />
        {error && (
          <div className="github-star-error" role="alert">
            <Icon name="exclamationmark.triangle.fill" size={14} />
            <span>{error}</span>
          </div>
        )}
        <div className="modal-actions">
          <button className="btn-bordered" type="button" onClick={() => setOpen(false)} disabled={checking}>{translate("Later")}</button>
          <button className="btn-bordered" type="button" onClick={() => openRepo(status)}>
            <Icon name="star" size={13} />{translate("Open GitHub")}</button>
          <button className="primary" type="button" autoFocus onClick={() => void check()} disabled={checking}>
            {checkLabel(status, checking)}
          </button>
        </div>
      </section>
    </div>
  );
}

/** The same ask next to the proxy traffic, for whoever closed the prompt. */
export function GitHubStarCard({ surface = "usage_card" }: { surface?: "usage_card" | "header" }) {
  const status = useStore((s) => s.githubStar);
  const { checking, error, openRepo, check } = useGitHubStarCheck(surface);
  if (!shouldAskForGitHubStar(status) || !status) return null;

  return (
    <div className="github-star-card" role="status">
      <div className="github-star-card-heading">
        <Icon name="star.fill" size={16} />
        <strong>{githubStarTitle(status)}</strong>
      </div>
      {surface === "header" && <div className="github-star-connected">{translate("GitHub connected")}</div>}
      <GitHubStarCopy status={status} />
      {error && (
        <div className="github-star-error" role="alert">
          <Icon name="exclamationmark.triangle.fill" size={14} />
          <span>{error}</span>
        </div>
      )}
      <div className="github-star-card-actions">
        <button className="btn-bordered" type="button" onClick={() => openRepo(status)}>
          <Icon name="star" size={13} />{translate("Open GitHub")}</button>
        <button className="btn-bordered-prominent" type="button" onClick={() => void check()} disabled={checking}>
          {checkLabel(status, checking)}
        </button>
      </div>
    </div>
  );
}
