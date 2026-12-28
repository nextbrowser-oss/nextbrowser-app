import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../../components/Icon";
import { trackEvent } from "../../../lib/analytics";
import { translate } from "../../../shared/lib/i18n";
import { Button } from "../../../shared/ui";
import { useStore } from "../../../store";
import { LEVELS, levelStates, stepTargets, type PracticeContext } from "../model/levels";
import { useLearning } from "../model/progress";
import { CourseComplete } from "./CourseComplete";
import "./learning.css";

const CHECK_INTERVAL_MS = 250;
/** How long a finished step stays ticked before the next one appears. */
const STEP_DONE_MS = 700;

/** The first match that is actually on screen. */
export function findVisible(selector: string, root: ParentNode = document): Element | null {
  for (const element of root.querySelectorAll(selector)) {
    if (element.getClientRects().length > 0) return element;
  }
  return null;
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
  /** Something else, such as a setup window, is open on top of the control. */
  covered: boolean;
}

const sameBox = (a?: Box, b?: Box) => !!a && !!b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height && a.covered === b.covered;

/** Where a control is, or nothing when it is scrolled out of the window. */
function locate(element: Element): Box | undefined {
  const rect = element.getBoundingClientRect();
  const box = { top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width), height: Math.round(rect.height), covered: false };
  if (!document.elementFromPoint) return box;
  const onTop = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  if (!onTop) return undefined;
  return { ...box, covered: !element.contains(onTop) && !onTop.contains(element) && !onTop.closest(".learn-coach") };
}

