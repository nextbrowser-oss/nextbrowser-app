import type { ComponentProps } from "react";
import { Popover } from "../shared/ui";

type RailPopoverProps = Omit<ComponentProps<typeof Popover>, "openOnHover" | "side" | "align">;

export function RailPopover({ className = "", ...props }: RailPopoverProps) {
  return <Popover {...props} openOnHover side="right" align="start"
    className={`rail-navigation-popover shared-scrollbarless ${className}`} />;
}
