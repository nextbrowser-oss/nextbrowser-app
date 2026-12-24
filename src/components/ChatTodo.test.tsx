// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { TooltipProvider } from "../shared/ui";
import { useStore } from "../store";
import { ChatHome } from "./ChatHome";
import { SessionMiniApps } from "./SessionMiniApps";

vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));
const initial = useStore.getState();
afterEach(() => { cleanup(); useStore.setState(initial, true); vi.resetAllMocks(); });
const mount = () => {
  const setTab = vi.fn();
  useStore.setState({ authed: true, accountOwnerId: "alice", activeWorkspaceId: "w", selectedProfile: undefined, setTab,
    workspaces: [{ id: "w", name: "Local", profileNames: [], profileToolsets: {}, createdAt: 1, updatedAt: 1 }] });
  const app = { id: "kanban", name: "Kanban", apiVersion: 2, version: "2.0.0", permissions: ["storage"], description: "" };
  render(<TooltipProvider><SessionMiniApps.Provider value={{apps: [app], open: vi.fn()}}>
    <ChatHome onOpenBrowser={vi.fn()} />
  </SessionMiniApps.Provider></TooltipProvider>);
  return setTab;
};
const empty = { generation: "g", revision: 0, cards: [] };
const task = { id: "id1", title: "Check app", stage: "To do" };
it("adds, completes and reopens tasks on the installed board and opens that same app", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(empty).mockResolvedValueOnce({ ...empty, revision: 1, cards: [task] })
    .mockResolvedValueOnce({ ...empty, revision: 2, cards: [{ ...task, stage: "Done" }] })
    .mockResolvedValueOnce({ ...empty, revision: 3, cards: [task] });
  const setTab = mount();
  const field = await screen.findByRole("textbox", { name: "Add a task" });
  fireEvent.change(field, { target: { value: " Check app " } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  const box = await screen.findByRole("checkbox", { name: task.title });
  const scope = { owner: "account/alice", workspaceId: "w", generation: "g" };
  expect(invoke).toHaveBeenCalledWith("mini_apps_todo", { ...scope, action: "add", title: task.title, revision: 0 });
  fireEvent.click(box);
  fireEvent.click(await screen.findByRole("checkbox", { checked: true }));
  expect(await screen.findByRole("checkbox", { checked: false })).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith("mini_apps_todo", { ...scope, action: "move", cardId: "id1", stage: "To do", revision: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Open Kanban" }));
  expect(setTab).toHaveBeenCalledWith("mini-apps", { owner: "account/alice", id: "kanban" });
});
it("retains text after a stale write, but never shows another account's tasks or draft", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(empty).mockResolvedValueOnce({ ...empty, revision: 2, conflict: true, cards: [task] })
    .mockResolvedValueOnce(empty);
  mount();
  const field = await screen.findByRole("textbox", { name: "Add a task" });
  fireEvent.change(field, { target: { value: "Unsaved" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByDisplayValue("Unsaved")).toBeTruthy();
  expect(screen.getByText(task.title)).toBeTruthy();
  act(() => useStore.setState({ accountOwnerId: "bob" }));
  expect(screen.queryByText(task.title)).toBeNull();
  expect(screen.queryByDisplayValue("Unsaved")).toBeNull();
  await screen.findByRole("textbox", { name: "Add a task" });
});
