// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { LiveSessionOption } from "../lib/liveSessions";
import { useStore } from "../store";
import { LiveSessionsGrid } from "./LiveSessions";

afterEach(() => { cleanup(); vi.useRealTimers(); useStore.setState({ liveFocus: undefined }); });

it("brings the focused profile's card into view and marks it for a moment without starting it", () => {
  vi.useFakeTimers();
  const sessions: LiveSessionOption[] = ["Work", "Safari"].map(label => ({
    label, key: "clawbrowser:" + label, running: false, target: { runtime: "clawbrowser", profile: label },
  }));
  const open = vi.fn();
  act(() => useStore.getState().focusLiveProfile("clawbrowser:Safari"));
  expect(useStore.getState().tab).toBe("live");
  expect(useStore.getState().liveSession).toBeUndefined();
  render(<LiveSessionsGrid sessions={sessions} onOpen={open} />);
  const card = screen.getByRole("button", { name: "Open Safari" });
  expect(document.activeElement).toBe(card);
  expect(card.closest("article")?.className).toContain("is-highlighted");
  expect(useStore.getState().liveFocus).toBeUndefined();
  expect(open).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(2500); });
  expect(card.closest("article")?.className).not.toContain("is-highlighted");
});
