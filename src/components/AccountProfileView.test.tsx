// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../shared/ui";
import { useStore } from "../store";
import { AccountProfileView } from "./AccountProfileView";

vi.mock("./UsageView", () => ({ UsageView: () => null }));
vi.mock("./AccountNetworkData", () => ({ AccountNetworkData: () => null }));
const initial = useStore.getState();
afterEach(() => { cleanup(); useStore.setState(initial, true); vi.unstubAllGlobals(); });

function account(authed: boolean) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const workspaces = ["Work", "Personal"].map(name => ({ id: name, name, profileNames: [], profileToolsets: {}, createdAt: 1, updatedAt: 1 }));
  useStore.setState({ authed, checking: false, showOnboarding: false, accountOwnerId: authed ? "test" : undefined,
    workspaces, activeWorkspaceId: "Work", conversations: [], activeConvId: {} });
  render(<TooltipProvider><AccountProfileView onDevices={vi.fn()} /></TooltipProvider>);
  return within(screen.getByRole("region", { name: "Profile" }));
}

it("switches workspace from My account and closes the search menu", () => {
  const profile = account(true);
  fireEvent.click(profile.getByRole("button", { name: "Switch workspace, Work" }));
  const menu = within(screen.getByRole("dialog", { name: "Workspaces" }));
  expect(menu.getByRole("button", { name: "Work" }).getAttribute("aria-current")).toBe("true");
  fireEvent.change(menu.getByRole("textbox", { name: "Search workspaces" }), { target: { value: "pers" } });
  expect(menu.queryByRole("button", { name: "Work" })).toBeNull();
  fireEvent.click(menu.getByRole("button", { name: "Personal" }));
  expect(useStore.getState().activeWorkspaceId).toBe("Personal");
  expect(profile.getByRole("button", { name: "Switch workspace, Personal" })).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Workspaces" })).toBeNull();
});

it("keeps local workspaces available alongside sign-in but not during startup or onboarding", () => {
  const profile = account(false);
  const trigger = profile.getByRole<HTMLButtonElement>("button", { name: "Switch workspace, Work" });
  expect(profile.getByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(trigger.disabled).toBe(false);
  act(() => useStore.setState({ checking: true }));
  expect(trigger.disabled).toBe(true);
  act(() => useStore.setState({ checking: false, showOnboarding: true }));
  expect(trigger.disabled).toBe(true);
});
