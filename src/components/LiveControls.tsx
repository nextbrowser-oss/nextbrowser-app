import { translate } from "../shared/lib/i18n";
import { useEffect, useRef, type ReactNode } from "react";
import { Popover } from "../shared/ui";

/** Context menu of the Processes tab; open while it has an anchor. */
export function LiveControls({ anchor, onClose, children }: {
  anchor: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
}) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!anchor) return;
    // A click in an embedded browser window never reaches this document; only
    // the lost window focus tells that the user left the menu.
    const blur = () => close.current();
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, [anchor]);

  return <Popover label={translate("Process controls")} open={!!anchor} anchorElement={anchor}
    onOpenChange={open => { if (!open) onClose(); }} side="bottom" align="start"
    className="live-controls-panel shared-scrollbarless" trigger={() => null}>
    {children}
  </Popover>;
}
