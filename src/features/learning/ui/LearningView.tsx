import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "../../../components/Icon";
import { trackEvent } from "../../../lib/analytics";
import { translate } from "../../../shared/lib/i18n";
import { Trophy } from "lucide-react";
import { Button, Dialog, IconButton } from "../../../shared/ui";
import { useStore } from "../../../store";
import { LEVELS, levelStates, rankFor, type Level, type LevelState } from "../model/levels";
import { useLearning } from "../model/progress";
import { LevelArt } from "./LevelArt";
import "./learning.css";

function RankCard({ completed }: { completed: ReadonlySet<string> }) {
  const [showAchievements, setShowAchievements] = useState(false);
  const done = LEVELS.filter(level => completed.has(level.id)).length;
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
        <IconButton label={translate("Achievements")} size="small" appearance="plain" className="learn-trophy"
          aria-haspopup="dialog" aria-expanded={showAchievements} onClick={() => setShowAchievements(true)}>
          <Trophy size={17} aria-hidden="true" />
        </IconButton>
        <span className="learn-rank-count muted small">{translate("%1 of %2 levels", done, LEVELS.length)}</span>
      </div>
      <div className="learn-meter" role="progressbar" aria-label={translate("Progress to the next rank")}
        aria-valuemin={from} aria-valuemax={to} aria-valuenow={done}>
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="learn-rank-foot muted small">
        {next ? translate("Levels to “%2”: %1", to - done, next.title) : translate("Every level is complete")}
      </div>
      {showAchievements && (
        <Dialog title={translate("Achievements")} className="learn-achievements" onClose={() => setShowAchievements(false)}>
          <ul className="learn-awards">
            {LEVELS.map((level, index) => {
              const earned = completed.has(level.id);
              return (
                <li key={level.id} className={earned ? "is-earned" : undefined}>
                  <LevelArt illustration={level.illustration} tint={level.tint} />
                  <div>
                    <div className="learn-award-meta">
                      <span>{translate("Level %1", index + 1)}</span>
                      <span className="learn-award-state">
                        <Icon name={earned ? "checkmark.seal.fill" : "lock.fill"} size={13} />
                        {earned ? translate("Earned") : translate("Not earned yet")}
                      </span>
                    </div>
                    <h3>{level.badge}</h3>
                    <p>{level.badgeDescription}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </Dialog>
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

function useScrollEdges(content: string) {
  const scroller = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ more: false, scrolled: false });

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
  }, [content]);

  const edges = `${overflow.more ? " has-more" : ""}${overflow.scrolled ? " is-scrolled" : ""}`;
  return { scroller, edges, more: overflow.more };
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
  const { scroller, edges, more } = useScrollEdges(level.id);

  // Every level starts at the top of its description.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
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
      <div ref={scroller} className={`learn-level-scroll shared-scrollbarless${edges}`}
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
      {more && <span className="learn-scroll-cue" aria-hidden="true"><Icon name="chevron.down" size={14} /></span>}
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

export function LearningView({ onReadArticle }: { onReadArticle: (articleId: string) => void }) {
  const accountOwnerId = useStore((s) => s.accountOwnerId);
  const load = useLearning((s) => s.load);
  const completed = useLearning((s) => s.completed);
  const selectedLevelId = useLearning((s) => s.selectedLevelId);
  const selectLevel = useLearning((s) => s.selectLevel);
  useEffect(() => load(accountOwnerId), [load, accountOwnerId]);

  const states = levelStates(completed);
  const selectedIndex = Math.max(0, LEVELS.findIndex((level) => level.id === selectedLevelId));
  const level = LEVELS[selectedIndex];
  const { scroller: path, edges } = useScrollEdges(level.id);

  // Restoring a later level (or shrinking the window) must reveal it inside the list only.
  useLayoutEffect(() => {
    const list = path.current;
    const selected = list?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!list || !selected) return;
    const reveal = () => {
      const bounds = list.getBoundingClientRect();
      const item = selected.getBoundingClientRect();
      if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
      else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [path, selectedIndex]);

  return (
    <div className="learn-layout">
      <aside className="learn-tree" aria-label={translate("Levels")}>
        <RankCard completed={completed} />
        <div ref={path} className={`learn-path-scroll shared-scrollbarless${edges}`} tabIndex={0} aria-label={translate("Levels")}>
          <ol className="learn-path">
            {LEVELS.map((item, index) => (
              <LevelNode key={item.id} level={item} index={index} state={states[index]} selected={index === selectedIndex}
                onSelect={() => selectLevel(item.id)} />
            ))}
          </ol>
        </div>
      </aside>
      <LevelDetail level={level} index={selectedIndex} state={states[selectedIndex]} onReadTheory={() => onReadArticle(level.articleId)} />
    </div>
  );
}
