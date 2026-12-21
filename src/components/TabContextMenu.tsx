import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, PanelsTopLeft, X, MessagesSquare, Monitor, Settings, SlidersHorizontal } from "lucide-react";
import type { Edge, LivePanel } from "../lib/liveDock";
import { translate } from "../shared/lib/i18n";
import { glassSurfaceClassName } from "../shared/ui";
import { SearchableList, type SelectOption } from "../shared/ui/select/Select";

type Picker = { options: SelectOption[]; choose: (id: string) => void };
type Submenu = "layout" | "session" | "process";
export type TabMenuAnchor = { x: number; y: number; panel: LivePanel };
const positions = ["left", "right", "top", "bottom"] as const;
const labels = { left: "Left", right: "Right", top: "Top", bottom: "Bottom", center: "Group tabs" };

export function TabContextMenu({ anchor, name, group, onPreview, onPlace, onCloseTab, sessions, processes, settings, controls, dismiss }: {
  sessions: Picker; processes: Picker; settings?: () => void; controls?: () => void;
  anchor: TabMenuAnchor; name: string; group: boolean;
  onPreview: (edge?: Edge) => void; onPlace: (edge: Edge) => void;
  onCloseTab?: () => void; dismiss: () => void;
}) {
  const [expanded, setExpanded] = useState<Submenu>();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number>();
  function keepChoices() { window.clearTimeout(hideTimer.current); }
  function leaveChoices() {
    keepChoices();
    hideTimer.current = window.setTimeout(() => { setExpanded(undefined); onPreview(); }, 260);
  }
  const close = useRef(dismiss);
  close.current = dismiss;

  useLayoutEffect(() => {
    const menu = container.current!;
    const fit = () => {
      const box = menu.getBoundingClientRect();
      const list = choices.current?.getBoundingClientRect();
      const stacked = window.innerWidth <= 470;
      const reserve = stacked ? 0 : 252;
      const room = window.innerWidth - box.width - 8;
      const flip = anchor.x + reserve > room && anchor.x >= reserve + 8;
      const x = Math.max(8, Math.min(anchor.x, stacked ? window.innerWidth - Math.max(box.width, 246) - 8 : room - (flip ? 0 : reserve)));
      const y = Math.max(8, Math.min(anchor.y, window.innerHeight - box.height - 8));
      if (list && choices.current) {
        const below = window.innerHeight - y - box.height - 12;
        const offset = stacked ? (below >= list.height || below >= y ? box.height + 4 : -list.height - 4) : 0;
        choices.current.style.top = Math.max(8 - y, Math.min(offset, window.innerHeight - y - list.height - 8)) + "px";
      }
      menu.style.left = x + "px";
      menu.style.top = y + "px";
      if (list) menu.dataset.side = flip ? "left" : "right";
    };
    fit();
    if (!expanded) trigger.current?.focus({ preventScroll: true });
    const outside = (e: Event) => { if (!menu.contains(e.target as Node)) close.current(); };
    const hide = () => close.current();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      keepChoices();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
    };
  }, [anchor, expanded]);

  function show(kind: Submenu) {
    keepChoices(); onPreview(); setExpanded(kind);
  }
  function open() {
    show("layout");
    requestAnimationFrame(() => choices.current?.querySelector("button")?.focus());
  }
  function keyDown(event: KeyboardEvent) {
    const key = event.key;
    if (choices.current?.contains(event.target as Node) && expanded !== "layout" && key !== "Escape") return;
    if (!["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft", "Escape"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    const inside = choices.current?.contains(event.target as Node);
    if (key === "Escape") {
      dismiss();
      document.getElementById("live-tab-" + anchor.panel)?.focus();
    } else if (key === "ArrowLeft" && inside) {
      setExpanded(undefined);
      onPreview();
      trigger.current?.focus();
    } else if (key === "ArrowRight" && !inside) {
      const kind = (event.target as HTMLElement).dataset.picker;
      if (kind === "session" || kind === "process") show(kind);
      else if (event.target === trigger.current) open();
    }
    else {
      const list = (event.target as HTMLElement).closest('[role="menu"]')!;
      const items = Array.from(list.querySelectorAll<HTMLButtonElement>(":scope > button"));
      const index = items.indexOf(event.target as HTMLButtonElement);
      items[(index + (key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1) + items.length) % items.length]?.focus();
    }
  }
  return createPortal(<div className="dock-tab-menu" ref={container} onKeyDown={keyDown} onContextMenu={e => e.preventDefault()}>
    <div role="menu" aria-label={name} className={glassSurfaceClassName + " dock-tab-actions"}>
      <button ref={trigger} role="menuitem" aria-haspopup="menu" aria-expanded={expanded === "layout"} type="button"
        onPointerEnter={() => show("layout")} onClick={open}>
        <PanelsTopLeft size={15} />{translate("Open as")}<ChevronRight size={14} />
      </button>
      {(["session", "process"] as const).map(kind => <button key={kind} type="button" role="menuitem"
        data-picker={kind} aria-haspopup="listbox" aria-expanded={expanded === kind}
        onPointerEnter={() => show(kind)} onClick={() => show(kind)}>
        {kind === "session" ? <MessagesSquare size={15} /> : <Monitor size={15} />}
        {kind === "session" ? translate("Open session") : translate("Open process")}<ChevronRight size={14} />
      </button>)}
      {settings && <button type="button" role="menuitem" onPointerEnter={leaveChoices} onClick={settings}>
        <Settings size={15}/>{translate("Profile settings")}</button>}
      {controls && <button type="button" role="menuitem" onPointerEnter={leaveChoices} onClick={controls}>
        <SlidersHorizontal size={15}/>{translate("Process controls")}</button>}
      {onCloseTab && <button role="menuitem" type="button" onPointerEnter={leaveChoices}
        onClick={onCloseTab}><X size={15} />{translate("Close tab")}</button>}
    </div>
    {(expanded === "session" || expanded === "process") && <div key={expanded} ref={choices}
      className={glassSurfaceClassName + " dock-tab-choices dock-tab-search"} onPointerEnter={keepChoices}>
      <SearchableList label={expanded === "session" ? translate("Open session") : translate("Open process")}
        searchPlaceholder={expanded === "session" ? translate("Search sessions") : translate("Search profiles")}
        value="" options={(expanded === "session" ? sessions : processes).options}
        onChange={(expanded === "session" ? sessions : processes).choose} />
    </div>}
    {expanded === "layout" && <div ref={choices} role="menu" aria-label={translate("Open as")}
      className={glassSurfaceClassName + " dock-tab-choices"} onPointerEnter={keepChoices} onPointerLeave={() => onPreview()}>
      {([...positions, ...(group ? ["center" as const] : [])]).map(edge =>
        <button key={edge} type="button" role="menuitem" data-position={edge}
          onPointerEnter={() => onPreview(edge)} onFocus={() => onPreview(edge)} onClick={() => onPlace(edge)}>
          <span aria-hidden="true" className="dock-layout-icon"><i /><i /></span>
          {translate(labels[edge])}
        </button>)}
    </div>}
  </div>, document.body);
}
