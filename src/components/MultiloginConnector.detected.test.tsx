// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { MultiloginConnector } from "./MultiloginConnector";

vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));

afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

const detectedStatus = { connected: false, valid: false, secureStorageAvailable: true, desktopInstalled: true };
const connectedStatus = {
  connected: true, valid: true, secureStorageAvailable: true,
  account: { email: "pasha@example.com", workspaceName: "Shared" },
};

// The status row relabels once the local status lands, and the button stays disabled
// until then; wait for the enabled button before clicking so the fixture is deterministic.
async function clickDetectedButton() {
  const button = await screen.findByRole("button", { name: "Connect detected account" });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
}

it("connects the detected account in one click without opening a form", async () => {
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === "multilogin_local_status") return detectedStatus;
    if (channel === "multilogin_connect_detected") return connectedStatus;
    return {};
  });
  render(<MultiloginConnector variant="row" />);
  await clickDetectedButton();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("multilogin_connect_detected"));
  await screen.findByText("Connected");
  expect(screen.getByText(/pasha@example.com/)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens the manual dialog with the reason when the Desktop app has no signed-in session", async () => {
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === "multilogin_local_status" || channel === "multilogin_status") return detectedStatus;
    if (channel === "multilogin_connect_detected") {
      throw new Error("Multilogin Desktop has no signed-in account. Open the app, sign in, then try again.");
    }
    return {};
  });
  render(<MultiloginConnector variant="row" />);
  await clickDetectedButton();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("no signed-in account");
  expect(screen.getByRole("dialog")).toBeTruthy();
  // The manual forms are right there for a retry or another method.
  expect(screen.getByRole("button", { name: "Other ways to connect" })).toBeTruthy();
  expect(screen.getByText("Email address")).toBeTruthy();
});

it("opens the dialog instead of connecting when Multilogin is not installed", async () => {
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === "multilogin_local_status") {
      return { connected: false, valid: false, secureStorageAvailable: true, desktopInstalled: false };
    }
    return {};
  });
  render(<MultiloginConnector variant="row" />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect Multilogin" }));
  expect(invoke).not.toHaveBeenCalledWith("multilogin_connect_detected");
  expect(screen.getByRole("dialog")).toBeTruthy();
});
it("shows the sync stage instead of the connect button while the detected connection runs", async () => {
  let progress: ((payload: unknown) => void) | undefined;
  vi.stubGlobal("nextbrowser", {
    on: (event: string, handler: (payload: unknown) => void) => {
      if (event === "multilogin-session:progress") progress = handler;
      return vi.fn();
    },
  });
  let resolveDetected: ((value: unknown) => void) | undefined;
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === "multilogin_local_status") return detectedStatus;
    if (channel === "multilogin_connect_detected") {
      return new Promise((resolve) => { resolveDetected = resolve; });
    }
    return {};
  });
  render(<MultiloginConnector variant="row" />);
  const button = await screen.findByRole("button", { name: "Connect detected account" });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  progress?.({ state: "attempt" });
  await screen.findByText("Sync attempt in progress");
  expect(screen.queryByRole("button", { name: "Connect detected account" })).toBeNull();
  progress?.({ state: "token" });
  await screen.findByText("Token received, awaiting verification...");
  progress?.({ state: "verified" });
  await screen.findByText("Sync completed successfully");
  resolveDetected?.(connectedStatus);
  await screen.findByText("Connected");
  expect(screen.getByText(/pasha@example.com/)).toBeTruthy();
});

it("returns to the connect button when the detected connection fails", async () => {
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === "multilogin_local_status" || channel === "multilogin_status") return detectedStatus;
    if (channel === "multilogin_connect_detected") {
      throw new Error("Multilogin Desktop has no signed-in account. Open the app, sign in, then try again.");
    }
    return {};
  });
  render(<MultiloginConnector variant="row" />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect detected account" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("no signed-in account");
  // The manual dialog carries the failure, and the row is back to its button.
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect detected account" })).toBeTruthy();
});
