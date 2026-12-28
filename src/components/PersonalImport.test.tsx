// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { PersonalImport } from "./PersonalImport";

vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("turns every importable data type on and off with Import everything, skipping imported and busy ones", async () => {
  vi.mocked(invoke).mockImplementation(async (command: string) => command === "personal_profiles_scan" ? {
    sources: [{ id: "s", browser: "Safari", name: "Default profile", items: {
      bookmarks: { imported: false }, history: { imported: false }, tabs: { imported: true }, cookies: { imported: false, busy: true },
    } }], unavailable: [], needsAccess: [],
  } : null);
  render(<PersonalImport workspaceId="w" owner="one" disabled={false} onSaved={vi.fn()} onRestore={vi.fn()} onBusy={vi.fn()} />);
  const all = await screen.findByRole("switch", { name: "Import everything" });
  const row = (name: string) => screen.getByRole("switch", { name }) as HTMLInputElement;
  const submit = screen.getByRole("button", { name: /Import selected data/ }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.click(all);
  expect([row("Bookmarks").checked, row("Browsing history").checked]).toEqual([true, true]);
  expect(row("Signed-in sites (cookies)").checked).toBe(false); // Busy: the browser holds it open.
  expect(screen.getByText("2 of 2")).toBeTruthy();
  expect(submit.disabled).toBe(false);
  fireEvent.click(row("Bookmarks"));
  expect((all as HTMLInputElement).checked).toBe(false);
  fireEvent.click(row("Bookmarks"));
  expect((all as HTMLInputElement).checked).toBe(true);
  fireEvent.click(all);
  expect([row("Bookmarks").checked, row("Browsing history").checked, row("Open tabs").checked]).toEqual([false, false, true]);
  expect(submit.disabled).toBe(true);
});
