import { translate } from "../shared/lib/i18n";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "../electronBridge";
import {
  clearAllMultiloginSelections,
  clearMultiloginSelection,
  multiloginSelectionForWorkspace,
  setMultiloginSelection,
  type MultiloginProfileKind,
  type MultiloginProfileSelection,
} from "../lib/multiloginSelection";
import {
  multiloginProfileSelected,
  multiloginAccountLabel,
  multiloginWorkspaceLabel,
  previewMultiloginConnectionStatus,
  type MultiloginConnectionStatus,
  type MultiloginFolder,
  type MultiloginProfileSummary,
} from "../lib/multiloginProfiles";
import { MULTILOGIN_DOWNLOAD_URL, multiloginConnectLabel, openMultiloginApp } from "../lib/multiloginApp";
import { MULTILOGIN_TOKEN_EXPIRED, userFacingMultiloginError } from "../lib/userFacingMultiloginError";
import { getPreviewMode } from "../preview";
import { Button } from "../shared/ui";
import { Icon, Spinner } from "./Icon";

const MULTILOGIN_URL = "https://app.multilogin.com";
const MULTILOGIN_TOKEN_GUIDE_URL = "https://multilogin.com/help/retrieving-the-token";

export type { MultiloginConnectionStatus, MultiloginProfileSummary } from "../lib/multiloginProfiles";

interface MultiloginConnectorViewProps {
  status: MultiloginConnectionStatus | null;
  checking: boolean;
  busy: boolean;
  dialogOpen: boolean;
  bearerToken: string;
  error?: string;
  confirmDisconnect: boolean;
  reconnecting: boolean;
  folders: MultiloginFolder[];
  foldersLoading: boolean;
  profileKind: MultiloginProfileKind;
  onSignIn: (email: string, password: string) => void;
  onDownload: () => void;
  selection?: MultiloginProfileSelection;
  workspaceName?: string;
  onOpen: () => void;
  onClose: () => void;
  onBearerTokenChange: (value: string) => void;
  onConnect: (event: FormEvent) => void;
  onDisconnectRequest: () => void;
  onDisconnectCancel: () => void;
  onDisconnect: () => void;
  onReconnect: () => void;
  onReconnectCancel: () => void;
  onSelectFolder: (kind: MultiloginProfileKind, folderId: string) => void;
  onOpenMultilogin: () => void;
  onOpenMultiloginApp: () => void;
  onOpenGuide: () => void;
  onProfileKindChange: (kind: MultiloginProfileKind) => void;
  onSelectProfile: (kind: MultiloginProfileKind, profile: MultiloginProfileSummary) => void;
  onClearSelection: () => void;
  onRetryStatus?: () => void;
  loginWindowOpen?: boolean;
  onOpenLogin?: () => void;
  /** The detected-account sync stage shown in place of the connect button while it runs. */
  syncStage?: "attempt" | "token" | "done";
  /** "row": a one-line status and button (the account page) instead of the card. */
  variant?: "card" | "row";
}

function syncStageLabel(stage: "attempt" | "token" | "done"): string {
  return stage === "attempt"
    ? translate("Sync attempt in progress")
    : stage === "token"
      ? translate("Token received, awaiting verification...")
      : translate("Sync completed successfully");
}

