import { formattingLocale, getLanguage, translate } from "../shared/lib/i18n";
import { Dialog, Tooltip } from "../shared/ui";
import { useEffect, useId, useRef, useState } from "react";
import { useStore } from "../store";
import { shouldDismissModalWithEscape } from "../lib/modalKeyboard";
import { WEEKDAY_ORDER, formatInterval, isMonitorSchedule, weekdayShortName, weekdaysSummary } from "../types";
import type { ScheduledRun } from "../types";
import type { SkillEntry } from "../skillsCatalog";

import { Icon } from "./Icon";
import { SkillLogo } from "./SkillLogo";
import { agentById } from "../agents";
import { availableWorkspaceProfiles } from "../lib/scheduleProfile";
import { DAILY_WEEKDAYS } from "../lib/scheduleDue";

// Sentinel for the "create a dedicated chat" option in the session selector.
const NEW_DEDICATED_CHAT = "__new_dedicated_chat__";

export function ScheduledRunsPanel({ asPage = false, onClose }: { asPage?: boolean; onClose?: () => void }) {
  const runs = useStore((s) => s.scheduledRuns);
  const chatTitle = useStore((s) => s.scheduledRunChatTitle);
  const setEnabled = useStore((s) => s.setScheduledRunEnabled);
  const deleteRun = useStore((s) => s.deleteScheduledRun);
  const addRun = useStore((s) => s.addScheduledRun);
  const updateRun = useStore((s) => s.updateScheduledRun);
  const createNamedChat = useStore((s) => s.createNamedChat);
  const conversations = useStore((s) => s.conversations);
  const currentAgent = useStore((s) => s.agentId);
  const workspaceId = useStore((s) => s.activeWorkspaceId);
  const workspaces = useStore((s) => s.workspaces);
  const selectedProfile = useStore((s) => s.selectedProfile);
  const profiles = useStore((s) => s.profiles);
  const skillEntries = useStore((s) => s.skillCategories).flatMap((category) => category.entries);
  const xMonitorState = useStore((s) => s.xMonitorState);
  const xMonitorBusy = useStore((s) => s.xReplyBusy);
  const redditMonitorState = useStore((s) => s.redditMonitorState);
  const redditMonitorBusy = useStore((s) => s.redditMonitorBusy);
  const socialMonitors = useStore((s) => s.socialMonitors);
  const startMonitor = useStore((s) => s.startMonitorSchedule);
  const stopMonitor = useStore((s) => s.stopMonitorSchedule);

  const [editor, setEditor] = useState<ScheduledRun | "new" | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ScheduledRun | null>(null);
  const [menuRunId, setMenuRunId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(asPage);

  // Auto-scroll the open action menu into view so it's never clipped by the
  // scrollable sidebar when it pops up near the bottom.
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (menuRunId) menuRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [menuRunId]);

  useEffect(() => {
    if (!pendingDelete) return;
    const dismiss = (event: KeyboardEvent) => {
      if (!shouldDismissModalWithEscape(event)) return;
      event.preventDefault();
      setPendingDelete(null);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [pendingDelete]);

  const editorAgent = editor && editor !== "new" ? editor.agent : currentAgent;
  const editorWorkspace = workspaces.find((workspace) => workspace.id === (editor && editor !== "new" ? editor.workspaceId : workspaceId));
  const editorWorkspaceProfiles = editorWorkspace?.profileNames ?? [];
  const editorProfiles = availableWorkspaceProfiles(editorWorkspaceProfiles, profiles);
  const editorConversations = conversations
    .filter((conversation) => conversation.agent === editorAgent && conversation.workspaceId === workspaceId)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const createButton = (
    <button className="btn-bordered-prominent" data-learn="schedule-new" onClick={() => { setExpanded(true); setEditor("new"); }}>
      <Icon name="plus" size={14} /> {translate("New schedule")}
    </button>
  );
  const panel = (
    <div className={(asPage ? "scheduled-page-card " : "") + "claw-card scheduled-panel"}>
      {asPage && !onClose && (
        <div className="page-head scheduled-page-head">
          <div>
            <h2>{translate("Scheduled runs")}</h2>
            <p className="muted">{translate("Run recurring tasks in the background while this device is awake.")}</p>
          </div>
          {createButton}
        </div>
      )}
      {!asPage && <div className="row scheduled-panel-head">
        <Tooltip content={expanded ? translate("Hide scheduled runs") : translate("Show scheduled runs")}><button
          className="scheduled-panel-toggle"
          aria-expanded={expanded}
          onClick={() => !asPage && setExpanded((value) => !value)}
        >
          {!asPage && <Icon name={expanded ? "chevron.down" : "chevron.right"} size={13} />}
          <span className="section">{translate("Scheduled runs")}</span>
          {runs.length > 0 && <Tooltip content={translate("Scheduled runs")}><span className="profiles-count">{runs.length}</span></Tooltip>}
        </button></Tooltip>
        <Tooltip content={translate("New schedule")}><button className="plain-icon-btn" data-learn="schedule-new" aria-label={translate("New schedule")} onClick={() => { setExpanded(true); setEditor("new"); }}>
          <Icon name="plus.circle" size={18} />
        </button></Tooltip>
      </div>}
      {expanded && (runs.length === 0 ? (
          <div className="scheduled-empty-state">
            <span className="scheduled-empty-icon"><Icon name="clock.arrow.circlepath" size={22} /></span>
            <strong>{translate("No scheduled runs yet")}</strong>
            <span className="muted small">{translate("Create a recurring browser task. Closing Nextbrowser keeps enabled schedules running in the background.")}</span>
          </div>
        ) : (
          runs.map((run) => isMonitorSchedule(run) ? (
            <MonitorScheduleRow
              key={run.id}
              run={run}
              entry={skillEntries.find((entry) => entry.id === run.skillId)}
              lastPassAt={(socialMonitors[run.kind ?? ""]?.state ?? (run.kind === "reddit-monitor" ? redditMonitorState : xMonitorState)).lastPass?.at}
              note={(socialMonitors[run.kind ?? ""]?.state ?? (run.kind === "reddit-monitor" ? redditMonitorState : xMonitorState)).lastPass?.notes[0]}
              busy={socialMonitors[run.kind ?? ""]?.busy ?? (run.kind === "reddit-monitor" ? redditMonitorBusy : xMonitorBusy)}
              menuOpen={menuRunId === run.id}
              menuRef={menuRef}
              onMenu={() => setMenuRunId(menuRunId === run.id ? null : run.id)}
              onCloseMenu={() => setMenuRunId(null)}
              onStart={(entry) => void startMonitor(entry, { intervalMinutes: run.intervalMinutes, profileName: run.profileName })}
              onStop={() => run.skillId && stopMonitor(run.skillId)}
              onDelete={() => { setPendingDelete(run); setMenuRunId(null); }}
            />
          ) : (
          <div key={run.id} className="schedule-row">
            <div className="schedule-info">
              <div className="schedule-title">{run.title}</div>
              <div className="muted small">
                {run.intervalMinutes
                  ? getLanguage() === "en"
                    ? translate("Every %1 minute%2", run.intervalMinutes, run.intervalMinutes === 1 ? "" : "s")
                    : translate("Every %1", formatInterval(run.intervalMinutes))
                  : `${String(run.hour).padStart(2, "0")}:${String(run.minute).padStart(2, "0")} · ${weekdaysSummary(run.weekdays)}`}
              </div>
              {run.lastFiredAt && <div className="muted small">{translate("Last started")} {lastStarted(run.lastFiredAt)}</div>}
              {run.lastError && (
                <div className="error small">{translate("Could not start:")} {run.lastError}{run.enabled ? translate(" It retries automatically while this device is awake.") : ""}
                </div>
              )}
              <div className="muted small">
                {chatTitle(run) ?? translate("New chat each run")}
              </div>
              <div className="muted small">{translate("Profile:")} {run.profileName || translate("Unassigned")}</div>
            </div>
            <label className="toggle">
              <input
                type="checkbox"
                aria-label={run.enabled ? translate("Disable scheduled run") : translate("Enable scheduled run")}
                checked={run.enabled}
                onChange={(e) => setEnabled(run.id, e.target.checked)}
              />
              <span className="toggle-track"><span className="toggle-knob" /></span>
            </label>
            <Tooltip content={translate("Edit or delete scheduled run")}><button
              className="plain-icon-btn schedule-menu-button"
              onClick={() => setMenuRunId(menuRunId === run.id ? null : run.id)}
            >
              <Icon name="ellipsis.circle" size={16} />
            </button></Tooltip>
            {menuRunId === run.id && (
              <>
                <button
                  className="menu-dismiss-layer"
                  aria-label={translate("Close schedule menu")}
                  onClick={() => setMenuRunId(null)}
                />
                <div className="schedule-action-menu" ref={menuRef}>
                  <button onClick={() => { setEditor(run); setMenuRunId(null); }}>
                    <Icon name="pencil" size={13} /> {translate("Edit")}</button>
                  <hr className="divider" />
                  <button
                    className="danger-text"
                    onClick={() => { setPendingDelete(run); setMenuRunId(null); }}
                  >
                    <Icon name="trash" size={13} /> {translate("Delete")}</button>
                </div>
              </>
            )}
          </div>
          ))
        ))}

      {editor && (
        <ScheduleEditor
          run={editor === "new" ? null : editor}
          conversations={editorConversations}
          profiles={editorProfiles}
          remoteProfiles={editorWorkspaceProfiles}
          initialProfile={editor === "new" ? selectedProfile : undefined}
          agentName={agentById(editorAgent).name}
          onSave={(data) => {
            let final = data;
            if (data.conversationId === NEW_DEDICATED_CHAT) {
              const chatId = createNamedChat(editorAgent, data.title || "Scheduled");
              final = { ...data, conversationId: chatId };
            }
            if (editor === "new") addRun(final);
            else updateRun(editor.id, final);
            setEditor(null);
          }}
          onClose={() => setEditor(null)}
        />
      )}

      {pendingDelete && (
        <div className="modal-overlay">
          <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="schedule-delete-title">
            <p id="schedule-delete-title">{translate("Delete “%1”?", pendingDelete.title)}</p>
            <p className="muted small">{translate("This schedule will stop running. Existing chats are kept.")}</p>
            <div className="row" style={{ marginTop: 12, gap: 8 }}>
              <button className="secondary" autoFocus onClick={() => setPendingDelete(null)}>{translate("Cancel")}</button>
              <button
                className="primary danger"
                onClick={() => {
                  deleteRun(pendingDelete.id);
                  setPendingDelete(null);
                }}
              >{translate("Delete")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
  return onClose ? (
    <Dialog title={translate("Schedule")} headerActions={createButton} onClose={onClose} className="utility-dialog">
      {panel}
    </Dialog>
  ) : panel;
}

function lastStarted(timestamp: number): string {
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString(formattingLocale(), { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString()
    ? `today at ${time}`
    : `${date.toLocaleDateString(formattingLocale(), { weekday: "short", month: "short", day: "numeric" })} at ${time}`;
}

function since(timestamp?: number): string {
  if (!timestamp) return "";
  const elapsed = Date.now() - timestamp;
  if (elapsed < 60_000) return "just now";
  if (elapsed < 3_600_000) return `${Math.round(elapsed / 60_000)}m ago`;
  if (elapsed < 48 * 3_600_000) return `${Math.round(elapsed / 3_600_000)}h ago`;
  return `${Math.round(elapsed / 86_400_000)}d ago`;
}

/// A monitoring schedule reads its site through its skill's engine rather than
/// sending a prompt, so its row says what it watches and offers Start and Stop
/// instead of a prompt to edit.
function MonitorScheduleRow({ run, entry, lastPassAt, note, busy, menuOpen, menuRef, onMenu, onCloseMenu, onStart, onStop, onDelete }: {
  run: ScheduledRun;
  entry?: SkillEntry;
  lastPassAt?: number;
  note?: string;
  busy: boolean;
  menuOpen: boolean;
  menuRef: React.RefObject<HTMLDivElement>;
  onMenu: () => void;
  onCloseMenu: () => void;
  onStart: (entry: SkillEntry) => void;
  onStop: () => void;
  onDelete: () => void;
}) {
  const minutes = run.intervalMinutes ?? 0;
  const every = translate("Every %1", formatInterval(minutes));
  return (
    <div className="schedule-row schedule-row-monitor">
      {entry && <SkillLogo entry={entry} size={30} />}
      <div className="schedule-info">
        <div className="schedule-title">{run.title}</div>
        <div className="muted small">
          {every} {translate("· Profile:")} {run.profileName || translate("Unassigned")}
        </div>
        <div className="muted small">
          {run.enabled
            ? (busy ? translate("Checking now…") : lastPassAt ? translate("Last check %1", since(lastPassAt)) : translate("Starting…"))
            : translate("Stopped")}
        </div>
        {note && run.enabled && <div className="small watchlist-pass-note">{note}</div>}
        {!entry && <div className="error small">{translate("The skill for this schedule is not installed.")}</div>}
      </div>
      {run.enabled ? (
        <Tooltip content={translate("Stop monitoring")}><button className="btn-bordered schedule-monitor-action" onClick={onStop}>
          <Icon name="stop" size={13} /> {translate("Stop")}</button></Tooltip>
      ) : (
        <Tooltip content={translate("Start monitoring")}><button className="btn-bordered-prominent schedule-monitor-action" disabled={!entry} onClick={() => entry && onStart(entry)}>
          <Icon name="play.fill" size={12} /> {translate("Start")}</button></Tooltip>
      )}
      <Tooltip content={translate("Delete this schedule")}><button className="plain-icon-btn schedule-menu-button" onClick={onMenu}>
        <Icon name="ellipsis.circle" size={16} />
      </button></Tooltip>
      {menuOpen && (
        <>
          <button className="menu-dismiss-layer" aria-label={translate("Close schedule menu")} onClick={onCloseMenu} />
          <div className="schedule-action-menu" ref={menuRef}>
            <button className="danger-text" onClick={onDelete}>
              <Icon name="trash" size={13} /> {translate("Delete")}</button>
          </div>
        </>
      )}
    </div>
  );
}

export function ScheduleEditor({
  run,
  conversations,
  profiles,
  remoteProfiles,
  initialProfile,
  agentName,
  onSave,
  onClose,
}: {
  run: ScheduledRun | null;
  conversations: { id: string; title: string; executionTarget?: "local" | "vps" }[];
  profiles: string[];
  remoteProfiles: string[];
  initialProfile?: string;
  agentName: string;
  onSave: (data: Omit<ScheduledRun, "id" | "agent" | "enabled">) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(run?.title ?? "");
  const [prompt, setPrompt] = useState(run?.prompt ?? "");
  const [hour, setHour] = useState(run?.hour ?? 9);
  const [minute, setMinute] = useState(run?.minute ?? 0);
  const [repeat, setRepeat] = useState(run?.intervalMinutes ? (run.intervalMinutes % 60 === 0 ? "hourly" : "minutely") : "daily");
  const [interval, setInterval] = useState(run?.intervalMinutes ? (run.intervalMinutes % 60 === 0 ? run.intervalMinutes / 60 : run.intervalMinutes) : 1);
  const [weekdays, setWeekdays] = useState<number[]>(run?.weekdays ?? [...DAILY_WEEKDAYS]);
  const [conversationId, setConversationId] = useState<string | undefined>(
    run?.conversationId,
  );
  // A VPS profile is intentionally absent from this machine's inventory.
  const availableProfiles = conversations.find((conversation) => conversation.id === conversationId)?.executionTarget === "vps"
    ? remoteProfiles : profiles;
  const [profileName, setProfileName] = useState(run?.profileName ?? (initialProfile && profiles.includes(initialProfile) ? initialProfile : profiles.length === 1 ? profiles[0] : ""));
  const titleId = useId();

  const toggleDay = (d: number) => {
    setWeekdays((w) => (w.includes(d) ? w.filter((x) => x !== d) : [...w, d]));
  };

  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (!shouldDismissModalWithEscape(event)) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [onClose]);

  return (
    <div className="modal-overlay">
      <div className="modal-card schedule-editor" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h3 id={titleId}>{run ? translate("Edit scheduled run") : translate("New scheduled run")}</h3>
        <p className="muted small">{translate("Runs with")} {agentName} {translate("while this device is awake, even after you close Nextbrowser.")}</p>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={translate("e.g. Daily listing check")} autoFocus />
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={translate("Describe what the agent should do each time")}
          rows={3}
        />
        <label>{translate("Browser profile")}<select value={availableProfiles.includes(profileName) ? profileName : ""} onChange={(event) => setProfileName(event.target.value)}>
            <option value="">{availableProfiles.length ? translate("Choose a profile") : translate("No profiles in this workspace")}</option>
            {availableProfiles.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        {availableProfiles.length > 1 && !profileName && <p className="muted small">{translate("Choose the profile this task must use. The current sidebar selection may change before the run.")}</p>}
        <label>{translate("Repeat")}<select value={repeat} onChange={(event) => setRepeat(event.target.value)}>
            <option value="daily">{translate("Daily / selected days")}</option>
            <option value="hourly">{translate("Hourly")}</option>
            <option value="minutely">{translate("Minutely")}</option>
          </select>
        </label>
        {repeat !== "daily" && <label>{translate("Every")} {repeat === "hourly" ? translate("hours") : translate("minutes")}
          <input type="number" min={1} max={repeat === "hourly" ? 168 : 10080} value={interval} onChange={(event) => setInterval(Math.max(1, Math.min(repeat === "hourly" ? 168 : 10080, Math.floor(Number(event.target.value)) || 1)))} />
        </label>}
        {repeat === "daily" && <><div className="schedule-time-row">
          <label className="schedule-time-field">{translate("Hour")}<input
              type="number"
              min={0}
              max={23}
              value={hour}
              onChange={(e) => setHour(Math.max(0, Math.min(23, Math.trunc(Number(e.target.value)) || 0)))}
            />
          </label>
          <span className="schedule-time-separator" aria-hidden>:</span>
          <label className="schedule-time-field">{translate("Min")}<input
              type="number"
              min={0}
              max={59}
              step={1}
              value={minute}
              onChange={(e) => setMinute(Math.max(0, Math.min(59, Math.trunc(Number(e.target.value)) || 0)))}
            />
          </label>
        </div>
        <div className="field-label">{translate("Days")}</div>
        <div className="weekday-row">
          {WEEKDAY_ORDER.map((d) => (
            <button
              key={d}
              type="button"
              className={"weekday-btn" + (weekdays.includes(d) ? " on" : "")}
              aria-pressed={weekdays.includes(d)}
              onClick={() => toggleDay(d)}
            >
              {weekdayShortName(d)}
            </button>
          ))}
        </div>
        <div className="preset-row">
          <button type="button" className="mini" onClick={() => setWeekdays([2, 3, 4, 5, 6])}>{translate("Weekdays")}</button>
          <button type="button" className="mini" onClick={() => setWeekdays([...DAILY_WEEKDAYS])}>{translate("Daily")}</button>
          <button type="button" className="mini" onClick={() => setWeekdays([1, 7])}>{translate("Weekends")}</button>
        </div>
        </>}
        <div className="field-label">{translate("Session (chat)")}</div>
        <select
          value={conversationId ?? ""}
          onChange={(e) => setConversationId(e.target.value || undefined)}
        >
          <option value="">{translate("New chat each run")}</option>
          <option value={NEW_DEDICATED_CHAT}>{translate("➕ Create a dedicated chat for this task")}</option>
          {conversations.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        {conversationId === NEW_DEDICATED_CHAT && (
          <p className="muted small" style={{ marginTop: 4 }}>{translate("A new chat named “")}{title.trim() || translate("Scheduled")}{translate("” will be created and every run posts into it.")}</p>
        )}
        <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button className="secondary" onClick={onClose}>{translate("Cancel")}</button>
          <button
            className="primary"
            disabled={!weekdays.length || !title.trim() || !prompt.trim() || (profileName ? !availableProfiles.includes(profileName) : availableProfiles.length > 0)}
            onClick={() =>
              onSave({ title: title.trim(), prompt: prompt.trim(), profileName: profileName || undefined, hour, minute, weekdays, conversationId, intervalMinutes: repeat === "daily" ? undefined : interval * (repeat === "hourly" ? 60 : 1), createdAt: Date.now() })
            }
          >
            {run ? translate("Save") : translate("Add")}
          </button>
        </div>
      </div>
    </div>
  );
}
