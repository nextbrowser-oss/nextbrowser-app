import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { trackEvent } from "../../../lib/analytics";
import { translate } from "../../../shared/lib/i18n";
import { Glyph, IconButton, Tooltip } from "../../../shared/ui";
import { faqGroups, suggestedQuestions, type FaqItem } from "../model/faq";
import { FaqSearch } from "./FaqSearch";
import "./help.css";

interface FaqSuggestionsProps {
  onAsk: (item: FaqItem) => void;
  onClose: () => void;
}

export function FaqSuggestions({ onAsk, onClose }: FaqSuggestionsProps) {
  const [query, setQuery] = useState<string | null>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const term = query?.trim() ?? "";
  const items = suggestedQuestions(faqGroups(), term);

  useLayoutEffect(() => {
    const list = listRef.current;
    const track = trackRef.current;
    if (!list || !track) return;
    const updateEdges = () => {
      const left = list.scrollLeft;
      const right = list.scrollWidth - list.clientWidth - left;
      list.style.setProperty("--fade-left", `${Math.min(24, Math.max(0, left))}px`);
      list.style.setProperty("--fade-right", `${Math.min(24, Math.max(0, right))}px`);
    };
    updateEdges();
    const observer = new ResizeObserver(updateEdges);
    observer.observe(list);
    observer.observe(track);
    list.addEventListener("scroll", updateEdges, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", updateEdges);
    };
  }, []);

  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollLeft = 0;
  }, [term]);

  const ask = (item: FaqItem) => {
    trackEvent("chat_faq_asked", { question: item.id });
    onAsk(item);
  };

  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query) setQuery("");
      else {
        setQuery(null);
        searchButton.current?.focus();
      }
    } else if (event.key === "Enter" && term && items.length > 0) {
      event.preventDefault();
      ask(items[0]);
    }
  };

  return (
    <div className="faq-suggestions" role="group" aria-label={translate("Frequently asked questions")}>
      <IconButton
        ref={searchButton}
        label={translate("Search questions")}
        aria-expanded={query !== null}
        appearance="plain"
        size="small"
        onClick={() => setQuery(query === null ? "" : null)}
      >
        <Glyph name="search" size={17} />
      </IconButton>
      {query !== null && <FaqSearch query={query} onChange={setQuery} onKeyDown={handleSearchKey} />}
      <div className="faq-suggestions-list" ref={listRef}>
        <div className="faq-suggestions-track" ref={trackRef}>
          {items.map((item) => (
            <Tooltip key={item.id} content={item.question}>
              <button type="button" className="faq-suggestion" onClick={() => ask(item)}>
                {item.question}
              </button>
            </Tooltip>
          ))}
        </div>
        {items.length === 0 && (
          <div className="faq-suggestions-empty" role="status">{translate("No answers match “%1”.", term)}</div>
        )}
      </div>
      <IconButton label={translate("Hide common questions")} appearance="plain" size="small" onClick={onClose}>
        <Glyph name="x" size={14} />
      </IconButton>
    </div>
  );
}
