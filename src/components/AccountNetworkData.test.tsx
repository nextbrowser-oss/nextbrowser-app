// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "../electronBridge";
import { AccountNetworkData } from "./AccountNetworkData";
import { useStore } from "../store";
import { TooltipProvider } from "../shared/ui";
import { AccountPreferences } from "./AccountPreferences";

vi.mock("../electronBridge", () => ({ invoke: vi.fn() }));
vi.mock("./PersonalProfiles", () => ({ PersonalProfiles: () => null }));
vi.mock("./AgentImport", () => ({ AgentImport: () => null }));
vi.mock("./MultiloginConnector", () => ({ MultiloginConnector: () => null }));

afterEach(() => { cleanup(); useStore.setState({ githubStar: undefined }); localStorage.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

const accounts = { status: "ready", accounts: [
  { login: "main-profile", active: true, available: true },
  { login: "fixture-user", active: false, available: true },
  { login: "expired", active: false, available: false },
] };

it("hides a local suggestion for only this owner and restores it after verified sign-in", async () => {
  vi.mocked(invoke).mockImplementation(async command =>
    command === "account_github_accounts" ? accounts : { status: "complete", login: "fixture-user" });
  const view = render(<AccountNetworkData owner="first" onDevices={vi.fn()} />);
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  open();
  const remove = await screen.findByRole("button", { name: "Remove @fixture-user from this list" });
  expect(remove.querySelector("svg.lucide-unlink")).toBeTruthy();
  fireEvent.click(remove);
  expect(screen.queryByText("@fixture-user")).toBeNull();
  expect(screen.getByText("@main-profile")).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("@main-profile");
  expect(screen.queryByText("@fixture-user")).toBeNull();
  view.rerender(<AccountNetworkData owner="second" onDevices={vi.fn()} />);
  open();
  await screen.findByText("@fixture-user");
  view.rerender(<AccountNetworkData owner="first" onDevices={vi.fn()} />);
  open();
  await screen.findByText("@main-profile");
  expect(screen.queryByText("@fixture-user")).toBeNull();
  fireEvent.click(screen.getByText("Sign in with another account"));
  await screen.findByRole("button", { name: "Connect", expanded: false });
  open();
  await screen.findByText("@fixture-user");
});

it("shows the broken chain in the picker and confirms unlinking the selected account", async () => {
  useStore.setState({ githubStar: { githubUserId: "42", githubLogin: "fixture-user", required: true,
    claimed: false, revoked: false, repoUrl: "https://github.com/example/project", rewardBytes: 1e9 } });
  vi.mocked(invoke).mockResolvedValueOnce(accounts).mockResolvedValueOnce(true);
  render(<TooltipProvider delay={0}><AccountNetworkData owner="first" onDevices={vi.fn()} /></TooltipProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  const picker = within(screen.getByRole("dialog", { name: "Choose a GitHub account" }));
  const unlink = await picker.findByRole("button", { name: "Unlink account" });
  expect(unlink.querySelector("svg.lucide-unlink")).toBeTruthy();
  fireEvent.pointerOver(unlink);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Unlink account");
  fireEvent.click(unlink);
  expect(screen.queryByRole("dialog", { name: "Choose a GitHub account" })).toBeNull();
  expect(screen.getByText("Unlink @fixture-user from Nextbrowser?")).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Unlink" })); });
  expect(invoke).toHaveBeenCalledWith("account_github_unlink", { githubUserId: "42" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("uses the shared tooltip, confirms a claimed account and waits for successful unlink", async () => {
  useStore.setState({ githubStar: { githubUserId: "42", githubLogin: "fixture-user", required: false,
    claimed: true, revoked: false, repoUrl: "https://github.com/example/project", rewardBytes: 1e9 } });
  vi.mocked(invoke).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const changed = vi.fn();
  window.addEventListener("nextbrowser:github-account-changed", changed, { once: true });
  render(<TooltipProvider delay={0}><AccountNetworkData owner="first" onDevices={vi.fn()} /></TooltipProvider>);
  const icon = screen.getByRole("button", { name: "Unlink account" });
  expect(icon.querySelector("svg.lucide-unlink")).toBeTruthy();
  expect(icon.getAttribute("title")).toBeNull();
  fireEvent.pointerOver(icon);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Unlink account");
  fireEvent.click(icon);
  expect(screen.getByText("Unlink @fixture-user from Nextbrowser?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(icon);
  const confirm = screen.getByRole("button", { name: "Unlink" });
  fireEvent.click(confirm);
  await screen.findByRole("alert");
  expect(invoke).toHaveBeenCalledWith("account_github_unlink", { githubUserId: "42" });
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByText("@fixture-user")).toBeTruthy();
  await act(async () => { fireEvent.click(confirm); });
  expect(changed).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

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
  let verified!: (value: {login: string}) => void;
  let finish!: (value: unknown) => void;
  vi.stubGlobal("nextbrowser", { on: (event: string, fn: typeof verified) => { if (event === "account-github-verified") verified = fn; return vi.fn(); } });
  vi.mocked(invoke).mockResolvedValueOnce({ status: "ready", accounts: [] })
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    ;
  render(<AccountNetworkData owner="first" onDevices={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await screen.findByText(/No GitHub accounts/);
  fireEvent.click(screen.getByRole("button", { name: "Sign in with another account" }));
  expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
  expect(screen.getByText(/Choose your account on GitHub/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith("open_external", expect.anything());
  act(() => verified({ login: "fixture-user" }));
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
