import { trackEvent } from "../../../lib/analytics";
import { translate } from "../../../shared/lib/i18n";
import { Glyph, IconButton, Tooltip } from "../../../shared/ui";
import { faqGroups, type FaqItem } from "../model/faq";
import "./help.css";

interface FaqSuggestionsProps {
  onAsk: (item: FaqItem) => void;
  onClose: () => void;
}

export function FaqSuggestions({ onAsk, onClose }: FaqSuggestionsProps) {
  const ask = (item: FaqItem) => {
    trackEvent("chat_faq_asked", { question: item.id });
    onAsk(item);
  };

  return (
    <div className="faq-suggestions" role="group" aria-label={translate("Frequently asked questions")}>
      <div className="faq-suggestions-list">
        {faqGroups().flatMap((group) => group.items).map((item) => (
          <Tooltip key={item.id} content={item.question}>
            <button type="button" className="faq-suggestion" onClick={() => ask(item)}>
              {item.question}
            </button>
          </Tooltip>
        ))}
      </div>
      <IconButton label={translate("Hide common questions")} appearance="plain" size="small" onClick={onClose}>
        <Glyph name="x" size={14} />
      </IconButton>
    </div>
  );
}
