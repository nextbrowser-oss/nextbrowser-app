import { translate } from "../shared/lib/i18n";
import { Tooltip } from "../shared/ui";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { invoke } from "../electronBridge";
import {
  clearMultiloginSelection,
  setMultiloginSelection,
  type MultiloginProfileKind,
  type MultiloginProfileSelection,
} from "../lib/multiloginSelection";
import {
  filterMultiloginProfiles,
  multiloginProfileSelected,
  previewMultiloginConnectionStatus,
  type MultiloginConnectionStatus,
  type MultiloginProfileSummary,
} from "../lib/multiloginProfiles";
import { MULTILOGIN_TOKEN_EXPIRED, userFacingMultiloginError } from "../lib/userFacingMultiloginError";
import { getPreviewMode } from "../preview";
import { Icon, Spinner } from "./Icon";

const RECONNECT_TO_LOAD = "Reconnect Multilogin to load profiles.";

interface MultiloginChatProfilePickerViewProps {
  status: MultiloginConnectionStatus | null;
  selection?: MultiloginProfileSelection;
  open: boolean;
  checking: boolean;
  refreshing: boolean;
  profileKind: MultiloginProfileKind;
  query: string;
  error?: string;
  onToggle: () => void;
  onClose: () => void;
  onRefresh: () => void;
  onProfileKindChange: (kind: MultiloginProfileKind) => void;
  onQueryChange: (query: string) => void;
  onSelect: (kind: MultiloginProfileKind, profile: MultiloginProfileSummary) => void;
  onClear: () => void;
  onManage: () => void;
  /** Opens the Multilogin connect flow, offered when the saved token stopped working. */
  onReconnect?: () => void;
  searchRef?: RefObject<HTMLInputElement>;
}

