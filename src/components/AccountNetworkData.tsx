import { useState } from "react";
import { translate } from "../shared/lib/i18n";
import { GitHubConnectButton, GitHubUnlinkButton } from "./GitHubConnectButton";
import { ExternalLink, Monitor, Network, RefreshCw } from "lucide-react";
import { GithubMark } from "./CommunityControls";
import { invoke } from "../electronBridge";
import { GITHUB_STAR_OPENED, GITHUB_STAR_RETRY, type StarWatchState } from "../lib/githubStarWatcher";
import { useStore } from "../store";
import { Button, IconButton } from "../shared/ui";
import { AgentImport } from "./AgentImport";
import { PersonalProfiles } from "./PersonalProfiles";

function starWatchLabel(state: StarWatchState) {
  switch (state) {
    case "checking": return translate("Checking...");
    case "revoked": return translate("You removed your GitHub star");
    case "missing": return translate("No star found for this account yet.");
    case "unconfirmed": return translate("Confirm the account on GitHub to link it to this reward.");
    case "pending": return translate("Waiting for the star check. This can take up to 10 minutes.");
    case "claimed": return translate("Star reward confirmed.");
    case "unavailable": return translate("We couldn't check your star. Try again in a minute.");
  }
}

function RewardGitHub({ owner }: { owner: string }) {
  const [unlinkId, setUnlinkId] = useState<string>();
  const status = useStore(s => s.githubStar);
  const result = useStore(s => s.githubStarWatch);
  const login = status?.githubLogin || (status?.githubUserId ? "#" + status.githubUserId : "");
  const state = result?.owner === owner && result.login === login ? result.state : undefined;
  const shown = status?.githubLogin ? "@" + login : login ? translate("GitHub account") : translate("Not connected");
  const pending = !!login && !!state && state !== "checking" && state !== "claimed";
  const watch = login && state ? starWatchLabel(state) : "";
  // The star check stays in the GitHub row: its state is the hint of the icon actions
  // (and announced to screen readers), the account menu comes last.
  return <div className="account-network-section">
    <div className="account-network-row"><GithubMark size={16} /><div><strong>GitHub</strong>
      <small>{shown}</small>{watch && <span className="github-watch-status" role="status">{watch}</span>}</div>
      <div className="github-account-actions">
        {pending && status?.required && <IconButton label={translate("Open GitHub")} hint={watch} appearance="plain" size="small" onClick={() => {
          window.dispatchEvent(new CustomEvent(GITHUB_STAR_OPENED, { detail: status.githubUserId }));
          void invoke("open_external", { url: status.repoUrl });
        }}><ExternalLink size={14} /></IconButton>}
        {pending && <IconButton label={translate("Refresh")} hint={watch} appearance="plain" size="small"
          onClick={() => window.dispatchEvent(new Event(GITHUB_STAR_RETRY))}><RefreshCw size={14} /></IconButton>}
        {status?.githubUserId && <GitHubUnlinkButton key={status.githubUserId} owner={owner}
          open={unlinkId === status.githubUserId} setOpen={open => setUnlinkId(open ? status.githubUserId : undefined)}
          id={status.githubUserId} name={shown} />}
        {!status?.claimed && !status?.revoked && <GitHubConnectButton owner={owner} login={login}
          onUnlink={status?.githubUserId ? () => setUnlinkId(status.githubUserId) : undefined} />}
      </div>
    </div>
  </div>;
}

export function AccountNetworkData({ owner, onDevices }: { owner: string; onDevices: () => void }) {
  return <section className="account-network-data claw-card" aria-label={translate("Control my network data")}>
    <h2>{translate("Control my network data")}</h2>
    <p className="account-network-note">{translate("Your imported browser profiles and agent data stay on this device. Nextbrowser does not store these imports on its servers.")}</p>
    <PersonalProfiles owner={owner} />
    <AgentImport owner={owner} />
    <RewardGitHub key={owner} owner={owner} />
    <div className="account-network-row"><Network size={16} /><strong>Multilogin</strong>
      <Button onClick={() => useStore.getState().openConnectorPrompt("multilogin")}>{translate("Manage connection")}</Button></div>
    <div className="account-network-row"><Monitor size={16}/><strong>{translate("Signed-in devices")}</strong><Button onClick={onDevices}>{translate("View devices")}</Button></div>
  </section>;
}
