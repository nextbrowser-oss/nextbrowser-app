// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarNavigation } from "./SidebarNavigation";
import { useStore } from "../store";

afterEach(() => { cleanup(); delete window.nextbrowser; });

function renderRail(withPinnedApp = false) {
  render(<SidebarNavigation collapsed tab="chat" badgeFor={() => undefined} onSelect={() => {}}
    workspaceAppOwner="one" pinnedApps={withPinnedApp && <button type="button">Pinned board</button>} />);
  return within(screen.getByRole("navigation", { name: "Sidebar pages" }));
}

it("adds no rail item for an account without entries", async () => {
  const invoke = vi.fn(async () => []);
  window.nextbrowser = { invoke: invoke as never, on: () => () => {} };
  const rail = renderRail();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("workspace_apps_list", { owner: "one" }));
  expect(rail.queryByRole("button", { name: "Team" })).toBeNull();
  expect(within(rail.getByRole("group", { name: "Mini Apps" })).queryAllByRole("button")).toHaveLength(0);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens authorized apps from the branded rail button and removes it when access is revoked", async () => {
  let allowed = true;
  const entries = [{ id: "example", group: "Team", label: "Reports admin" }, { id: "tasks", group: "Team", label: "Tasks admin" }];
  const invoke = vi.fn(async (command: string) => command === "workspace_apps_list" ? (allowed ? entries : []) : true);
  window.nextbrowser = { invoke: invoke as never, on: () => () => {} };
  const rail = renderRail(true);
  const group = rail.getByRole("group", { name: "Mini Apps" });
  const folder = await within(group).findByRole("button", { name: "Team" });
  const pinned = within(group).getByRole("button", { name: "Pinned board" });
  expect(folder.compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(rail.getByRole("button", { name: "Open Processes" }).compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(folder.querySelector("img")?.getAttribute("src")).toBe("./nextbrowser-logo.svg");
  expect(folder.textContent).toBe("");
  fireEvent.click(folder);
  expect(await screen.findByRole("button", { name: "Tasks admin" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reports admin" }));
  expect(useStore.getState().tab).toBe("mini-apps");
  expect(useStore.getState().selectedMiniApp).toEqual({ owner: "account/one", id: "example" });
  allowed = false;
  fireEvent.click(screen.getByRole("button", { name: "Team" }));
  await waitFor(() => expect(rail.queryByRole("button", { name: "Team" })).toBeNull());
  expect(within(group).getAllByRole("button")).toEqual([pinned]);
  expect(screen.queryByRole("dialog")).toBeNull();
});