/** Walks the user through the selected level in the real interface. */
export function PracticeCoach() {
  const practice = useLearning((s) => s.practice);
  const advance = useLearning((s) => s.advancePractice);
  const stop = useLearning((s) => s.stopPractice);
  const startPractice = useLearning((s) => s.startPractice);
  const completed = useLearning((s) => s.completed);
  const setTab = useStore((s) => s.setTab);
  const [target, setTarget] = useState<Box>();
  const [stepDone, setStepDone] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const doneTimer = useRef<number>();

  const level = practice ? LEVELS.find((item) => item.id === practice.levelId) : undefined;
  const step = level && practice && !practice.finished ? level.steps[practice.stepIndex] : undefined;

  useEffect(() => {
    setStepDone(false);
  }, [practice?.levelId, practice?.stepIndex]);

  useEffect(() => () => window.clearTimeout(doneTimer.current), []);

  // Before the first check, so a section left open by the last level doesn't count as a step.
  const atStart = practice?.stepIndex === 0 && !practice.finished;
  useEffect(() => {
    if (atStart) level?.open?.(useStore.getState());
  }, [level, atStart]);

  useEffect(() => {
    if (!step || !level || !practice) {
      setTarget(undefined);
      return undefined;
    }
    let done = false;
    let started = false;
    const tick = () => {
      const selectors = step.area ? [step.area] : stepTargets(step).map((target) => `[data-learn="${target}"]`);
      const element = selectors.map((selector) => findVisible(selector)).find(Boolean);
      const next = element ? locate(element) : undefined;
      setTarget((current) => (sameBox(current, next) ? current : next));
      if (done) return;
      const context: PracticeContext = { state: useStore.getState(), find: (selector) => findVisible(selector) };
      // A step that is already taken care of is passed over without a tick.
      if (!started && step.skip?.(context)) {
        done = true;
        advance();
        return;
      }
      started = true;
      let passed = false;
      try { passed = step.check(context); } catch { passed = false; }
      if (!passed) return;
      done = true;
      setStepDone(true);
      trackEvent("learning_step_completed", { level: level.id, step: step.id });
      if (practice.stepIndex === level.steps.length - 1) trackEvent("learning_level_completed", { level: level.id });
      doneTimer.current = window.setTimeout(() => advance(), STEP_DONE_MS);
    };
    tick();
    const timer = window.setInterval(tick, CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [step, level, practice, advance]);

  if (!practice || !level) return null;
  if (practice.courseFinished) return <CourseComplete onClose={stop} />;

  const levelIndex = LEVELS.indexOf(level);
  const states = levelStates(completed);
  const nextLevel = LEVELS[levelIndex + 1];
  const nextOpen = nextLevel && states[levelIndex + 1] !== "locked";
  const exit = () => {
    if (!practice.finished) trackEvent("learning_level_left", { level: level.id, step: step?.id ?? "" });
    stop();
  };
  const backToGuide = () => {
    stop();
    setTab("guide");
  };

  // Keep the card out of the way of the control it points at.
  const atBottom = !!target && !step?.area && target.top + target.height > window.innerHeight - 320;
  const underRight = atBottom && target.left + target.width > window.innerWidth - 420;
  const underLeft = atBottom && target.left < 480;
  const cardOnLeft = underRight && !underLeft;
  // A wide control, such as the message field, reaches under both corners: the card goes above it.
  const cardBottom = underRight && underLeft ? window.innerHeight - target.top + 24 : undefined;

  return createPortal(
    <div className="learn-coach-layer" style={{ "--level-tint": level.tint } as CSSProperties}>
      {target && !target.covered && step && !stepDone && (
        <>
          {/* Only a shade: clicks outside the lit control still work. */}
          <span className={`learn-shade${step.area ? " is-window" : ""}`} aria-hidden="true"
            style={{ top: target.top - 6, left: target.left - 6, width: target.width + 12, height: target.height + 12 }} />
          <span className="learn-spotlight" aria-hidden="true"
            style={{ top: target.top - 6, left: target.left - 6, width: target.width + 12, height: target.height + 12 }} />
          {!step.area && <span className={`learn-spotlight-tag${target.left < 120 ? " is-beside" : ""}`} aria-hidden="true"
            style={target.left < 120
              // Controls in the left bar get the label beside them, clear of their neighbours.
              ? { top: target.top + target.height / 2 - 13, left: target.left + target.width + 16 }
              : target.top > 60
                ? { top: target.top - 36, left: Math.max(8, Math.min(window.innerWidth - 160, target.left)) }
                : { top: target.top + target.height + 12, left: Math.max(8, Math.min(window.innerWidth - 160, target.left)) }}>
            <Icon name="cursorarrow" size={12} />{translate("Click here")}
          </span>}
        </>
      )}
      <div ref={card} className={`learn-coach${cardOnLeft ? " is-left" : ""}${practice.finished ? " is-finished" : ""}`}
        style={cardBottom ? { bottom: cardBottom } : undefined}
        role="dialog" aria-modal="false" aria-labelledby="learn-coach-title">
        {practice.finished ? (
          <>
            <span className="learn-confetti" aria-hidden="true">{Array.from({ length: 18 }, (_, i) => <i key={i} />)}</span>
            <div className="learn-coach-trophy" aria-hidden="true"><Icon name="checkmark.seal.fill" size={30} /></div>
            <h3 id="learn-coach-title">{translate("Level complete!")}</h3>
            <p className="learn-coach-reward">
              <span className="learn-badge-chip"><Icon name="checkmark.seal.fill" size={11} />{level.badge}</span>
            </p>
            <p className="muted small">{level.outcome}</p>
            <div className="learn-coach-actions">
              {nextOpen && (
                <Button className="learn-play" onClick={() => startPractice(nextLevel.id)}>
                  <Icon name="play.fill" size={12} />{translate("Next level: %1", nextLevel.title)}
                </Button>
              )}
              <Button className="learn-coach-secondary" onClick={backToGuide}>{translate("Back to the Guide")}</Button>
            </div>
          </>
        ) : step ? (
          <>
            <div className="learn-coach-head">
              <span className="learn-coach-level">{translate("Level %1", levelIndex + 1)} · {level.title}</span>
              <button type="button" className="learn-coach-close" aria-label={translate("Leave the level")} onClick={exit}>
                <Icon name="xmark" size={13} />
              </button>
            </div>
            <ol className="learn-coach-progress" aria-label={translate("Step %1 of %2", practice.stepIndex + 1, level.steps.length)}>
              {level.steps.map((item, index) => (
                <li key={item.id} className={index < practice.stepIndex || (index === practice.stepIndex && stepDone) ? "is-done" : index === practice.stepIndex ? "is-current" : ""} />
              ))}
            </ol>
            <span className="muted small">{translate("Step %1 of %2", practice.stepIndex + 1, level.steps.length)}</span>
            <h3 id="learn-coach-title" className={stepDone ? "is-done" : undefined}>
              {stepDone && <Icon name="checkmark.circle.fill" size={18} />}{step.title}
            </h3>
            <p className="learn-coach-hint" role="status"><Icon name="info.circle.fill" size={13} />{step.hint}</p>
            {target?.covered && !step.area && !stepDone && (
              <p className="muted small learn-coach-missing">{translate("Another window covers the control. Finish with it or close it to go on.")}</p>
            )}
            {stepTargets(step).length > 0 && !target && !stepDone && (
              <p className="muted small learn-coach-missing">{translate("The highlighted control is not on screen yet. Follow the hint to get there.")}</p>
            )}
          </>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
