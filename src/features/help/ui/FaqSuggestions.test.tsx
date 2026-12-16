// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FaqSuggestions } from "./FaqSuggestions";

vi.mock("../../../lib/analytics", () => ({ trackEvent: vi.fn() }));

let resize: () => void;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FAQ suggestions", () => {
  it("fades only the edges with more questions, including after a resize", () => {
    const { container } = render(<FaqSuggestions onAsk={vi.fn()} onClose={vi.fn()} />);
    const list = container.querySelector<HTMLElement>(".faq-suggestions-list")!;
    const fades = () => ["--fade-left", "--fade-right"].map((name) => list.style.getPropertyValue(name));
    let width = 400;
    Object.defineProperties(list, { clientWidth: { get: () => width }, scrollWidth: { value: 800 } });
    resize();
    expect(fades()).toEqual(["0px", "24px"]);
    fireEvent.scroll(list, { target: { scrollLeft: 8 } });
    expect(fades()).toEqual(["8px", "24px"]);
    fireEvent.scroll(list, { target: { scrollLeft: 400 } });
    expect(fades()).toEqual(["24px", "0px"]);
    list.scrollLeft = 0;
    width = 800;
    resize();
    expect(fades()).toEqual(["0px", "0px"]);
  });

  it("filters as you type and opens a question match ahead of answer-only matches", () => {
    const onAsk = vi.fn();
    const { container } = render(<FaqSuggestions onAsk={onAsk} onClose={vi.fn()} />);
    const list = container.querySelector<HTMLElement>(".faq-suggestions-list")!;
    list.scrollLeft = 300;
    fireEvent.click(screen.getByRole("button", { name: "Search questions" }));
    const search = screen.getByRole("searchbox");
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "  PROXY  " } });
    expect(list.scrollLeft).toBe(0);
    expect(list.querySelector("button")?.textContent).toBe("Can I use my own proxy?");
    expect(screen.queryByText("Do I need Claude Code or Codex?")).toBeNull();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onAsk).toHaveBeenCalledWith(expect.objectContaining({ id: "own-proxy" }));
  });

  it("clears an empty result before closing search and returning focus", () => {
    const onClose = vi.fn();
    const onAsk = vi.fn();
    render(<FaqSuggestions onAsk={onAsk} onClose={onClose} />);
    const toggle = screen.getByRole("button", { name: "Search questions" });
    fireEvent.click(toggle);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "zzzxxyy" } });
    expect(screen.getByRole("status").textContent).toContain("zzzxxyy");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onAsk).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(onClose).not.toHaveBeenCalled();
  });
});
