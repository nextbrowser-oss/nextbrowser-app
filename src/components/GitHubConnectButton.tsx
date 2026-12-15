import { translate } from "../shared/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, Plus, RefreshCw } from "lucide-react";
import { GithubMark } from "./CommunityControls";
import { invoke } from "../electronBridge";
import { GITHUB_ACCOUNT_CHANGED, githubAccountKey } from "../lib/githubStarWatcher";
import { Button, IconButton, Popover } from "../shared/ui";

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
    setVerifiedLogin("");
    if (result.status === "complete" && result.login) return select(result.login);
    setNotice(result.status === "mismatch" ? translate("Authorize the selected GitHub account and try again.")
      : result.status === "conflict" ? translate("This GitHub account or reward is already linked.")
      : result.status === "expired" ? translate("The code expired or was declined. Try again.")
      : translate("GitHub linking is unavailable. Try again shortly."));
  }

  async function openGitHub() {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      setNotice(translate("Could not copy the code. Select it and copy it manually."));
    }
    try {
      await invoke("open_external", { url: "https://admin.nextbrowser.com/github-star" });
    } catch { setNotice(translate("Enter the code at admin.nextbrowser.com/github-star.")); }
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

export function GitHubConnectButton({ owner, login = "", primary = false }: { owner: string; login?: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  function select(_next: string) {
    // Remove obsolete device-only choices. Only the server can confirm a link.
    try { localStorage.removeItem(githubAccountKey(owner)); } catch { /* storage is optional */ }
    setOpen(false);
    window.dispatchEvent(new Event(GITHUB_ACCOUNT_CHANGED));
  }
  return <Popover label={translate("Choose a GitHub account")} open={open} onOpenChange={setOpen} align={primary ? "start" : "end"}
        className="github-account-picker" trigger={props => <Button {...props} className={primary ? "primary" : undefined}>
          {login ? translate("Change") : translate("Connect")}{primary && " GitHub"}<ChevronDown size={13} />
        </Button>}>
        <GitHubPicker login={login} select={select} />
      </Popover>;
}