export function MultiloginChatProfilePickerView({
  status,
  selection,
  open,
  checking,
  refreshing,
  profileKind,
  query,
  error,
  onToggle,
  onClose,
  onRefresh,
  onProfileKindChange,
  onQueryChange,
  onSelect,
  onClear,
  onManage,
  onReconnect,
  searchRef,
}: MultiloginChatProfilePickerViewProps) {
  // A persisted selection can be rendered without unlocking its credential.
  // Validate it only when the person explicitly opens the picker.
  const connected = status == null ? Boolean(selection) : Boolean(status.connected && status.valid);
  if (!selection && !status?.connected) return null;

  const browserProfiles = status?.browserProfiles ?? [];
  const cloudPhones = status?.cloudPhones ?? [];
  const activeProfiles = profileKind === "browser" ? browserProfiles : cloudPhones;
  const visibleProfiles = filterMultiloginProfiles(activeProfiles, query);
  const rawProfileError = profileKind === "browser" ? status?.browserProfilesError : status?.cloudPhonesError;
  const profileError = rawProfileError ? userFacingMultiloginError(rawProfileError, profileKind) : undefined;
  const rawConnectionError = error || (!connected ? status?.error : undefined);
  const connectionError = rawConnectionError
    ? userFacingMultiloginError(rawConnectionError, profileKind)
    : !connected ? RECONNECT_TO_LOAD : undefined;
  const shownError = connectionError || profileError;
  const offerReconnect = shownError === MULTILOGIN_TOKEN_EXPIRED || shownError === RECONNECT_TO_LOAD;
  const triggerLabel = selection?.name || (connected ? "Multilogin" : "Reconnect");

  return (
    <div className="multilogin-chat-picker">
      <Tooltip content={selection ? translate("Change Multilogin profile · %1", selection.name) : translate("Choose a Multilogin profile")}><button
        type="button"
        className={`profile-pill multilogin-profile-trigger${selection ? " is-selected" : ""}${open ? " is-open" : ""}${!connected ? " is-warning" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onToggle}
      >
        <img src="./multilogin-icon.svg" alt="" />
        <span>{triggerLabel}</span>
        {checking ? <Spinner size={10} /> : <Icon name="chevron.down" size={10} className="multilogin-profile-chevron" />}
      </button></Tooltip>

      {open && (
        <div className="multilogin-chat-menu" role="dialog" aria-label={translate("Choose Multilogin profile")}>
          <div className="multilogin-chat-menu-head">
            <span>
              <strong>{translate("Multilogin profile")}</strong>
              <small>{translate("Used by this chat")}</small>
            </span>
            <button type="button" className="plain-icon-btn" onClick={onRefresh} disabled={refreshing} aria-label={translate("Refresh Multilogin profiles")}>
              {refreshing ? <Spinner size={13} /> : <Icon name="arrow.clockwise" size={13} />}
            </button>
            <button type="button" className="plain-icon-btn" onClick={onClose} aria-label={translate("Close profile picker")}>
              <Icon name="xmark" size={14} />
            </button>
          </div>

          <div className="multilogin-chat-tabs" role="tablist" aria-label={translate("Multilogin profile type")}>
            <button
              type="button"
              role="tab"
              aria-selected={profileKind === "browser"}
              className={profileKind === "browser" ? "active" : ""}
              onClick={() => onProfileKindChange("browser")}
            >{translate("Browsers")} <span>{browserProfiles.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={profileKind === "mobile"}
              className={profileKind === "mobile" ? "active" : ""}
              onClick={() => onProfileKindChange("mobile")}
            >{translate("Phones")} <span>{cloudPhones.length}</span>
            </button>
          </div>

          <label className="multilogin-chat-search">
            <Icon name="magnifyingglass" size={13} />
            <input
              ref={searchRef}
              type="search"
              value={query}
              placeholder={profileKind === "browser" ? translate("Search browser profiles") : translate("Search cloud phones")}
              aria-label={profileKind === "browser" ? translate("Search browser profiles") : translate("Search cloud phones")}
              onChange={(event) => onQueryChange(event.target.value)}
            />
          </label>

          {shownError && (
            <div className="multilogin-chat-error" role="alert">
              <span>{shownError}</span>
              {offerReconnect && onReconnect && (
                <button type="button" className="connector-empty-create" onClick={onReconnect}>{translate("Reconnect Multilogin")}</button>
              )}
            </div>
          )}

          {!connectionError && (
            <div className="multilogin-chat-options" role="listbox" aria-label={profileKind === "browser" ? translate("Browser profiles") : translate("Cloud phones")}>
              {visibleProfiles.map((profile) => {
                const selected = multiloginProfileSelected(selection, profileKind, profile);
                return (
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`multilogin-chat-option${selected ? " selected" : ""}`}
                    key={`${profile.folderId || ""}:${profile.id}`}
                    onClick={() => onSelect(profileKind, profile)}
                  >
                    <span className="multilogin-chat-radio">{selected && <Icon name="checkmark" size={10} />}</span>
                    <span>
                      <strong>{profile.name}</strong>
                      <small>{profile.status || (profileKind === "browser" ? translate("Mimic browser") : translate("Cloud phone"))}</small>
                    </span>
                  </button>
                );
              })}
              {!visibleProfiles.length && (
                <div className="multilogin-chat-empty">
                  {query.trim()
                    ? translate("No matching profiles")
                    : translate(profileKind === "browser" ? "No browser profiles found." : "No cloud phones found.")}
                </div>
              )}
            </div>
          )}

          <div className="multilogin-chat-menu-foot">
            {selection && <button type="button" onClick={onClear}>{translate("Clear selection")}</button>}
            <span className="spacer" />
            <button type="button" onClick={onManage}>{translate("Manage connector")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function MultiloginChatProfilePicker({
  workspaceId,
  selection,
  onSelectAsAgentDefault,
  onManage,
  onReconnect,
}: {
  workspaceId?: string;
  selection?: MultiloginProfileSelection;
  onSelectAsAgentDefault: () => void;
  onManage: () => void;
  onReconnect?: () => void;
}) {
  const preview = getPreviewMode();
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<MultiloginConnectionStatus | null>(() => preview ? previewMultiloginConnectionStatus() : null);
  const [checking, setChecking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);
  const [profileKind, setProfileKind] = useState<MultiloginProfileKind>(selection?.kind ?? "browser");
  const [query, setQuery] = useState("");

  const loadStatus = useCallback(async (refresh = false) => {
    if (preview) {
      setStatus(previewMultiloginConnectionStatus());
      return;
    }
    if (refresh) setRefreshing(true);
    else setChecking(true);
    setError(undefined);
    try {
      setStatus(await invoke<MultiloginConnectionStatus>("multilogin_status"));
    } catch (statusError) {
      setError(statusError instanceof Error ? statusError.message : String(statusError));
    } finally {
      setChecking(false);
      setRefreshing(false);
    }
  }, [preview]);

  useEffect(() => {
    if (selection) setProfileKind(selection.kind);
  }, [selection]);

  useEffect(() => {
    setOpen(false);
    setQuery("");
  }, [workspaceId]);

  useEffect(() => {
    // Load connection status on mount. Without this the view returns null
    // while status is unknown and no profile is selected, so the trigger never
    // appears and a connected user can never open the picker.
    if (!workspaceId) return;
    void loadStatus();
  }, [loadStatus, workspaceId]);

  useEffect(() => {
    if (!open) return;
    const closeOnPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnPointerDown);
    document.addEventListener("keydown", closeOnEscape);
    window.requestAnimationFrame(() => searchRef.current?.focus());
    return () => {
      document.removeEventListener("pointerdown", closeOnPointerDown);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  if (!workspaceId) return null;

  return (
    <div ref={rootRef} className="multilogin-chat-picker-root">
      <MultiloginChatProfilePickerView
        status={status}
        selection={selection}
        open={open}
        checking={checking}
        refreshing={refreshing}
        profileKind={profileKind}
        query={query}
        error={error}
        onToggle={() => {
          setOpen((current) => !current);
          setQuery("");
          if (!open) void loadStatus(true);
        }}
        onClose={() => setOpen(false)}
        onRefresh={() => void loadStatus(true)}
        onProfileKindChange={(kind) => { setProfileKind(kind); setQuery(""); }}
        onQueryChange={setQuery}
        onSelect={(kind, profile) => {
          if (!workspaceId) return;
          onSelectAsAgentDefault();
          setMultiloginSelection(workspaceId, { kind, id: profile.id, name: profile.name, folderId: profile.folderId });
          setOpen(false);
        }}
        onClear={() => {
          clearMultiloginSelection(workspaceId);
          setOpen(false);
        }}
        onManage={() => { setOpen(false); onManage(); }}
        onReconnect={onReconnect && (() => { setOpen(false); onReconnect(); })}
        searchRef={searchRef}
      />
    </div>
  );
}
