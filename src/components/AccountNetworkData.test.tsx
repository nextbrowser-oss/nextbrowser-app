// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { AccountNetworkData } from "./AccountNetworkData";
import { AccountPreferences } from "./AccountPreferences";

vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));
vi.mock("./PersonalProfiles", () => ({ PersonalProfiles: () => null }));
vi.mock("./AgentImport", () => ({ AgentImport: () => null }));

afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

const accounts = { status: "ready", accounts: [
  { login: "main-profile", active: true, available: true },
  { login: "fixture-user", active: false, available: true },
  { login: "expired", active: false, available: false },
] };

it("requires server authorization even for a listed account and rejects the wrong login", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(accounts).mockResolvedValueOnce({ status: "mismatch" });
  render(<AccountNetworkData owner="first" onDevices={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  fireEvent.click(await screen.findByRole("button", { name: "@fixture-user" }));
  await screen.findByText(/Authorize the selected/);
  expect(invoke).toHaveBeenCalledWith("account_github_login", { login: "fixture-user" });
  expect(localStorage.getItem("nextbrowser.personal.github.first")).toBeNull();
  expect(screen.getByText("Not connected")).toBeTruthy();
});

it("never auto-links a single available account, even after recovering from a missing CLI", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ status: "missing" })
    .mockResolvedValueOnce({ status: "ready", accounts: accounts.accounts.slice(0, 1) });
  render(<AccountNetworkData owner="first" onDevices={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await screen.findByText(/No GitHub accounts/);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("button", { name: "@main-profile" });
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem("nextbrowser.personal.github.first")).toBeNull();
});

it("supports a new account without gh and refreshes the server link after authorization", async () => {
  let code!: (value: string | {login: string}) => void;
  let finish!: (value: unknown) => void;
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("nextbrowser", { on: (_event: string, fn: typeof code) => { code = fn; return vi.fn(); } });
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  vi.mocked(invoke).mockResolvedValueOnce({ status: "ready", accounts: [] })
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    ;
  render(<AccountNetworkData owner="first" onDevices={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await screen.findByText(/No GitHub accounts/);
  fireEvent.click(screen.getByRole("button", { name: "Sign in with another account" }));
  expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
  act(() => code("TEST-CODE"));
  writeText.mockRejectedValueOnce(new Error("clipboard unavailable"));
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await screen.findByText(/Could not copy the code/);
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await screen.findByRole("button", { name: "Copied" });
  expect(screen.queryByText(/Could not copy the code/)).toBeNull();
  expect(writeText).toHaveBeenLastCalledWith("TEST-CODE");
  expect(invoke).not.toHaveBeenCalledWith("open_external", expect.anything());
  fireEvent.click(screen.getByRole("button", { name: "Copy code and continue" }));
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("open_external", { url: "https://admin.nextbrowser.com/github-star" }));
  expect(writeText).toHaveBeenCalledWith("TEST-CODE");
  act(() => code({ login: "fixture-user" }));
  fireEvent.click(await screen.findByRole("button", { name: "Connect @fixture-user" }));
  expect(invoke).toHaveBeenCalledWith("account_github_approve", { login: "fixture-user" });
  const changed = vi.fn();
  window.addEventListener("nextbrowser:github-account-changed", changed, { once: true });
  await act(async () => finish({ status: "complete", login: "fixture-user" }));
  expect(changed).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem("nextbrowser.personal.github.first")).toBeNull();
});

it("cancels the login when the Nextbrowser account changes", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(accounts).mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(true);
  const view = render(<AccountNetworkData owner="first" onDevices={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign in with another account" }));
  view.rerender(<AccountNetworkData owner="second" onDevices={vi.fn()} />);
  expect(invoke).toHaveBeenCalledWith("account_github_cancel");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens account security for the requested action and offers provider recovery when unavailable", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  render(<AccountPreferences owner="owner" name="Example" email="fixture@example.test" />);
  fireEvent.click(screen.getByRole("button", { name: "Change sign-in email" }));
  expect(invoke).toHaveBeenCalledWith("account_manage_identity", { action: "email" });
  await vi.waitFor(() => expect((screen.getByRole("button", { name: "Reset password" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  expect(invoke).toHaveBeenCalledWith("account_manage_identity", { action: "password" });
  fireEvent.click(await screen.findByRole("button", { name: /GitHub/ }));
  expect(invoke).toHaveBeenCalledWith("open_external", { url: "https://github.com/password_reset" });
});
