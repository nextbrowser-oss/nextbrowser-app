// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Conversation } from "../types";
import { useSessionDock } from "./sessionDock";

it("keeps the main tab closed across visits to another project until explicitly opened", () => {
  const conversations = [
    { id: "P" }, { id: "child", projectId: "P" }, { id: "Q" },
  ].map(item => ({ ...item, workspaceId: "w", title: item.id, agent: "codex", messages: [], createdAt: 0, updatedAt: 0 } satisfies Conversation));
  const { result, rerender, unmount } = renderHook(
    (id: string) => useSessionDock("owner", "w", id, conversations), { initialProps: "child" },
  );
  act(() => result.current.closeSession("chat"));
  expect(result.current.mainClosed).toBe(true);
  rerender("Q");
  expect(result.current.mainClosed).toBe(false);
  rerender("child");
  expect(result.current.mainClosed).toBe(true);
  rerender("P");
  expect(result.current.mainClosed).toBe(false);
  act(() => result.current.closeSession("chat"));
  // The project picker selects Q in the store before React renders Q's dock.
  act(() => result.current.showChat("Q"));
  rerender("Q");
  rerender("child");
  expect(result.current.mainClosed).toBe(true);
  rerender("P");
  expect(result.current.mainClosed).toBe(false);
  rerender("child");
  expect(result.current.mainClosed).toBe(false);
  unmount();
});
