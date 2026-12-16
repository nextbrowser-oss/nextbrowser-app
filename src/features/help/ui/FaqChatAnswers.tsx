import { Fragment } from "react";
import { translate } from "../../../shared/lib/i18n";
import type { FaqItem } from "../model/faq";
import "./help.css";

export function FaqChatAnswers({ items }: { items: FaqItem[] }) {
  return (
    <>
      {items.map((item, index) => (
        <Fragment key={`${item.id}-${index}`}>
          <div className="msg-user-wrap">
            <div className="msg-user-inner">
              <div className="msg-user-bubble">{item.question}</div>
            </div>
          </div>
          <div className="msg-assistant-wrap" data-faq-answer={item.id}>
            <div className="assistant-bubble">
              <div className="msg-meta">
                <span className="status-badge faq-answer-badge">{translate("From Help")}</span>
              </div>
              <div className="msg-body">
                <p>{item.answer}</p>
              </div>
            </div>
          </div>
        </Fragment>
      ))}
    </>
  );
}
