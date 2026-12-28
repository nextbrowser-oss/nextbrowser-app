import { type CSSProperties } from "react";
import { Icon } from "../../../components/Icon";
import { trackEvent } from "../../../lib/analytics";
import { openGuideChatDraft } from "../../../lib/guideDraft";
import { FIRST_TASK_EXAMPLE } from "../../../lib/onboarding";
import { translate } from "../../../shared/lib/i18n";
import { Button } from "../../../shared/ui";
import { Dialog } from "../../../shared/ui/dialog";
import { useStore } from "../../../store";
import { LEVELS } from "../model/levels";
import "./learning.css";

/** Shown once, when the last open level is done: the whole path is behind, a real task is next. */
export function CourseComplete({ onClose }: { onClose: () => void }) {
  const setTab = useStore((s) => s.setTab);
  const setTerminalChat = useStore((s) => s.setTerminalChat);

  const startFirstTask = () => {
    trackEvent("learning_first_task_opened");
    onClose();
    // A message the user has already begun is worth more than the example.
    const unsent = document.querySelector<HTMLTextAreaElement>('[data-learn="composer"]')?.value.trim();
    if (unsent) {
      setTab("chat");
      return;
    }
    openGuideChatDraft(localStorage, FIRST_TASK_EXAMPLE, {
      setTerminalChat,
      setTab,
      dispatch: (value) => window.dispatchEvent(new CustomEvent("nextbrowser:guide-draft", { detail: value })),
    });
  };

  return (
    <Dialog title={translate("Learning complete!")} closeLabel={translate("Close")} className="learn-course-dialog" onClose={onClose}>
      <div className="learn-course">
        <span className="learn-confetti" aria-hidden="true">{Array.from({ length: 18 }, (_, i) => <i key={i} />)}</span>
        <div className="learn-coach-trophy" aria-hidden="true"><Icon name="checkmark.seal.fill" size={30} /></div>
        <p className="learn-course-lead">{translate("You know your way around Nextbrowser. Now give the agent a real task.")}</p>
        <ul className="learn-badges" aria-label={translate("Badges")}>
          {LEVELS.map((level) => (
            <li key={level.id} className="learn-badge" style={{ "--level-tint": level.tint } as CSSProperties}>
              <Icon name="checkmark.seal.fill" size={13} />{level.badge}
            </li>
          ))}
        </ul>
        <div className="learn-coach-actions">
          <Button className="learn-play" data-autofocus onClick={startFirstTask}>
            <Icon name="play.fill" size={12} />{translate("Start your first task")}
          </Button>
          <Button onClick={() => { onClose(); setTab("guide"); }}>{translate("Back to the Guide")}</Button>
        </div>
        <p className="muted small">{translate("The chat opens with a task ready. Nothing is sent until you press Send.")}</p>
      </div>
    </Dialog>
  );
}
