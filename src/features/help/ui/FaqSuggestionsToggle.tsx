import { translate } from "../../../shared/lib/i18n";
import { Glyph, IconButton } from "../../../shared/ui";

interface FaqSuggestionsToggleProps {
  open: boolean;
  onToggle: () => void;
}

export function FaqSuggestionsToggle({ open, onToggle }: FaqSuggestionsToggleProps) {
  return (
    <IconButton
      label={open ? translate("Hide common questions") : translate("Show common questions")}
      aria-pressed={open}
      appearance="embedded"
      size="small"
      onClick={onToggle}
    >
      <Glyph name="help" size={15} />
    </IconButton>
  );
}