function connectionLabel(status: MultiloginConnectionStatus | null, checking: boolean): string {
  if (checking) return "Checking";
  if (status?.connected && status.valid) return "Connected";
  if (status?.connected) return "Reconnect";
  return "Not connected";
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function MultiloginConnectorView({
  status,
  checking,
  busy,
  dialogOpen,
  bearerToken,
  error,
  confirmDisconnect,
  reconnecting,
  folders,
  foldersLoading,
  profileKind,
  onSignIn,
  onDownload,
  selection,
  workspaceName,
  onOpen,
  onClose,
  onBearerTokenChange,
  onConnect,
  onDisconnectRequest,
  onDisconnectCancel,
  onDisconnect,
  onReconnect,
  onReconnectCancel,
  onSelectFolder,
  onOpenMultilogin,
  onOpenMultiloginApp,
  onOpenGuide,
  onProfileKindChange,
  onSelectProfile,
  onClearSelection,
  onRetryStatus,
  loginWindowOpen,
  onOpenLogin,
  syncStage,
  variant = "card",
}: MultiloginConnectorViewProps) {
  const workspaceLabel = multiloginWorkspaceLabel(status?.account);
  const kindFolders = folders.filter((folder) => folder.kind === profileKind);
  const connected = Boolean(status?.connected && status.valid);
  const needsReconnect = Boolean(status?.connected && !status.valid);
  // Email and password, or the other methods: one at a time.
  const [otherMethods, setOtherMethods] = useState(Boolean(loginWindowOpen));
  useEffect(() => {
    if (!dialogOpen) setOtherMethods(false);
  }, [dialogOpen]);
  useEffect(() => {
    if (!dialogOpen) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || busy) return;
      event.preventDefault(); event.stopPropagation(); onClose();
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [dialogOpen, busy, onClose]);

  // A refused token reads as "expired, reconnect" next to the Reconnect button rather than as nbc's wording.
  const visibleError = error || (status?.error ? userFacingMultiloginError(status.error) : undefined);
  const statusLabel = connectionLabel(status, checking);
  const browserProfiles = status?.browserProfiles ?? [];
  const cloudPhones = status?.cloudPhones ?? [];
  const activeProfiles = profileKind === "browser" ? browserProfiles : cloudPhones;
  const rawProfilesError = profileKind === "browser" ? status?.browserProfilesError : status?.cloudPhonesError;
  const activeProfilesError = rawProfilesError ? userFacingMultiloginError(rawProfilesError, profileKind) : undefined;

  return (
    <>
      {variant === "row" && (
        <div className="account-network-row multilogin-account-row">
          <img className="multilogin-account-row-icon" src="./multilogin-icon.svg" alt="" />
          <span className="multilogin-account-row-copy">
            <strong>Multilogin</strong>
            <small className={`connector-status${connected ? " is-connected" : needsReconnect || visibleError ? " is-warning" : ""}`}>
              {checking ? <Spinner size={10} /> : <span className="connector-status-dot" />}
              {translate(statusLabel)}
              {connected && status?.account && <span className="multilogin-account-row-account"> · {multiloginAccountLabel(status.account)}</span>}
            </small>
            {status && !status.secureStorageAvailable && <small className="error">{translate("Unlock your system credential store, then reopen Nextbrowser.")}</small>}
          </span>
          {syncStage ? (
            <span className="multilogin-sync-stage muted small">{translate(syncStageLabel(syncStage))}</span>
          ) : (
            <Button className={connected ? undefined : "primary"} disabled={checking || busy || (!status?.secureStorageAvailable && !visibleError)} onClick={onOpen}>
              {connected ? translate("Manage") : needsReconnect ? translate("Reconnect") : multiloginConnectLabel(status)}
            </Button>
          )}
        </div>
      )}
      {variant === "card" && <div className="connector-card">
        <span className="connector-logo">
          <img src="./multilogin-icon.svg" alt="" />
        </span>
        <span className="connector-copy">
          <strong>Multilogin</strong>
          <span>{translate("Mimic browser profiles and Android cloud phones")}</span>
          <button type="button" className="connector-text-link connector-download" onClick={onDownload}>{translate("Download Multilogin")}</button>
        </span>
        <span className={`connector-status${connected ? " is-connected" : needsReconnect ? " is-warning" : ""}`}>
          {checking && <Spinner size={11} />}
          {!checking && <span className="connector-status-dot" />}
          {statusLabel}
        </span>
        {syncStage ? (
          <span className="multilogin-sync-stage muted small">{translate(syncStageLabel(syncStage))}</span>
        ) : (
          <button
            type="button"
            className={connected ? "secondary connector-action" : "primary connector-action"}
            disabled={checking || busy || (!status?.secureStorageAvailable && !visibleError)}
            onClick={onOpen}
          >
            {connected ? translate("Manage") : needsReconnect ? translate("Reconnect") : translate("Connect")}
          </button>
        )}
        {status && !status.secureStorageAvailable && (
          <span className="error small connector-card-error">{translate("Unlock your system credential store, then reopen Nextbrowser.")}</span>
        )}
        {!checking && visibleError && (
          <span className="error small connector-card-error" role="alert">
            {visibleError}
            {onRetryStatus && visibleError !== MULTILOGIN_TOKEN_EXPIRED && (
              <>
                {" "}
                <button type="button" className="connector-text-link" onClick={onRetryStatus}>{translate("Retry")}</button>
              </>
            )}
          </span>
        )}
      </div>}

      {dialogOpen && (
        <div className="modal-overlay connector-modal-overlay" onMouseDown={() => !busy && onClose()}>
          <div
            className={`modal-card connector-modal${connected ? " connector-modal-connected" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="multilogin-connector-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="connector-modal-head">
              <span className="connector-logo connector-logo-small"><img src="./multilogin-icon.svg" alt="" /></span>
              <span>
                <strong id="multilogin-connector-title">
                  {reconnecting ? translate("Connect another workspace") : connected ? translate("Multilogin connected") : translate("Connect Multilogin")}
                </strong>
                <small>
                  {reconnecting
                    ? translate("Replaces the saved token")
                    : connected ? translate("Available to nbc and your agents") : translate("One-time setup")}
                </small>
              </span>
              <span className="spacer" />
              <button type="button" className="plain-icon-btn" onClick={onClose} disabled={busy} aria-label={translate("Close Multilogin connector")}>
                <Icon name="xmark" size={17} />
              </button>
            </div>

            {connected && !reconnecting ? (
              <div className="connector-connected-view">
                <div className="connector-connected-summary">
                  <span className="connector-status is-connected"><span className="connector-status-dot" />{translate("Connected")}</span>
                  <span className="muted small">{translate("No-expiration token · encrypted on this device")}</span>
                </div>

                {/* A token opens exactly one workspace, so name it: shared workspaces look like your own otherwise. */}
                <div className="connector-account-row">
                  <span>
                    <small>{workspaceLabel || translate("Multilogin account")}</small>
                    <strong>{status?.account?.email || translate("Unknown account")}</strong>
                  </span>
                  <button type="button" className="connector-text-link" disabled={busy} onClick={onReconnect}>{translate("Connect another workspace")}</button>
                </div>

                <div className="connector-profile-tabs" role="tablist" aria-label={translate("Multilogin profile types")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={profileKind === "browser"}
                    className={profileKind === "browser" ? "active" : ""}
                    onClick={() => onProfileKindChange("browser")}
                  >
                    <span>{translate("Browser profiles")}</span>
                    <strong>{browserProfiles.length}</strong>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={profileKind === "mobile"}
                    className={profileKind === "mobile" ? "active" : ""}
                    onClick={() => onProfileKindChange("mobile")}
                  >
                    <span>{translate("Cloud phones")}</span>
                    <strong>{cloudPhones.length}</strong>
                  </button>
                </div>

                {/* Without a choice the CLI picks the workspace's only folder, or asks for one when several exist. */}
                <label className="modal-field connector-folder-field">
                  <span>{translate("Folder")}</span>
                  <select
                    value={status?.folders?.[profileKind] ?? ""}
                    disabled={busy || foldersLoading}
                    aria-label={profileKind === "browser" ? translate("Browser profile folder") : translate("Cloud phone folder")}
                    onChange={(event) => onSelectFolder(profileKind, event.target.value)}
                  >
                    <option value="">{foldersLoading ? translate("Loading folders…") : translate("All folders")}</option>
                    {kindFolders.map((folder) => (
                      <option key={folder.id} value={folder.id}>
                        {folder.name}{folder.profilesCount ? ` (${folder.profilesCount})` : ""}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="connector-profile-picker" role="tabpanel">
                  <div className="connector-profile-picker-head">
                    <span>
                      <strong>{profileKind === "browser" ? translate("Mimic browser profiles") : translate("Android cloud phones")}</strong>
                      <small>{workspaceName ? translate("Choose the default for %1", workspaceName) : translate("Select a workspace to choose a default")}</small>
                    </span>
                    <span className="muted small">
                      {profileKind === "browser"
                        ? countLabel(browserProfiles.length, "profile", "profiles")
                        : countLabel(cloudPhones.length, "phone", "phones")}
                    </span>
                  </div>
                  <div className="connector-profile-list">
                    {activeProfiles.map((profile) => {
                      const selected = multiloginProfileSelected(selection, profileKind, profile);
                      return (
                        <button
                          type="button"
                          key={`${profile.folderId || ""}:${profile.id}`}
                          className={`connector-profile-row${selected ? " selected" : ""}`}
                          aria-pressed={selected}
                          disabled={!workspaceName}
                          onClick={() => onSelectProfile(profileKind, profile)}
                        >
                          <span className="connector-profile-radio">{selected && <Icon name="checkmark" size={11} />}</span>
                          <span>
                            <strong>{profile.name}</strong>
                            <small>{profile.status || (profileKind === "browser" ? translate("Mimic browser") : translate("Cloud phone"))}</small>
                          </span>
                          {selected && <span className="connector-profile-default">{translate("Default")}</span>}
                        </button>
                      );
                    })}
                    {!activeProfiles.length && !activeProfilesError && (
                      <div className="connector-profile-empty">{translate(profileKind === "browser" ? "No browser profiles found." : "No cloud phones found.")}</div>
                    )}
                    {activeProfilesError && <div className="error small connector-profile-error">{translate(activeProfilesError)}</div>}
                  </div>
                </div>

                {selection && (
                  <div className="connector-selection-summary">
                    <span>
                      <small>{translate("Agent default")}{workspaceName ? ` · ${workspaceName}` : ""}</small>
                      <strong>{selection.name}</strong>
                    </span>
                    <button type="button" className="connector-text-link" onClick={onClearSelection}>{translate("Clear")}</button>
                  </div>
                )}

                <div className="connector-connected-actions">
                  <button type="button" className="connector-text-link" onClick={onOpenMultilogin}>{translate("Open Multilogin")} <Icon name="arrow.up.forward.app" size={12} />
                  </button>
                  <span className="spacer" />
                  {confirmDisconnect ? (
                    <div className="connector-disconnect-confirm">
                      <span className="small">{translate("Remove the saved token?")}</span>
                      <button type="button" className="secondary" disabled={busy} onClick={onDisconnectCancel}>{translate("Cancel")}</button>
                      <button type="button" className="secondary danger-text" disabled={busy} onClick={onDisconnect}>
                        {busy ? translate("Removing…") : translate("Disconnect")}
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="connector-disconnect" disabled={busy} onClick={onDisconnectRequest}>{translate("Disconnect")}</button>
                  )}
                </div>
              </div>
            ) : (
              <>
                {!otherMethods && <form className="multilogin-password-form multilogin-method-panel multilogin-method-panel--back" onSubmit={event => {
                  event.preventDefault();
                  const email = event.currentTarget.elements.namedItem("email") as HTMLInputElement;
                  const password = event.currentTarget.elements.namedItem("password") as HTMLInputElement;
                  const value = password.value;
                  password.value = "";
                  onSignIn(email.value, value);
                }}>
                  <label className="modal-field"><span>{translate("Email address")}</span>
                    <input name="email" type="email" autoComplete="username" required disabled={busy} /></label>
                  <label className="modal-field"><span>{translate("Password")}</span>
                    <input name="password" type="password" autoComplete="current-password" required disabled={busy} /></label>
                  <div className="row">
                    <Button type="submit" className="primary" disabled={busy || checking || !status?.secureStorageAvailable}>{busy ? translate("Connecting…") : translate("Sign in and connect")}</Button>
                    <button type="button" className="connector-text-link" onClick={onDownload}>{translate("Download Multilogin")}</button>
                  </div>
                </form>}
                <button type="button" className="multilogin-method-toggle" aria-expanded={otherMethods} disabled={busy} onClick={() => setOtherMethods(!otherMethods)}>
                  {otherMethods
                    ? <><Icon name="chevron.left" size={12} /> {translate("Sign in with email and password")}</>
                    : <>{translate("Other ways to connect")} <Icon name="chevron.right" size={12} /></>}
                </button>
                {otherMethods && <div className="multilogin-method-panel">
                  {onOpenLogin && <div className="connector-sign-in">
                    <strong>{translate("Connect without copying a token")}</strong>
                    <p className="muted small">{translate("Sign in in the window that opens. Your current workspace connects automatically.")}</p>
                    <div className="row">
                      <button type="button" className={loginWindowOpen ? "secondary" : "primary"} disabled={busy} onClick={onOpenLogin}>{loginWindowOpen ? translate("Reopen Multilogin sign-in") : translate("Open Multilogin sign-in")}</button>
                    </div>
                  </div>}
                  <form onSubmit={onConnect}>
                    <p className="muted small">{translate("In Multilogin, select your workspace and copy the API token from Info.")}</p>
                    <button type="button" className="connector-text-link" onClick={onOpenMultiloginApp}>{translate("Open the Multilogin desktop app")}</button>
                    <button type="button" className="connector-text-link connector-guide-link" onClick={onOpenGuide}>{translate("Multilogin token guide")} <Icon name="arrow.up.forward.app" size={12} />
                    </button>
                    <label className="modal-field connector-token-field">
                      <span>{translate("API token")}</span>
                      <input
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={bearerToken}
                        placeholder={translate("eyJ…")}
                        disabled={busy}
                        onChange={(event) => onBearerTokenChange(event.target.value)}
                      />
                    </label>
                    <div className="modal-actions connector-modal-actions">
                      <span className="muted small">{translate("Token is discarded after exchange.")}</span>
                      <span className="spacer" />
                      <button type="button" className="secondary" disabled={busy} onClick={reconnecting ? onReconnectCancel : onClose}>{translate("Cancel")}</button>
                      <button type="submit" className="primary" disabled={busy || !bearerToken.trim()}>
                        {busy ? <><Spinner size={12} /> {translate("Connecting…")}</> : translate("Connect")}
                      </button>
                    </div>
                  </form>
                </div>}
                {visibleError && <div className="error small connector-error" role="alert">{translate(visibleError)}</div>}
              </>
            )}

            {connected && !reconnecting && visibleError && <div className="error small connector-error">{translate(visibleError)}</div>}
          </div>
        </div>
      )}
    </>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function MultiloginConnector({
  workspace,
  onSelectAsAgentDefault,
  autoOpen,
  onConnected,
  onDismiss,
  variant = "card",
}: {
  workspace?: { id: string; name: string };
  onSelectAsAgentDefault?: () => void;
  autoOpen?: boolean;
  onConnected?: () => void;
  onDismiss?: () => void;
  variant?: "card" | "row";
}) {
  const preview = getPreviewMode();
  const previewWorkspace = preview ? { id: "preview", name: "Current workspace" } : undefined;
  const selectionWorkspace = workspace ?? previewWorkspace;
  const [status, setStatus] = useState<MultiloginConnectionStatus | null>(() => preview ? previewMultiloginConnectionStatus() : null);
  const [checking, setChecking] = useState(!preview);
  const [statusRetry, setStatusRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [bearerToken, setBearerToken] = useState("");
  const [error, setError] = useState<string>();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [folders, setFolders] = useState<MultiloginFolder[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [profileKind, setProfileKind] = useState<MultiloginProfileKind>("browser");
  const [loginWindowOpen, setLoginWindowOpen] = useState(false);
  // The detected-account flow reports its stages; the row shows them in place of the connect
  // button while the connection runs, then hands over to the connected view.
  const [syncStage, setSyncStage] = useState<"attempt" | "token" | "done" | undefined>(undefined);
  const [selection, setSelection] = useState<MultiloginProfileSelection>();

  useEffect(() => () => { void invoke("multilogin_login_cancel").catch(() => {}); }, []);

  const openLogin = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await invoke("multilogin_login_open");
      setLoginWindowOpen(true);
    } catch (loginError) {
      setLoginWindowOpen(false);
      setError(errorMessage(loginError));
    } finally { setBusy(false); }
  };

  const acceptConnection = (nextStatus: MultiloginConnectionStatus) => {
    if (status?.connected && (!nextStatus.account?.workspaceId || status.account?.workspaceId !== nextStatus.account.workspaceId)) {
      clearAllMultiloginSelections();
      setSelection(undefined);
    }
    setStatus(nextStatus);
    setBearerToken("");
    setReconnecting(false);
    setLoginWindowOpen(false);
    if (nextStatus.connected && nextStatus.valid) onConnected?.();
  };

  // The sign-in window connects by itself once the person is signed in, then
  // closes (electron/multilogin-login.cjs). The ref keeps the handler current.
  const acceptConnectionRef = useRef(acceptConnection);
  acceptConnectionRef.current = acceptConnection;
  useEffect(() => window.nextbrowser?.on("multilogin-login:state", (payload) => {
    const event = payload as { state?: string; status?: MultiloginConnectionStatus; error?: string } | undefined;
    const connecting = event?.state === "connecting";
    setBusy(connecting);
    if (connecting) return setError(undefined);
    setLoginWindowOpen(false);
    if (event?.state === "connected" && event.status) acceptConnectionRef.current(event.status);
    if (event?.state === "failed") setError(userFacingMultiloginError(event.error ?? ""));
  }), []);

  // The detected-account connection pushes its stages to this window; the row shows them while
  // the flow runs instead of the connect button.
  useEffect(() => window.nextbrowser?.on("multilogin-session:progress", (payload) => {
    const state = (payload as { state?: string } | undefined)?.state;
    if (state === "attempt" || state === "token") { setSyncStage(state); setError(undefined); }
    else if (state === "verified") setSyncStage("done");
  }), []);

  // Let the success message be read before the connected view takes over.
  useEffect(() => {
    if (syncStage !== "done") return undefined;
    const timer = setTimeout(() => setSyncStage(undefined), 1500);
    return () => clearTimeout(timer);
  }, [syncStage]);

  const finishLogin = async (credentials: { email: string; password: string }) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const nextStatus = await invoke<MultiloginConnectionStatus>("multilogin_login_password", credentials);
      if (loginWindowOpen) await invoke("multilogin_login_cancel").catch(() => {});
      acceptConnection(nextStatus);
    } catch (loginError) { setError(userFacingMultiloginError(errorMessage(loginError))); }
    finally { setBusy(false); }
  };

  // Another flow can send someone here purely to finish the one-time setup.
  useEffect(() => {
    if (autoOpen) setDialogOpen(true);
  }, [autoOpen]);

  useEffect(() => {
    const nextSelection = multiloginSelectionForWorkspace(selectionWorkspace?.id);
    setSelection(nextSelection);
    if (nextSelection) setProfileKind(nextSelection.kind);
  }, [selectionWorkspace?.id]);

  // A status row needs only the saved connection; the profile list (an nbc
  // call against the Multilogin API) loads once the dialog opens.
  const fullStatus = variant === "card" || dialogOpen;
  useEffect(() => {
    if (preview) return undefined;
    let cancelled = false;
    setChecking(true);
    invoke<MultiloginConnectionStatus>(fullStatus ? "multilogin_status" : "multilogin_local_status")
      .then((nextStatus) => {
        if (!cancelled) setStatus(nextStatus);
      })
      .catch((statusError) => {
        if (!cancelled) setError(errorMessage(statusError));
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => { cancelled = true; };
  }, [preview, statusRetry, fullStatus]);

  // Folders are only needed once the dialog is open, and only for a live connection.
  useEffect(() => {
    if (preview || !dialogOpen || !status?.connected || !status.valid) return undefined;
    let cancelled = false;
    setFoldersLoading(true);
    invoke<MultiloginFolder[]>("multilogin_folders_list")
      .then((loaded) => { if (!cancelled) setFolders(Array.isArray(loaded) ? loaded : []); })
      .catch(() => { if (!cancelled) setFolders([]); })
      .finally(() => { if (!cancelled) setFoldersLoading(false); });
    return () => { cancelled = true; };
  }, [preview, dialogOpen, status?.connected, status?.valid, status?.account?.workspaceId]);

  const selectFolder = async (kind: MultiloginProfileKind, folderId: string) => {
    setBusy(true);
    setError(undefined);
    try {
      setStatus(await invoke<MultiloginConnectionStatus>("multilogin_folder_select", { kind, folderId }));
    } catch (selectError) {
      setError(errorMessage(selectError));
    } finally {
      setBusy(false);
    }
  };

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !bearerToken.trim()) return;
    const copiedBearerToken = bearerToken;
    setBearerToken("");
    setBusy(true);
    setError(undefined);
    try {
      const nextStatus = await invoke<MultiloginConnectionStatus>("multilogin_connect", { bearerToken: copiedBearerToken });
      await invoke("multilogin_login_cancel").catch(() => {});
      acceptConnection(nextStatus);
    } catch (connectError) {
      setError(userFacingMultiloginError(errorMessage(connectError)));
    } finally {
      setBusy(false);
    }
  };

  // The detected-account action connects in one click: the bearer comes out of the
  // Desktop app's own session, so there is no form to fill. When nothing can be
  // connected this way (no signed-in session in Multilogin), the manual dialog
  // opens with the reason, which is also where a retry can pick another method.
  const connectDetected = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const nextStatus = await invoke<MultiloginConnectionStatus>("multilogin_connect_detected");
      await invoke("multilogin_login_cancel").catch(() => {});
      acceptConnection(nextStatus);
    } catch (detectedError) {
      setError(userFacingMultiloginError(errorMessage(detectedError)));
      setSyncStage(undefined);
      setDialogOpen(true);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const nextStatus = await invoke<MultiloginConnectionStatus>("multilogin_disconnect");
      clearAllMultiloginSelections();
      setSelection(undefined);
      setStatus(nextStatus);
      setConfirmDisconnect(false);
      setDialogOpen(false);
    } catch (disconnectError) {
      setError(errorMessage(disconnectError));
    } finally {
      setBusy(false);
    }
  };

  const selectProfile = (kind: MultiloginProfileKind, profile: MultiloginProfileSummary) => {
    if (!selectionWorkspace) return;
    const nextSelection = { kind, id: profile.id, name: profile.name, folderId: profile.folderId };
    onSelectAsAgentDefault?.();
    setMultiloginSelection(selectionWorkspace.id, nextSelection);
    setSelection(nextSelection);
  };

  const clearSelection = () => {
    clearMultiloginSelection(selectionWorkspace?.id);
    setSelection(undefined);
  };

  const openExternal = (url: string) => {
    void invoke("open_external", { url }).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
  };


  const closeDialog = () => {
    if (busy) return;
    void invoke("multilogin_login_cancel").catch(() => {});
    setLoginWindowOpen(false);
    onDismiss?.();
    setDialogOpen(false);
    setBearerToken("");
    setError(undefined);
    setConfirmDisconnect(false);
    setReconnecting(false);
  };

  return (
    <MultiloginConnectorView
      status={status}
      checking={checking}
      busy={busy}
      dialogOpen={dialogOpen}
      bearerToken={bearerToken}
      error={error}
      confirmDisconnect={confirmDisconnect}
      reconnecting={reconnecting}
      folders={folders}
      foldersLoading={foldersLoading}
      profileKind={profileKind}
      onSignIn={(email, password) => void finishLogin({ email, password })}
      onDownload={() => openExternal(MULTILOGIN_DOWNLOAD_URL)}
      loginWindowOpen={loginWindowOpen}
      onOpenLogin={() => void openLogin()}
      syncStage={syncStage}
      selection={selection}
      workspaceName={selectionWorkspace?.name}
      onOpen={() => {
        // The detected-account button connects directly; every other state opens the dialog.
        if (status?.desktopInstalled && !status.connected) { void connectDetected(); return; }
        setDialogOpen(true);
        setError(undefined);
      }}
      onClose={closeDialog}
      onBearerTokenChange={setBearerToken}
      onConnect={(event) => void connect(event)}
      onDisconnectRequest={() => setConfirmDisconnect(true)}
      onDisconnectCancel={() => setConfirmDisconnect(false)}
      onDisconnect={() => void disconnect()}
      onReconnect={() => { setReconnecting(true); setBearerToken(""); setError(undefined); }}
      onReconnectCancel={() => {
        void invoke("multilogin_login_cancel").catch(() => {});
        setLoginWindowOpen(false);
        setReconnecting(false); setBearerToken(""); setError(undefined);
      }}
      onSelectFolder={(kind, folderId) => void selectFolder(kind, folderId)}
      onOpenMultilogin={() => openExternal(MULTILOGIN_URL)}
      onOpenMultiloginApp={() => void openMultiloginApp()}
      onOpenGuide={() => openExternal(MULTILOGIN_TOKEN_GUIDE_URL)}
      onProfileKindChange={setProfileKind}
      onSelectProfile={selectProfile}
      onClearSelection={clearSelection}
      onRetryStatus={() => { setError(undefined); setStatusRetry((count) => count + 1); }}
      variant={variant}
    />
  );
}
