import { useState } from "react";
import { RailPopover } from "../../../components/RailPopover";
import { trackEvent } from "../../../lib/analytics";
import { translate } from "../../../shared/lib/i18n";
import { Glyph, type GlyphName } from "../../../shared/ui";

interface HelpAction {
  id: string;
  label: string;
  glyph: GlyphName;
  run: () => void;
}

interface HelpMenuProps {
  onOpenFaq: () => void;
  onReplayTour: () => void;
  onFeedback?: () => void;
}

export function HelpMenu({ onOpenFaq, onReplayTour, onFeedback }: HelpMenuProps) {
  const [open, setOpen] = useState(false);

  const actions: HelpAction[] = [
    { id: "faq", label: translate("Frequently asked questions"), glyph: "help", run: onOpenFaq },
    { id: "tour", label: translate("Replay tour"), glyph: "play-circle", run: onReplayTour },
    ...(onFeedback ? [{ id: "feedback", label: translate("Send feedback"), glyph: "message" as const, run: onFeedback }] : []),
  ];

  const select = (action: HelpAction) => {
    setOpen(false);
    trackEvent("help_menu_selected", { action: action.id });
    action.run();
  };

  return (
    <RailPopover
      label={translate("Help")}
      open={open}
      onOpenChange={setOpen}
      className="sidebar-help"
      trigger={(props) => (
        <button
          {...props}
          type="button"
          className={"sidebar-settings-button is-compact" + (open ? " active" : "")}
          aria-label={translate("Open Help")}
        >
          <Glyph name="help" />
        </button>
      )}
    >
      <div className="rail-popover-heading">{translate("Help")}</div>
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          className="sidebar-destination"
          data-help-action={action.id}
          onClick={() => select(action)}
        >
          <Glyph name={action.glyph} />
          <span className="sidebar-destination-label">{action.label}</span>
        </button>
      ))}
    </RailPopover>
  );
}
