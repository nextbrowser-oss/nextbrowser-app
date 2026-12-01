import { useCallback, useEffect, useRef, useState } from "react";
import { BrandLogo } from "./BrandLogo";
import { Icon } from "./Icon";
import { invoke } from "../electronBridge";
import { RailPopover } from "./RailPopover";
import { useStore } from "../store";

interface AppEntry { id: string; group: string; label: string }

export function WorkspaceAppsNavigation({ owner }: { owner: string }) {
  const [items, setItems] = useState<AppEntry[]>([]);
  const [open, setOpen] = useState(false);
  const seq = useRef(0);
  const wantsOpen = useRef(false);
  const refresh = useCallback(async () => {
    const request = ++seq.current;
    const result = await invoke<AppEntry[]>("workspace_apps_list", { owner }).catch(() => []);
    if (request !== seq.current) return;
    if (!result.length) wantsOpen.current = false;
    setItems(result);
    setOpen(result.length > 0 && wantsOpen.current);
  }, [owner]);
  useEffect(() => {
    if (!window.nextbrowser) return;
    void refresh();
    const stop = window.nextbrowser.on("workspace-apps:changed", refresh);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => { seq.current++; stop(); window.removeEventListener("focus", refresh); clearInterval(timer); };
  }, [refresh]);
  function changeOpen(next: boolean) {
    wantsOpen.current = next;
    if (next) void refresh();
    else setOpen(false);
  }
  if (!items.length) return null;

  const groups = [...new Set(items.map(item => item.group))];
  return <RailPopover label={groups.join(", ")} open={open} onOpenChange={changeOpen}
    className="workspace-app-folder"
    trigger={props => <button {...props} className={"sidebar-destination" + (open ? " active" : "")}
      aria-label={groups.join(", ")}><BrandLogo size={24} /></button>}>
    {groups.map(group => <section key={group} aria-label={group}>
      <strong><Icon name="folder" size={14} />{group}</strong>
      {items.filter(item => item.group === group).map(item => <button key={item.id} onClick={() => {
        changeOpen(false);
        useStore.getState().setTab("mini-apps", { owner: "account/" + owner, id: item.id });
      }}><Icon name="square.grid.2x2" size={15} />{item.label}</button>)}
    </section>)}
  </RailPopover>;
}
