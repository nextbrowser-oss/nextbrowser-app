import { useState, type KeyboardEvent } from "react";
import { translate } from "../../../shared/lib/i18n";
import { useExitAnimation } from "../../../shared/lib/motion";
import { Button, Glyph, IconButton } from "../../../shared/ui";
import { faqGroups, filterFaq } from "../model/faq";
import { FaqList } from "./FaqList";
import "./help.css";

interface FaqPanelProps {
  onClose: () => void;
  onOpenGuide: () => void;
  onFeedback?: () => void;
}

export function FaqPanel({ onClose, onOpenGuide, onFeedback }: FaqPanelProps) {
  const [query, setQuery] = useState("");
  const { exiting, exit, onAnimationEnd } = useExitAnimation(onClose);
  const groups = filterFaq(faqGroups(), query);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (query) setQuery("");
    else exit();
  };

  const openGuide = () => {
    onOpenGuide();
    exit();
  };

  return (
    <aside
      className="faq-panel"
      data-exiting={exiting}
      aria-labelledby="faq-panel-title"
      onKeyDown={handleKeyDown}
      onAnimationEnd={onAnimationEnd}
    >
      <header className="faq-panel-header">
        <h2 id="faq-panel-title">{translate("Frequently asked questions")}</h2>
        <IconButton appearance="plain" size="small" label={translate("Close")} onClick={exit}>
          <Glyph name="x" size={16} />
        </IconButton>
      </header>

      <label className="faq-panel-search">
        <Glyph name="search" size={14} />
        <input
          type="search"
          autoFocus
          value={query}
          placeholder={translate("Search questions")}
          aria-label={translate("Search questions")}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>

      <div className="faq-panel-body">
        {groups.length > 0
          ? <FaqList groups={groups} />
          : <p className="faq-panel-empty" role="status">{translate("No answers match “%1”.", query.trim())}</p>}
      </div>

      <footer className="faq-panel-footer">
        <span>{translate("Didn’t find an answer?")}</span>
        <div className="faq-panel-actions">
          <Button onClick={openGuide}>{translate("Open Guide")}</Button>
          {onFeedback && <Button onClick={onFeedback}>{translate("Send feedback")}</Button>}
        </div>
      </footer>
    </aside>
  );
}
