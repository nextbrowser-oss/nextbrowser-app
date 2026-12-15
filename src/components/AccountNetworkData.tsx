import { translate } from "../shared/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, Monitor, Network, Plus, RefreshCw } from "lucide-react";
import { GithubMark } from "./CommunityControls";
import { invoke } from "../electronBridge";
import { GITHUB_ACCOUNT_CHANGED, GITHUB_STAR_OPENED, GITHUB_STAR_RETRY, githubAccountKey, type StarWatchState } from "../lib/githubStarWatcher";
import { useStore } from "../store";
import { Button, IconButton, Popover } from "../shared/ui";
import { AgentImport } from "./AgentImport";
import { PersonalProfiles } from "./PersonalProfiles";

type Accounts = { status: "ready"; accounts: { login: string; available: boolean }[] }
  | { status: "loading" | "missing" | "unavailable" };

function GitHubDeviceCode({ code }: { code: string }) {
  const [feedback, setFeedback] = useState<"copied" | "error">();
  const copied = feedback === "copied";
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback("copied");
    } catch { setFeedback("error"); }
  }

  return <>
    <div className="github-device-code">
      <span role="status">{code || translate("Connecting…")}</span>
      {code && <IconButton size="small" appearance="plain" onClick={() => void copy()}
        label={copied ? translate("Copied") : translate("Copy code")}
        text={copied ? translate("Copied") : translate("Copy")}>
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </IconButton>}
    </div>
    {feedback === "error" && <p role="alert">{translate("Could not copy the code. Select it and copy it manually.")}</p>}
  </>;
}

function GitHubPicker({ login, select }: { login: string; select: (login: string) => void }) {
  const [list, setList] = useState<Accounts>({ status: "loading" });
  const [signingIn, setSigningIn] = useState(false);
  const [code, setCode] = useState("");
  const [verifiedLogin, setVerifiedLogin] = useState("");
  const [notice, setNotice] = useState("");
  const attempt = useRef(0);
  const pending = useRef(false);
  async function refresh(message = "") {
    const ticket = ++attempt.current;
    setNotice(message);
    setList({ status: "loading" });
    const result = await invoke<Accounts>("account_github_accounts").catch(() => ({ status: "unavailable" } as const));
    if (attempt.current === ticket) setList(result);
  }
  useEffect(() => {
    void refresh();
    const unsubscribe = window.nextbrowser?.on("account-github-code", value => {
      if (!pending.current) return;
      if (typeof value === "string") setCode(value);
      else if (value && typeof value === "object" && "login" in value && typeof value.login === "string") {
        setVerifiedLogin(value.login);
      }
    });
    return () => {
      ++attempt.current;
      unsubscribe?.();
      if (pending.current) void invoke("account_github_cancel").catch(() => {});
    };
  }, []);

  async function signIn(expectedLogin = "") {
    if (pending.current) return;
    const ticket = ++attempt.current;
    pending.current = true;
    setSigningIn(true);
    setVerifiedLogin("");
    setNotice("");
    const result = await invoke<{ status: string; login?: string }>("account_github_login", { login: expectedLogin }).catch(() => ({ status: "unavailable", login: undefined }));
    if (ticket !== attempt.current) return;
    pending.current = false;
    setSigningIn(false);
    setCode("");
    if (result.status === "complete" && result.login) return select(result.login);
    setNotice(result.status === "mismatch" ? translate("Authorize the selected GitHub account and try again.")
      : result.status === "conflict" ? translate("This GitHub account or reward is already linked.")
      : result.status === "expired" ? translate("The code expired or was declined. Try again.")
      : translate("GitHub linking is unavailable. Try again shortly."));
  }

  async function openGitHub() {
    try {
      await navigator.clipboard.writeText(code);
      await invoke("open_external", { url: "https://app.nextbrowser.com/github-star" });
      setNotice("");
    } catch { setNotice(translate("Enter the code at app.nextbrowser.com/github-star.")); }
  }

  return <>
    <div className="github-picker-heading">
      <strong>{translate("Choose a GitHub account")}</strong>
      {!signingIn && <IconButton size="small" appearance="plain" label={translate("Refresh")}
        disabled={list.status === "loading"} onClick={() => void refresh()}><RefreshCw size={14} /></IconButton>}
    </div>
    {signingIn ? <>
      {verifiedLogin ? <>
        <p>{translate("Confirm the account on GitHub to link it to this reward.")}</p>
        <Button className="primary" onClick={() => void invoke("account_github_approve", { login: verifiedLogin })}>
          {translate("Connect")} @{verifiedLogin}
        </Button>
      </> : <>
      <p>{translate("Switch to the right account on GitHub before entering the code.")}</p>
      <GitHubDeviceCode key={code} code={code} />
      <Button className="primary" disabled={!code} onClick={() => void openGitHub()}>{translate("Copy code and continue")}</Button>
      </>}
      <Button onClick={() => {
        ++attempt.current;
        pending.current = false;
        setSigningIn(false);
        setCode("");
        setNotice("");
        void invoke("account_github_cancel").catch(() => {});
      }}>{translate("Cancel")}</Button>
    </> : <>
      {list.status === "loading" && <p role="status">{translate("Loading…")}</p>}
      {(list.status === "missing" || list.status === "unavailable") &&
        <p>{translate("No GitHub accounts on this device yet.")}</p>}
      {list.status === "ready" && <>
        {!list.accounts.length && <p>{translate("No GitHub accounts on this device yet.")}</p>}
        {list.accounts.map(account => <Button className="github-account-option" key={account.login}
          aria-pressed={login === account.login} disabled={!account.available} onClick={() => void signIn(account.login)}>
          <GithubMark size={16} /><span>@{account.login}</span>
          {!account.available ? <small>{translate("Reconnect")}</small> : login === account.login && <Check size={15} />}
        </Button>)}
      </>}
      <Button className="github-account-option" onClick={() => void signIn()}>
        <Plus size={16} />{translate("Sign in with another account")}
      </Button>
      <p className="github-account-note">{translate("Confirm the account on GitHub to link it to this reward.")}</p>
    </>}
    {notice && <p role="alert">{notice}</p>}
  </>;
}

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
  const status = useStore(s => s.githubStar);
  const result = useStore(s => s.githubStarWatch);
  const login = status?.githubLogin || (status?.githubUserId ? "#" + status.githubUserId : "");
  const state = result?.owner === owner && result.login === login ? result.state : undefined;
  const [open, setOpen] = useState(false);
  function select(_next: string) {
    // Remove obsolete device-only choices. Only the server can confirm a link.
    try { localStorage.removeItem(githubAccountKey(owner)); } catch { /* storage is optional */ }
    setOpen(false);
    window.dispatchEvent(new Event(GITHUB_ACCOUNT_CHANGED));
  }
  return <div className="account-network-section">
    <div className="account-network-row"><GithubMark size={16} /><div><strong>GitHub</strong>
      <small>{login ? (status?.githubLogin ? "@" + login : login) : translate("Not connected")}</small></div>
      {!status?.claimed && !status?.revoked && <Popover label={translate("Choose a GitHub account")} open={open} onOpenChange={setOpen} align="end"
        className="github-account-picker" trigger={props => <Button {...props}>
          {login ? translate("Change") : translate("Connect")}<ChevronDown size={13} />
        </Button>}>
        <GitHubPicker login={login} select={select} />
      </Popover>}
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
