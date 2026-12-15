import { translate } from "../shared/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Plus, RefreshCw, Unlink } from "lucide-react";
import { GithubMark } from "./CommunityControls";
import { invoke } from "../electronBridge";
import { GITHUB_ACCOUNT_CHANGED, githubAccountKey } from "../lib/githubStarWatcher";
import { Button, IconButton, Popover } from "../shared/ui";

type Accounts = { status: "ready"; accounts: { login: string; available: boolean }[] }
  | { status: "loading" | "missing" | "unavailable" };

// GitHub CLI suggestions belong to this device. Hiding one must never
// sign out other apps or remove a server-side identity.
function hiddenAccounts(owner: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(githubAccountKey(owner) + ".hidden") || "[]");
    return Array.isArray(value) ? value.filter(v => typeof v === "string") : [];
  } catch { return []; }
}

function rememberHidden(owner: string, logins: string[]) {
  try {
    const key = githubAccountKey(owner) + ".hidden";
    if (logins.length) localStorage.setItem(key, JSON.stringify(logins));
    else localStorage.removeItem(key);
  } catch { /* Storage is optional. */ }
}

function GitHubPicker({ owner, login, select, onUnlink }: {
  owner: string; login: string; select: (login: string) => void; onUnlink?: () => void;
}) {
  const [hidden, setHidden] = useState(() => hiddenAccounts(owner));
  function hide(name: string) {
    const next = [...hidden, name.toLowerCase()];
    setHidden(next);
    rememberHidden(owner, next);
    setNotice("");
    try {
      const key = githubAccountKey(owner);
      if (localStorage.getItem(key)?.toLowerCase() === name.toLowerCase()) localStorage.removeItem(key);
    } catch { /* Storage is optional. */ }
  }
  const [list, setList] = useState<Accounts>({ status: "loading" });
  const [signingIn, setSigningIn] = useState(false);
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
    const unsubscribe = window.nextbrowser?.on("account-github-verified", value => {
      if (!pending.current) return;
      if (value && typeof value === "object" && "login" in value && typeof value.login === "string") {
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
    setVerifiedLogin("");
    if (result.status === "complete" && result.login) return select(result.login);
    setNotice(result.status === "mismatch" ? translate("Authorize the selected GitHub account and try again.")
      : result.status === "conflict" ? translate("This GitHub account or reward is already linked.")
      : result.status === "expired" ? translate("GitHub authorization expired or was declined. Try again.")
      : translate("GitHub linking is unavailable. Try again shortly."));
  }

  const accounts = list.status === "ready" ? list.accounts.filter(a =>
    a.login.toLowerCase() === login.toLowerCase() || !hidden.includes(a.login.toLowerCase())) : [];
  return <>
    <div className="github-picker-heading">
      <strong>{translate("Choose a GitHub account")}</strong>
      {!signingIn && <IconButton size="small" appearance="plain" label={translate("Refresh")}
        disabled={list.status === "loading"} onClick={() => void refresh()}><RefreshCw size={14} /></IconButton>}
    </div>
    {signingIn ? <>
      {verifiedLogin ? <>
        <p>{translate("GitHub verified. Confirm the username to finish linking.")}</p>
        <Button className="primary" onClick={() => void invoke("account_github_approve", { login: verifiedLogin })}>
          {translate("Connect")} @{verifiedLogin}
        </Button>
      </> : <>
        <p role="status">{translate("Choose your account on GitHub, then return here.")}</p>
      </>}
      <Button onClick={() => {
        ++attempt.current;
        pending.current = false;
        setSigningIn(false);
        setNotice("");
        void invoke("account_github_cancel").catch(() => {});
      }}>{translate("Cancel")}</Button>
    </> : <>
      {list.status === "loading" && <p role="status">{translate("Loading…")}</p>}
      {(list.status === "missing" || list.status === "unavailable") &&
        <p>{translate("No GitHub accounts on this device yet.")}</p>}
      {list.status === "ready" && <>
        {!list.accounts.length && <p>{translate("No GitHub accounts on this device yet.")}</p>}
        {accounts.map(account => {
          const selected = login.toLowerCase() === account.login.toLowerCase();
          return <div className="github-account-choice" key={account.login}>
            <Button className="github-account-option" aria-pressed={selected}
              disabled={!account.available} onClick={() => void signIn(account.login)}>
              <GithubMark size={16} /><span>@{account.login}</span>
              {!account.available ? <small>{translate("Reconnect")}</small> : selected && <Check size={15} />}
            </Button>
            {(!selected || onUnlink) && <IconButton size="small" appearance="plain"
              label={selected ? translate("Unlink account") : translate("Remove @%1 from this list", account.login)}
              onClick={selected ? onUnlink : () => hide(account.login)}><Unlink size={16} /></IconButton>}
          </div>;
        })}
      </>}
      <Button className="github-account-option" onClick={() => void signIn()}>
        <Plus size={16} />{translate("Sign in with another account")}
      </Button>
      <p className="github-account-note">{translate("Confirm the account on GitHub to link it to this reward.")}</p>
    </>}
    {notice && <p role="alert">{notice}</p>}
  </>;
}

export function GitHubUnlinkButton({ owner, id, name, open, setOpen }: {
  owner: string; id: string; name: string; open: boolean; setOpen: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = translate("Unlink account");
  async function unlink() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const done = await invoke<boolean>("account_github_unlink", { githubUserId: id }).catch(() => false);
    setBusy(false);
    if (!done) {
      setFailed(true);
      return;
    }
    try { localStorage.removeItem(githubAccountKey(owner)); } catch { /* Storage is optional. */ }
    setOpen(false);
    window.dispatchEvent(new Event(GITHUB_ACCOUNT_CHANGED));
  }

  return <Popover label={label} open={open} onOpenChange={next => {
    if (!busy) { setFailed(false); setOpen(next); }
  }} align="end" className="github-account-picker"
    trigger={props => <IconButton {...props} label={label} size="small" appearance="plain" disabled={busy}>
      <Unlink size={16} />
    </IconButton>}>
    <strong>{translate("Unlink %1 from Nextbrowser?", name)}</strong>
    {failed && <p role="alert">{translate("Could not unlink GitHub. Refresh and try again.")}</p>}
    <div className="github-account-actions">
      <Button disabled={busy} onClick={() => setOpen(false)}>{translate("Cancel")}</Button>
      <Button disabled={busy} onClick={() => void unlink()}>{translate("Unlink")}</Button>
    </div>
  </Popover>;
}

export function GitHubConnectButton({ owner, login = "", primary = false, onUnlink }: {
  owner: string; login?: string; primary?: boolean; onUnlink?: () => void;
}) {
  const [open, setOpen] = useState(false);
  function select(next: string) {
    rememberHidden(owner, hiddenAccounts(owner).filter(name => name !== next.toLowerCase()));
    // Remove obsolete device-only choices. Only the server can confirm a link.
    try { localStorage.removeItem(githubAccountKey(owner)); } catch { /* storage is optional */ }
    setOpen(false);
    window.dispatchEvent(new Event(GITHUB_ACCOUNT_CHANGED));
  }
  return <Popover label={translate("Choose a GitHub account")} open={open} onOpenChange={setOpen} align={primary ? "start" : "end"}
        className="github-account-picker" trigger={props => <Button {...props} className={primary ? "primary" : undefined}>
          {login ? translate("Change") : translate("Connect")}{primary && " GitHub"}<ChevronDown size={13} />
        </Button>}>
        <GitHubPicker key={owner} owner={owner} login={login} select={select}
          onUnlink={onUnlink && (() => { setOpen(false); onUnlink(); })} />
      </Popover>;
}
