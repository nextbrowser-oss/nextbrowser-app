import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const block = (selector: RegExp) => css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

const pageRule = block(/\.tab-content > :not\(\.chat-live-workspace, \.main-view-anchor\),\s*\.live-sessions-overview/);
const panelRule = block(/\.chat-live-workspace:not\(\[hidden\]\),\s*\.persistent-tab-panel:not\(\.is-hidden\)/);

describe("page change transition", () => {
  it("fades and lifts pages, including the Processes overview", () => {
    expect(pageRule).toContain("animation: page-enter var(--motion-page) var(--motion-page-ease) backwards;");
  });

  it("only fades Chat and Processes, whose layout places the native browser window", () => {
    expect(panelRule).toContain("animation: page-fade var(--motion-page) var(--motion-page-ease) backwards;");
    expect(css).toMatch(/@keyframes page-fade \{\s*from \{ opacity: 0; \}\s*\}/);
  });

  it("leaves no transform behind that would trap fixed dialogs inside a page", () => {
    expect(css).toMatch(/@keyframes page-enter \{\s*from \{ opacity: 0; transform: translateY\(4px\); filter: blur\(2px\); \}\s*\}/);
    expect(`${pageRule} ${panelRule}`).not.toMatch(/\b(both|forwards)\b/);
  });

  it("turns every page transition off when the system asks for reduced motion", () => {
    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*(\.tab-content > :not[^{]+)\{ animation: none; \}/)?.[1] ?? "";
    for (const selector of [".live-sessions-overview", ".chat-live-workspace:not([hidden])", ".persistent-tab-panel:not(.is-hidden)"]) {
      expect(reduced).toContain(selector);
    }
  });
});
