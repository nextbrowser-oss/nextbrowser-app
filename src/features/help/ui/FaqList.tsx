import type { SyntheticEvent } from "react";
import { trackEvent } from "../../../lib/analytics";
import { Glyph } from "../../../shared/ui";
import type { FaqGroup, FaqItem } from "../model/faq";

function FaqEntry({ item }: { item: FaqItem }) {
  const trackOpen = (event: SyntheticEvent<HTMLDetailsElement>) => {
    if (event.currentTarget.open) trackEvent("help_faq_question_opened", { question: item.id });
  };

  return (
    <details className="faq-item" data-faq={item.id} onToggle={trackOpen}>
      <summary>
        <span>{item.question}</span>
        <span className="faq-chevron"><Glyph name="chevron-right" size={14} /></span>
      </summary>
      <p>{item.answer}</p>
    </details>
  );
}

export function FaqList({ groups }: { groups: FaqGroup[] }) {
  return (
    <>
      {groups.map((group) => (
        <section key={group.id} className="faq-group" aria-labelledby={`faq-group-${group.id}`}>
          <h3 id={`faq-group-${group.id}`}>{group.title}</h3>
          <div className="faq-list claw-card">
            {group.items.map((item) => <FaqEntry key={item.id} item={item} />)}
          </div>
        </section>
      ))}
    </>
  );
}
