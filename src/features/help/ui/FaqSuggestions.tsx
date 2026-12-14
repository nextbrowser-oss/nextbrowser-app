import { useEffect, useRef } from "react";
import { trackEvent } from "../../../lib/analytics";
import { translate } from "../../../shared/lib/i18n";
import { Glyph, IconButton, Tooltip } from "../../../shared/ui";
import { faqGroups, type FaqItem } from "../model/faq";
import "./help.css";

interface FaqSuggestionsProps {
  onAsk: (item: FaqItem) => void;
  onClose: () => void;
}

// Each edge of the row fades only while there are chips hidden past it.
function useEdgeFades() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const update = () => {
      const max = list.scrollWidth - list.clientWidth;
      list.toggleAttribute("data-fade-start", list.scrollLeft > 1);
      list.toggleAttribute("data-fade-end", list.scrollLeft < max - 1);
    };
    update();
    list.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(list);
    return () => {
      list.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, []);

  return ref;
}

export function FaqSuggestions({ onAsk, onClose }: FaqSuggestionsProps) {
  const listRef = useEdgeFades();
  const ask = (item: FaqItem) => {
    trackEvent("chat_faq_asked", { question: item.id });
    onAsk(item);
  };

  return (
    <div className="faq-suggestions" role="group" aria-label={translate("Frequently asked questions")}>
      <div ref={listRef} className="faq-suggestions-list">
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
