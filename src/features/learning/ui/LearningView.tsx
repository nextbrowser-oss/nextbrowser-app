import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "../../../components/Icon";
import { trackEvent } from "../../../lib/analytics";
import { translate } from "../../../shared/lib/i18n";
import { Button } from "../../../shared/ui";
import { useStore } from "../../../store";
import { LEVELS, levelStates, rankFor, type Level, type LevelState } from "../model/levels";
import { useLearning } from "../model/progress";
import { LevelArt } from "./LevelArt";
import "./learning.css";

function RankCard({ completed }: { completed: ReadonlySet<string> }) {
  const earned = LEVELS.filter((level) => completed.has(level.id));
  const done = earned.length;
  const { current, next } = rankFor(done);
  const from = next ? current.minLevels : 0;
  const to = next?.minLevels ?? LEVELS.length;
  const percent = Math.round(((done - from) / (to - from)) * 100);
  return (
    <div className="learn-rank claw-card">
      <div className="learn-rank-head">
        <span className="learn-rank-medal" aria-hidden="true"><Icon name="star.fill" size={18} /></span>
        <span className="learn-rank-copy">
          <span className="muted small">{translate("Your rank")}</span>
          <strong>{current.title}</strong>
        </span>
      </div>
      <div className="learn-meter" role="progressbar" aria-label={translate("Progress to the next rank")}
        aria-valuemin={from} aria-valuemax={to} aria-valuenow={done}>
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="learn-rank-foot muted small">
        <span>{next ? translate("Levels to “%2”: %1", to - done, next.title) : translate("Every level is complete")}</span>
        <span>{translate("%1 of %2 levels", done, LEVELS.length)}</span>
      </div>
      {earned.length > 0 && (
        <ul className="learn-badges" aria-label={translate("Badges")}>
          {earned.map((level) => (
            <li key={level.id} className="learn-badge" style={{ "--level-tint": level.tint } as CSSProperties}>
              <Icon name="checkmark.seal.fill" size={13} />{level.badge}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LevelNode({ level, index, state, selected, onSelect }: {
  level: Level;
  index: number;
  state: LevelState;
  selected: boolean;
  onSelect: () => void;
}) {
  const stateLabel = state === "complete" ? translate("Completed") : state === "locked" ? translate("Locked") : translate("Ready to play");
  return (
    <li className={`learn-node is-${state}${selected ? " is-selected" : ""}`} style={{ "--level-tint": level.tint } as CSSProperties}>
      <button type="button" className="learn-node-button" aria-current={selected ? "step" : undefined}
        aria-label={`${translate("Level %1", index + 1)}: ${level.title}. ${stateLabel}`} onClick={onSelect}>
        <span className="learn-node-orb" aria-hidden="true">
          <Icon name={state === "complete" ? "checkmark" : state === "locked" ? "lock.fill" : level.icon} size={state === "available" ? 20 : 16} strokeWidth={2.25} />
        </span>
        <span className="learn-node-copy">
          <span className="learn-node-kicker">{translate("Level %1", index + 1)}</span>
          <strong>{level.title}</strong>
          <span className="learn-node-summary">{level.summary}</span>
        </span>
        {state === "complete" && <span className="learn-node-done" aria-hidden="true"><Icon name="checkmark.seal.fill" size={14} /></span>}
      </button>
    </li>
  );
}

function LevelDetail({ level, index, state, onReadTheory }: {
  level: Level;
  index: number;
  state: LevelState;
  onReadTheory: () => void;
}) {
  const startPractice = useLearning((s) => s.startPractice);
  const celebrate = useLearning((s) => s.celebrate);
  const clearCelebration = useLearning((s) => s.clearCelebration);
  const scroller = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ more: false, scrolled: false });

  // Every level starts at the top of its description.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [level.id]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return undefined;
    const update = () => setOverflow({
      more: element.scrollHeight - element.clientHeight - element.scrollTop > 4,
      scrolled: element.scrollTop > 4,
    });
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [level.id]);

  const previous = LEVELS[index - 1];
  const play = () => {
    clearCelebration();
    trackEvent("learning_level_started", { level: level.id, replay: state === "complete" });
    startPractice(level.id);
  };

  return (
    <article className="learn-level claw-card" style={{ "--level-tint": level.tint } as CSSProperties} aria-labelledby="learn-level-title">
      {celebrate === level.id && (
        <div className="learn-celebration" role="status">
          <span className="learn-confetti" aria-hidden="true">{Array.from({ length: 14 }, (_, i) => <i key={i} />)}</span>
          <Icon name="checkmark.seal.fill" size={22} />
          <span><strong>{translate("Level complete!")}</strong> {translate("You earned the “%1” badge.", level.badge)}</span>
          <Button className="learn-celebration-close" aria-label={translate("Close")} onClick={clearCelebration}><Icon name="xmark" size={12} /></Button>
        </div>
      )}
      <div ref={scroller} className={`learn-level-scroll${overflow.more ? " has-more" : ""}${overflow.scrolled ? " is-scrolled" : ""}`}
        tabIndex={0} aria-label={translate("Level description")}>
        <LevelArt illustration={level.illustration} tint={level.tint} className="learn-level-art" />
        <div className="learn-level-kicker">
          <span>{translate("Level %1", index + 1)}</span>
          {state === "complete" && <span className="learn-state-chip is-complete"><Icon name="checkmark" size={11} />{translate("Completed")}</span>}
          {state === "locked" && <span className="learn-state-chip is-locked"><Icon name="lock.fill" size={11} />{translate("Locked")}</span>}
        </div>
        <h3 id="learn-level-title">{level.title}</h3>
        <p>{level.description}</p>

        <h4 className="learn-steps-title">{translate("Practice: repeat it in the app")}</h4>
        <ol className="learn-steps">
          {level.steps.map((step, stepIndex) => (
            <li key={step.id}>
              <span className="learn-step-num" aria-hidden="true">{stepIndex + 1}</span>
              <span>{step.title}</span>
            </li>
          ))}
        </ol>
        <p className="learn-reward">
          <Icon name="checkmark.seal.fill" size={16} />{translate("Reward: the “%1” badge", level.badge)}
        </p>
      </div>
      {overflow.more && <span className="learn-scroll-cue" aria-hidden="true"><Icon name="chevron.down" size={14} /></span>}
      <footer className="learn-level-actions">
        {state === "locked" ? (
          <Button className="learn-play" disabled>
            <Icon name="lock.fill" size={14} />{translate("Finish “%1” first", previous?.title ?? "")}
          </Button>
        ) : (
          <Button className="learn-play" onClick={play}>
            <Icon name="play.fill" size={14} />{state === "complete" ? translate("Play again") : translate("Start level")}
          </Button>
        )}
        <Button className="learn-theory" onClick={onReadTheory}>
          <Icon name="book.fill" size={14} />{translate("Read the theory")}
        </Button>
      </footer>
    </article>
  );
}

/**
 * Height for the level card: the whole column, but never past the bottom of the
 * window, so its buttons stay in sight wherever the page is scrolled.
 */
function useFittedHeight() {
  const frame = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return undefined;
    let raf = 0;
    const update = () => {
      raf = 0;
      const rect = element.getBoundingClientRect();
      if (!rect.height || getComputedStyle(element).position !== "absolute") {
        setHeight(undefined);
        return;
      }
      const top = Math.max(rect.top, STICKY_TOP);
      const fitted = Math.round(Math.min(rect.bottom, window.innerHeight - BOTTOM_GAP) - top);
      setHeight(Math.max(MIN_CARD_HEIGHT, fitted));
    };
    const schedule = () => { if (!raf) raf = window.requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    observer?.observe(element);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, []);
  return { frame, height };
}

const STICKY_TOP = 12;
const BOTTOM_GAP = 16;
const MIN_CARD_HEIGHT = 360;

export function LearningView({ onReadArticle }: { onReadArticle: (articleId: string) => void }) {
  const { frame, height } = useFittedHeight();
  const accountOwnerId = useStore((s) => s.accountOwnerId);
  const load = useLearning((s) => s.load);
  const completed = useLearning((s) => s.completed);
  const selectedLevelId = useLearning((s) => s.selectedLevelId);
  const selectLevel = useLearning((s) => s.selectLevel);
  useEffect(() => load(accountOwnerId), [load, accountOwnerId]);

  const states = levelStates(completed);
  const selectedIndex = Math.max(0, LEVELS.findIndex((level) => level.id === selectedLevelId));
  const level = LEVELS[selectedIndex];

  return (
    <div className="learn-layout">
      <aside className="learn-tree" aria-label={translate("Levels")}>
        <RankCard completed={completed} />
        <ol className="learn-path">
          {LEVELS.map((item, index) => (
            <LevelNode key={item.id} level={item} index={index} state={states[index]} selected={index === selectedIndex}
              onSelect={() => selectLevel(item.id)} />
          ))}
        </ol>
      </aside>
      <div className="learn-detail">
        <div ref={frame} className="learn-level-frame" style={height ? { "--level-card-height": `${height}px` } as CSSProperties : undefined}>
          <LevelDetail level={level} index={selectedIndex} state={states[selectedIndex]} onReadTheory={() => onReadArticle(level.articleId)} />
        </div>
      </div>
    </div>
  );
}
