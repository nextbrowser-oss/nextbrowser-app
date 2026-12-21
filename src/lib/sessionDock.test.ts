import { describe, expect, it } from "vitest";
import { dockFrames, dockPanel, miniPanel, panelIds, readDock, readDockFocus, resizeDock } from "./liveDock";
import { openDockApp, projectSessions, removeDockApps, removeTabs } from "./sessionDock";
import { dockTarget, sessionPanel } from "./liveDock";
import type { Conversation } from "../types";

const base = { layout: readDock(null, "59"), focus: readDockFocus(null) };
const area = { left: 0, top: 0, width: 1009, height: 609 };
const board = miniPanel("kanban");
const music = miniPanel("music-player");

describe("project session tabs", () => {
  it("keeps the root and children of the current project in the current workspace", () => {
    const conversations = [
      { id: "main" }, { id: "child", projectId: "main" }, { id: "other" },
      { id: "outside", projectId: "main", workspaceId: "other" },
    ] as Conversation[];
    const { active, sessions } = projectSessions(conversations, "child");
    expect(active).toBe(sessionPanel("child"));
    expect([...sessions.keys()]).toEqual(["chat", active]);
    expect(projectSessions(conversations, "other").sessions.size).toBe(1);
  });
  it("round-trips session identities, splits beside a chat and regroups away from Processes", () => {
    const id = sessionPanel("a, b/тест|c");
    const focus = [id, ...base.focus];
    const tabs = dockPanel(base.layout, id, "chat", "center");
    expect(readDockFocus(focus.join(","))).toEqual(focus);
    expect(readDock(JSON.stringify(tabs), null)).toEqual(tabs);
    expect(dockTarget(dockFrames(tabs, area, true, focus).groups, id)).toBe("chat");
    const layout = dockPanel(tabs, id, "chat", "bottom");
    expect(dockTarget(dockFrames(layout, area, true, focus).groups, id, true)).toBe("chat");
    expect(removeTabs({ layout, focus }, [id])).toEqual(base);
  });
});

describe("session mini app panels", () => {
  it("preserves private mini app tabs in a saved split layout", () => {
    const id = "workspace." + "a".repeat(64);
    const state = openDockApp(base, id);
    expect(readDock(JSON.stringify(state.layout), null)).toEqual(state.layout);
    expect(readDockFocus(state.focus.join(","))[0]).toBe(miniPanel(id));
    expect(() => openDockApp(base, "workspace.other")).toThrow();
  });
  it("opens beside the project at half width and groups the next app in the side pane", () => {
    const first = openDockApp(base, "kanban");
    const second = openDockApp(first, "music-player");
    const frames = dockFrames(second.layout, area, false, second.focus, true);
    expect(frames.groups.map(g => [g.selected, g.width])).toEqual([["chat", 500], [music, 500]]);
    expect(frames.groups[1].tabs).toEqual([board, music]);
    const reopened = openDockApp(second, "kanban");
    expect(reopened.layout).toBe(second.layout);
    expect(reopened.focus[0]).toBe(board);
  });

  it("restores moved tabs, nested dividers and focus; closing the last app reclaims its space", () => {
    let state = openDockApp(openDockApp(base, "kanban", "left"), "music-player", "bottom");
    state.layout = dockPanel(state.layout, board, music, "right");
    const [divider] = dockFrames(state.layout, area, false, state.focus, true).dividers;
    state.layout = resizeDock(state.layout, divider.path, 65);
    expect(readDock(JSON.stringify(state.layout), null)).toEqual(state.layout);
    expect(readDockFocus(state.focus.join(","))).toEqual(state.focus);
    const grouped = openDockApp(state, "kanban", "center");
    expect(dockFrames(grouped.layout, area, false, grouped.focus, true).groups.find(g => g.selected === board)?.tabs).toContain("chat");
    const closed = removeDockApps(grouped, [board, music]);
    expect(panelIds(closed.layout).sort()).toEqual(["chat", "live", "projects"]);
    expect(dockFrames(closed.layout, area, false, closed.focus, true).groups[0].width).toBe(area.width);
  });
});
