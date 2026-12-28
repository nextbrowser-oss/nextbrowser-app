// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { useStore } from "../store";
import { TooltipProvider } from "../shared/ui";
import { PersonalProfiles } from "./PersonalProfiles";

vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));
vi.mock("./PersonalImport", async original => ({ ...await original<typeof import("./PersonalImport")>(), PersonalImport: () => null }));
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString();
const profiles = Array.from({ length: 7 }, (_, i) => ({
  id: "00000000-0000-4000-8000-00000000000" + i, name: "Profile " + i, kind: "personal",
  imported: ["bookmarks", "tabs"], counts: { bookmarks: 340 + i, tabs: i }, importedAt: day(10 + i),
  source: i % 2 ? { id: "s", browser: "Chrome" } : undefined, via: i % 2 ? undefined : "archive",
  backup: i === 0 ? undefined : { archivePath: "/data/a" + i + ".nbarchive", keyPath: "/keys/k.nbkey" },
}));

function show() {
  useStore.setState({ activeWorkspaceId: "w" });
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "personal_profiles_list") return profiles;
    if (command === "personal_profiles_recovery_info") return {
      archive: { name: "a6.nbarchive", path: "/data/a6.nbarchive", folder: "/data", size: 19_300_000 },
      key: { name: "k.nbkey", path: "/keys/k.nbkey", folder: "~/keys", size: 900 }, backedUpAt: day(16), imported: ["bookmarks"], counts: { bookmarks: 346 },
    };
    return null;
  });
  render(<TooltipProvider><PersonalProfiles owner="one" /></TooltipProvider>);
  return () => screen.getAllByRole("listitem").map(item => within(item).getByText(/^Profile \d$/).textContent);
}

it("lists the newest three profiles with their source and data, and reveals three more at a time", async () => {
  const names = show();
  await screen.findByText("Profile 6");
  expect(names()).toEqual(["Profile 6", "Profile 5", "Profile 4"]);
  const newest = screen.getAllByRole("listitem")[0];
  expect(within(newest).getByText("Bookmarks 346")).toBeTruthy();
  expect(within(newest).getByText(/^Restored · /)).toBeTruthy();
  expect(within(screen.getAllByRole("listitem")[1]).getByText(/^Chrome · /)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
  expect(names()).toEqual(["Profile 6", "Profile 5", "Profile 4", "Profile 3", "Profile 2", "Profile 1"]);
  expect(screen.getAllByRole("listitem")[3].className).toContain("is-revealed");
  fireEvent.click(screen.getByRole("button", { name: "Show 1 more" }));
  expect(names()).toHaveLength(7);
  fireEvent.click(screen.getByRole("button", { name: "Show less" }));
  expect(names()).toHaveLength(3);
});

it("opens the recovery files in a dialog and offers a backup where there is none", async () => {
  show();
  await screen.findByText("Profile 6");
  fireEvent.click(within(screen.getAllByRole("listitem")[0]).getByRole("button", { name: "Backup" }));
  const dialog = await screen.findByRole("dialog", { name: "Recovery files" });
  expect(await within(dialog).findByText("a6.nbarchive")).toBeTruthy();
  expect(within(dialog).getByText("· 18.4 MB")).toBeTruthy();
  expect(within(dialog).getByText("/data")).toBeTruthy();
  expect(within(dialog).getByText("One key for every profile of this account.")).toBeTruthy();
  fireEvent.click(within(dialog).getAllByRole("button", { name: "Copy to…" })[1]);
  expect(invoke).toHaveBeenCalledWith("personal_profiles_save_recovery", expect.objectContaining({ id: profiles[6].id, file: "key" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog", { name: "Recovery files" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
  fireEvent.click(screen.getByRole("button", { name: "Show 1 more" }));
  fireEvent.click(within(screen.getAllByRole("listitem")[6]).getByRole("button", { name: "No backup" }));
  expect(invoke).toHaveBeenCalledWith("personal_profiles_backup", expect.objectContaining({ id: profiles[0].id }));
});

it("deletes a backup or a whole profile only after confirmation", async () => {
  // react-aria's menu uses CSS.escape, which jsdom lacks.
  vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/[^\w-]/g, ch => "\\" + ch) });
  show();
  await screen.findByText("Profile 6");
  const actions = () => within(screen.getAllByRole("listitem")[0]).getByRole("button", { name: "Actions for Profile 6" });
  fireEvent.click(actions());
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete profile" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete profile?" });
  expect(within(dialog).getByText("“Profile 6” and its backup will move to the Trash.")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith("personal_profiles_delete", expect.anything());
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByText("Profile 6")).toBeNull());
  expect(invoke).toHaveBeenCalledWith("personal_profiles_delete", expect.objectContaining({ id: profiles[6].id }));
  expect(screen.queryByRole("status")).toBeNull();
});
