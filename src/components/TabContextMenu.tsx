import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, PanelsTopLeft, X } from "lucide-react";
import type { Edge, LivePanel } from "../lib/liveDock";
import { translate } from "../shared/lib/i18n";
import { glassSurfaceClassName } from "../shared/ui";

export type TabMenuAnchor = { x: number; y: number; panel: LivePanel };
const positions = ["left", "right", "top", "bottom"] as const;
const labels = { left: "Left", right: "Right", top: "Top", bottom: "Bottom", center: "Group tabs" };

export function TabContextMenu({ anchor, name, group, onPreview, onPlace, onCloseTab, dismiss }: {
  anchor: TabMenuAnchor; name: string; group: boolean;
  onPreview: (edge?: Edge) => void; onPlace: (edge: Edge) => void;
  onCloseTab?: () => void; dismiss: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number>();
  function keepChoices() { window.clearTimeout(hideTimer.current); }
  function leaveChoices() {
    keepChoices();
    hideTimer.current = window.setTimeout(() => { setExpanded(false); onPreview(); }, 260);
  }
  const close = useRef(dismiss);
  close.current = dismiss;

  useLayoutEffect(() => {
    const menu = container.current!;
    const fit = () => {
      const box = menu.getBoundingClientRect();
      const list = choices.current?.getBoundingClientRect();
      const room = window.innerWidth - box.width - 8;
      const flip = list && anchor.x + list.width + 8 > room && anchor.x >= list.width + 14;
      const x = Math.max(8, Math.min(anchor.x, room - (list && !flip ? list.width + 6 : 0)));
      const y = Math.max(8, Math.min(anchor.y, window.innerHeight - Math.max(box.height, list?.height ?? 0) - 8));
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

  function open() {
    setExpanded(true);
    requestAnimationFrame(() => choices.current?.querySelector("button")?.focus());
  }
  function keyDown(event: KeyboardEvent) {
    const key = event.key;
    if (!["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft", "Escape"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    const inside = choices.current?.contains(event.target as Node);
    if (key === "Escape") {
      dismiss();
      document.getElementById("live-tab-" + anchor.panel)?.focus();
    } else if (key === "ArrowLeft" && inside) {
      setExpanded(false);
      onPreview();
      trigger.current?.focus();
    } else if (key === "ArrowRight" && !inside) open();
    else {
      const list = (event.target as HTMLElement).closest('[role="menu"]')!;
      const items = Array.from(list.querySelectorAll<HTMLButtonElement>(":scope > button"));
      const index = items.indexOf(event.target as HTMLButtonElement);
      items[(index + (key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1) + items.length) % items.length]?.focus();
    }
  }
  return createPortal(<div className="dock-tab-menu" ref={container} onKeyDown={keyDown} onContextMenu={e => e.preventDefault()}>
    <div role="menu" aria-label={name} className={glassSurfaceClassName + " dock-tab-actions"}>
      <button ref={trigger} role="menuitem" aria-haspopup="menu" aria-expanded={expanded} type="button"
        onPointerEnter={() => { keepChoices(); setExpanded(true); }} onClick={open}>
        <PanelsTopLeft size={15} />{translate("Open as")}<ChevronRight size={14} />
      </button>
      {onCloseTab && <button role="menuitem" type="button" onPointerEnter={leaveChoices}
        onClick={onCloseTab}><X size={15} />{translate("Close tab")}</button>}
    </div>
    {expanded && <div ref={choices} role="menu" aria-label={translate("Open as")}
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
