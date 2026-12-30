// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { LiveSessionOption } from "../lib/liveSessions";

vi.mock("../electronBridge", () => ({
  invoke: vi.fn(async (command: string) => command === "multilogin_status" ? {
    connected: true, valid: true, secureStorageAvailable: true,
    account: { workspaceName: "Growth team" },
    cloudPhones: [
      { id: "p1", name: "Android US", folderId: "f1", status: "Stopped" },
      { id: "p2", name: "Android EU", folderId: "f1", status: "Stopped" },
    ],
  } : [{ id: "f1", name: "Default folder", kind: "mobile", profilesCount: 2 }]),
}));

import { CREATE_LIVE_PROFILE_EVENT, LiveSessionsGrid, LiveSessionsPopover } from "./LiveSessions";
import { rememberCloudPhones } from "./CloudPhones";
import { act } from "@testing-library/react";

afterEach(cleanup);

const browsers: LiveSessionOption[] = ["Work", "Shop"].map((label, index) => ({
  label, key: `b${index}`, running: index === 0, target: { runtime: "clawbrowser", profile: label },
}));

it("counts phones with browsers, shows them as cards and creates a phone from the Phones tab", async () => {
  render(<>
    <LiveSessionsGrid sessions={browsers} onOpen={vi.fn()} />
    <LiveSessionsPopover sessions={browsers} selected onOpen={vi.fn()} onOverview={vi.fn()} />
  </>);
  const tabs = within(await screen.findByRole("tablist", { name: "Process type" }));
  expect(await tabs.findByRole("tab", { name: /^All\s*4$/ })).toBeTruthy();
  expect(tabs.getByRole("tab", { name: /^Browsers\s*2$/ })).toBeTruthy();
  expect(tabs.getByRole("tab", { name: /^Phones\s*2$/ })).toBeTruthy();
  // The sidebar badge counts the same processes: one running browser of four.
  expect(screen.getByRole("button", { name: "Open Processes" }).textContent).toContain("1/4");

  fireEvent.click(tabs.getByRole("tab", { name: /^Phones\s*2$/ }));
  expect(await screen.findByRole("button", { name: "Open Android US" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open Work" })).toBeNull();
  expect(screen.getAllByText(/Default folder/)).toHaveLength(2);

  const requested = vi.fn();
  window.addEventListener(CREATE_LIVE_PROFILE_EVENT, requested);
  fireEvent.click(screen.getByRole("button", { name: "Create cloud phone" }));
  window.removeEventListener(CREATE_LIVE_PROFILE_EVENT, requested);
  expect((requested.mock.calls[0][0] as CustomEvent).detail).toEqual({ kind: "mobile" });
});

it("keeps the phone count when another screen only checks the connection", async () => {
  render(<LiveSessionsPopover sessions={browsers} selected onOpen={vi.fn()} onOverview={vi.fn()} />);
  const badge = screen.getByRole("button", { name: "Open Processes" });
  expect(badge.textContent).toContain("/4");
  // The account page's Multilogin card loads multilogin_local_status: connected, but no phone list.
  act(() => rememberCloudPhones({ connected: true, valid: false, secureStorageAvailable: true }));
  expect(badge.textContent).toContain("/4");
  act(() => rememberCloudPhones({ connected: false, valid: false, secureStorageAvailable: true }));
  expect(badge.textContent).toContain("/2");
});
