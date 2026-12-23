// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsPanel } from "./SettingsSections";

const frames = new Map<number, FrameRequestCallback>();
function frame(time: number) {
  for (const [id, callback] of [...frames]) { frames.delete(id); callback(time); }
}

beforeEach(() => {
  vi.useFakeTimers();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => { cleanup(); frames.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function fixture() {
  const { container, unmount } = render(<div className="settings-overlay">
    <div className="settings-modal"><SettingsPanel section="themes"><div data-scroll /></SettingsPanel></div>
  </div>);
  const overlay = container.querySelector(".settings-overlay")!;
  const scroll = () => fireEvent.scroll(container.querySelector("[data-scroll]")!);
  return { overlay, scroll, unmount };
}

it("temporarily suspends live backdrop blur only after consecutive slow frames during Settings scroll", () => {
  const { overlay, scroll } = fixture();
  scroll();
  for (const t of [0, 16, 32, 92, 108, 124]) frame(t);
  expect(overlay.hasAttribute("data-scroll-lite")).toBe(false);
  scroll(); frame(174); frame(224);
  expect(overlay.hasAttribute("data-scroll-lite")).toBe(true);
  vi.advanceTimersByTime(150);
  scroll(); vi.advanceTimersByTime(100);
  expect(overlay.hasAttribute("data-scroll-lite")).toBe(true);
  vi.advanceTimersByTime(200);
  expect(overlay.hasAttribute("data-scroll-lite")).toBe(false);
  expect(frames.size).toBe(0);
});

it("keeps blur on a smooth gesture between two slow gestures without reopening Settings", () => {
  const first = fixture();
  first.scroll(); frame(0); frame(70); frame(140);
  expect(first.overlay.hasAttribute("data-scroll-lite")).toBe(true);
  vi.advanceTimersByTime(300);
  expect(first.overlay.hasAttribute("data-scroll-lite")).toBe(false);

  first.scroll();
  expect(first.overlay.hasAttribute("data-scroll-lite")).toBe(false);
  frame(440); frame(456); frame(472);
  expect(first.overlay.hasAttribute("data-scroll-lite")).toBe(false);
  vi.advanceTimersByTime(300);

  first.scroll(); frame(772); frame(842);
  expect(first.overlay.hasAttribute("data-scroll-lite")).toBe(false);
  frame(912);
  expect(first.overlay.hasAttribute("data-scroll-lite")).toBe(true);
  first.scroll();
  expect(frames.size).toBe(0);
  first.unmount();
  expect(first.overlay.hasAttribute("data-scroll-lite")).toBe(false);
  const second = fixture();
  second.scroll();
  expect(second.overlay.hasAttribute("data-scroll-lite")).toBe(false);
});

it("does not monitor unrelated scrolls and releases pending work on close", () => {
  const { scroll, unmount } = fixture();
  fireEvent.scroll(document);
  expect(frames.size).toBe(0);
  scroll(); scroll();
  expect(frames.size).toBe(1);
  unmount();
  expect(frames.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
