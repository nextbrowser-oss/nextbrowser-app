import { useState } from "react";
import { translate } from "../shared/lib/i18n";
import { GitHubConnectButton, GitHubUnlinkButton } from "./GitHubConnectButton";
import { Monitor, RefreshCw } from "lucide-react";
import { GithubMark } from "./CommunityControls";
import { invoke } from "../electronBridge";
import { GITHUB_STAR_OPENED, GITHUB_STAR_RETRY, type StarWatchState } from "../lib/githubStarWatcher";
import { useStore } from "../store";
import { Button, IconButton } from "../shared/ui";
import { AgentImport } from "./AgentImport";
import { PersonalProfiles } from "./PersonalProfiles";
import { MultiloginConnector } from "./MultiloginConnector";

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
  return <div className="account-network-section">
    <div className="account-network-row"><GithubMark size={16} /><div><strong>GitHub</strong>
      <small>{login ? (status?.githubLogin ? "@" + login : login) : translate("Not connected")}</small></div>
      <div className="github-account-actions">
        {!status?.claimed && !status?.revoked && <GitHubConnectButton owner={owner} login={login}
          onUnlink={status?.githubUserId ? () => setUnlinkId(status.githubUserId) : undefined} />}
        {status?.githubUserId && <GitHubUnlinkButton key={status.githubUserId} owner={owner}
          open={unlinkId === status.githubUserId} setOpen={open => setUnlinkId(open ? status.githubUserId : undefined)}
          id={status.githubUserId} name={status.githubLogin ? "@" + login : login} />}
      </div>
    </div>
    {login && state && <div className="github-watch-result">
      <span role="status">{starWatchLabel(state)}</span>
      {status?.required && state !== "checking" && state !== "claimed" && <Button onClick={() => {
        window.dispatchEvent(new CustomEvent(GITHUB_STAR_OPENED, { detail: status.githubUserId }));
        void invoke("open_external", { url: status.repoUrl });
      }}>{translate("Open GitHub")}</Button>}
      {state !== "checking" && state !== "claimed" &&
        <IconButton label={translate("Refresh")} appearance="plain" size="small"
          onClick={() => window.dispatchEvent(new Event(GITHUB_STAR_RETRY))}><RefreshCw size={14} /></IconButton>}
    </div>}
  </div>;
}

// Multilogin is the only integration: its status and dialog live right here.
function MultiloginAccountRow() {
  const workspace = useStore((state) => state.workspaces.find((item) => item.id === state.activeWorkspaceId));
  return <MultiloginConnector
    variant="row"
    workspace={workspace && { id: workspace.id, name: workspace.name }}
    onSelectAsAgentDefault={() => useStore.getState().selectProfile(undefined)}
  />;
}

export function AccountNetworkData({ owner, onDevices }: { owner: string; onDevices: () => void }) {
  return <section className="account-network-data claw-card" aria-label={translate("Control my network data")}>
    <h2>{translate("Control my network data")}</h2>
    <p className="account-network-note">{translate("Your imported browser profiles and agent data stay on this device. Nextbrowser does not store these imports on its servers.")}</p>
    <PersonalProfiles owner={owner} />
    <AgentImport owner={owner} />
    <RewardGitHub key={owner} owner={owner} />
    <MultiloginAccountRow />
    <div className="account-network-row"><Monitor size={16}/><strong>{translate("Signed-in devices")}</strong><Button onClick={onDevices}>{translate("View devices")}</Button></div>
  </section>;
}
