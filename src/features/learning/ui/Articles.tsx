import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { Icon } from "../../../components/Icon";
import { trackEvent } from "../../../lib/analytics";
import { translate } from "../../../shared/lib/i18n";
import { Button } from "../../../shared/ui";
import { ARTICLES, type Article } from "../model/articles";
import { LEVELS } from "../model/levels";
import "./learning.css";

export function ArticleList({ onOpen }: { onOpen: (articleId: string) => void }) {
  return (
    <section className="guide-articles" aria-labelledby="guide-articles-title">
      <h3 className="guide-section-title" id="guide-articles-title">
        <Icon name="book.fill" size={20} />{translate("Theory")}
      </h3>
      <p className="muted">{translate("Short articles with screenshots. Read one, then practise it in Learning mode.")}</p>
      <div className="article-grid">
        {ARTICLES.map((article) => (
          <button key={article.id} type="button" className="article-card claw-card" data-article={article.id}
            style={{ "--article-tint": article.tint } as CSSProperties}
            aria-label={`${translate("Read")}: ${article.title}`} onClick={() => onOpen(article.id)}>
            <span className="article-card-cover">
              <img src={article.cover.src} alt="" loading="lazy" />
            </span>
            <span className="article-card-body">
              <span className="article-card-kicker">
                <Icon name={article.icon} size={12} />{translate("%1 min read", article.minutes)}
              </span>
              <strong>{article.title}</strong>
              <span className="muted small">{article.lead}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function ArticleReader({ article, onBack, onOpen, onPractice }: {
  article: Article;
  onBack: () => void;
  onOpen: (articleId: string) => void;
  onPractice: (levelId: string) => void;
}) {
  const top = useRef<HTMLElement>(null);
  const level = LEVELS.find((item) => item.articleId === article.id);
  const index = ARTICLES.indexOf(article);
  const next = ARTICLES[index + 1];

  useLayoutEffect(() => {
    top.current?.scrollIntoView({ block: "start" });
    trackEvent("learning_article_opened", { article: article.id });
  }, [article.id]);

  return (
    <article ref={top} className="article-reader" style={{ "--article-tint": article.tint } as CSSProperties} aria-labelledby="article-title">
      <Button className="article-back" onClick={onBack}><Icon name="chevron.left" size={13} />{translate("All articles")}</Button>
      <header className="article-header">
        <span className="article-card-kicker"><Icon name={article.icon} size={13} />{translate("%1 min read", article.minutes)}</span>
        <h2 id="article-title">{article.title}</h2>
        <p className="article-lead">{article.lead}</p>
      </header>
      <figure className="article-figure is-cover">
        <img src={article.cover.src} alt={article.cover.alt} />
        <figcaption>{article.cover.alt} · {translate("Screenshot with demo data")}</figcaption>
      </figure>
      {article.sections.map((section) => (
        <section key={section.heading} className="article-section">
          <h3>{section.heading}</h3>
          {section.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
          {section.image && section.image.src !== article.cover.src && (
            <figure className="article-figure">
              <img src={section.image.src} alt={section.image.alt} loading="lazy" />
              <figcaption>{section.image.alt} · {translate("Screenshot with demo data")}</figcaption>
            </figure>
          )}
        </section>
      ))}
      <footer className="article-footer">
        {level && (
          <div className="article-practice claw-card">
            <span className="article-practice-icon" aria-hidden="true"><Icon name="play.fill" size={16} /></span>
            <span>
              <strong>{translate("Practise it")}</strong>
              <span className="muted small">{translate("Level “%1” walks you through it in the app. +%2 XP.", level.title, level.xp)}</span>
            </span>
            <Button className="learn-play" onClick={() => onPractice(level.id)}>{translate("Go to the level")}</Button>
          </div>
        )}
        {next && (
          <button type="button" className="article-next" onClick={() => onOpen(next.id)}>
            <span className="muted small">{translate("Next article")}</span>
            <strong>{next.title}</strong>
            <Icon name="chevron.right" size={14} />
          </button>
        )}
      </footer>
    </article>
  );
}
