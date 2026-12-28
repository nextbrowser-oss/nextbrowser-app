import { translate } from "../shared/lib/i18n";
import { Tooltip } from "../shared/ui";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "./Icon";
import { SETTINGS_SECTIONS, settingsSectionAfterKey, settingsSectionInfo, type SettingsSection } from "../lib/settingsSections";

export const SETTINGS_PANEL_ID = "settings-panel";

export function settingsTabId(section: SettingsSection): string {
  return `settings-tab-${section}`;
}

/**
 * The Settings section rail: a vertical tablist. Only the selected tab is in
 * the Tab order; the arrow keys, Home and End move between sections.
 */
export function SettingsRail({
  section,
  attention,
  onSelect,
}: {
  section: SettingsSection;
  attention: Partial<Record<SettingsSection, string>>;
  onSelect: (section: SettingsSection) => void;
}) {
  const tabs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = settingsSectionAfterKey(section, event.key);
    if (!next) return;
    event.preventDefault();
    onSelect(next);
    tabs.current[next]?.focus();
  };
  return (
    <div className="settings-rail" role="tablist" aria-orientation="vertical" aria-label={translate("Settings sections")} onKeyDown={move}>
      {SETTINGS_SECTIONS.map((item) => {
        const selected = item.id === section;
        const note = attention[item.id];
        return (
          <Tooltip key={item.id} content={note ? `${item.label}: ${note}` : item.label}><button
            ref={(node) => { tabs.current[item.id] = node; }}
            id={settingsTabId(item.id)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={SETTINGS_PANEL_ID}
            aria-label={note ? `${item.label}, ${note}` : undefined}
            tabIndex={selected ? 0 : -1}
            className={"settings-rail-item" + (selected ? " is-active" : "")}
            onClick={() => onSelect(item.id)}
          >
            <Icon name={item.icon} size={15} />
            <span>{item.label}</span>
            {note && <span className="settings-rail-dot" aria-hidden="true" />}
          </button></Tooltip>
        );
      })}
    </div>
  );
}

// A full-window backdrop and a second blur on the card are expensive to repaint
// on software compositors. Sample only during a scroll, without React updates.
function useSettingsScroll() {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const overlay = panel.current?.closest<HTMLElement>(".settings-overlay");
    if (!overlay) return;
    let frame: number | undefined;
    let idle: number | undefined;
    let previous: number | undefined;
    let slowFrames = 0;
    const measure = (now: number) => {
      slowFrames = previous !== undefined && now - previous > 25 ? slowFrames + 1 : 0;
      previous = now;
      if (slowFrames >= 2) {
        overlay.setAttribute("data-scroll-lite", "");
        frame = undefined;
        return;
      }
      frame = requestAnimationFrame(measure);
    };
    const rest = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = previous = idle = undefined;
      slowFrames = 0;
      overlay.removeAttribute("data-scroll-lite");
    };
    const scroll = () => {
      if (idle === undefined) frame = requestAnimationFrame(measure);
      window.clearTimeout(idle);
      idle = window.setTimeout(rest, 220);
    };
    // Capture also covers the rail and nested scrollers such as proxy usage.
    overlay.addEventListener("scroll", scroll, { capture: true, passive: true });
    return () => {
      overlay.removeEventListener("scroll", scroll, true);
      window.clearTimeout(idle);
      rest();
    };
  }, []);
  return panel;
}

/** The selected section: its name and what it holds, then its settings. */
export function SettingsPanel({ section, children }: { section: SettingsSection; children: ReactNode }) {
  const panel = useSettingsScroll();
  const info = settingsSectionInfo(section);
  return (
    <div ref={panel} className="settings-panel" id={SETTINGS_PANEL_ID} role="tabpanel" aria-labelledby={settingsTabId(section)} tabIndex={0}>
      <div className="settings-panel-head">
        <h2>{info.label}</h2>
        <p className="muted small">{info.summary}</p>
      </div>
      {children}
    </div>
  );
}
