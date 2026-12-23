// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { MultiloginConnector } from "./MultiloginConnector";

vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });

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
    if (channel === "multilogin_local_status") return detectedStatus;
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