import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MultiloginConnectorView, type MultiloginConnectionStatus } from "./MultiloginConnector";

const noop = vi.fn();

function render(
  status: MultiloginConnectionStatus,
  dialogOpen = false,
  profileKind: "browser" | "mobile" = "browser",
  loginWindowOpen = false,
  variant: "card" | "row" = "card",
) {
  return renderToStaticMarkup(
    <MultiloginConnectorView
      status={status}
      checking={false}
      busy={false}
      dialogOpen={dialogOpen}
      bearerToken=""
      confirmDisconnect={false}
      reconnecting={false}
      folders={[]}
      foldersLoading={false}
      profileKind={profileKind}
      loginWindowOpen={loginWindowOpen}
      variant={variant}
      onSignIn={noop}
      workspaceName="Work"
      onOpen={noop}
      onClose={noop}
      onBearerTokenChange={noop}
      onConnect={noop}
      onDisconnectRequest={noop}
      onDisconnectCancel={noop}
      onDisconnect={noop}
      onReconnect={noop}
      onReconnectCancel={noop}
      onSelectFolder={noop}
      onOpenMultilogin={noop}
      onOpenMultiloginApp={noop}
      onOpenGuide={noop}
      onProfileKindChange={noop}
      onDownload={noop}
      onSelectProfile={noop}
      onClearSelection={noop}
    />,
  );
}

describe("MultiloginConnectorView", () => {
  it("shows a compact disconnected connector card", () => {
    const html = render({ connected: false, valid: false, secureStorageAvailable: true });

    expect(html).toContain("Multilogin");
    expect(html).toContain("Mimic browser profiles and Android cloud phones");
    expect(html).toContain("./multilogin-icon.svg");
    expect(html).toContain("Not connected");
    expect(html).toContain("Connect");
    expect(html).not.toContain("Bearer token");
  });

  it("shows separate browser profile and cloud phone counts", () => {
    const status = {
      connected: true,
      valid: true,
      secureStorageAvailable: true,
      browserProfiles: [
        { id: "browser-1", name: "Amazon US" },
        { id: "browser-2", name: "Work EU" },
      ],
      cloudPhones: [{ id: "17", name: "Android US" }],
    };
    const html = render(status);

    expect(html).toContain("Connected");
    expect(html).toContain("Manage");
    expect(html).not.toContain("Bearer token");

    const dialogHtml = render(status, true);
    expect(dialogHtml).toContain("Multilogin connected");
    expect(dialogHtml).toContain("Browser profiles");
    expect(dialogHtml).toContain("Cloud phones");
    expect(dialogHtml).toContain("Amazon US");
    expect(dialogHtml).toContain("2 profiles");
    expect(dialogHtml).toContain("No-expiration token");
    expect(dialogHtml).toContain("Connect another workspace");

    const mobileHtml = render(status, true, "mobile");
    expect(mobileHtml).toContain("Android cloud phones");
    expect(mobileHtml).toContain("Android US");
    expect(mobileHtml).toContain("1 phone");
  });

  it("shows a one-line status and a direct action on the account page", () => {
    const disconnected = render({ connected: false, valid: false, secureStorageAvailable: true }, false, "browser", false, "row");
    expect(disconnected).toContain("multilogin-account-row");
    expect(disconnected).toContain("Not connected");
    expect(disconnected).toContain("Connect Multilogin");
    expect(disconnected).not.toContain("connector-card");
    expect(disconnected).not.toContain("Sign in and connect");

    const connected = render({
      connected: true, valid: true, secureStorageAvailable: true,
      account: { email: "pasha@example.com", workspaceName: "Shared team" },
    }, false, "browser", false, "row");
    expect(connected).toContain("is-connected");
    expect(connected).toContain("pasha@example.com · Shared team");
    expect(connected).toContain("Manage");

    const expired = render({ connected: true, valid: false, secureStorageAvailable: true, error: "Multilogin automation token is invalid or expired" }, false, "browser", false, "row");
    expect(expired).toContain("is-warning");
    expect(expired).toContain("Reconnect");
  });

  it("offers the detected account only on a disconnected row with a local Multilogin installation", () => {
    const status = { connected: false, valid: false, secureStorageAvailable: true, desktopInstalled: true };
    const row = (value: typeof status) => render(value, false, "browser", false, "row");
    expect(row(status)).toContain("Connect detected account");
    expect(row(status)).not.toContain("Connect Multilogin");
    expect(row(status)).toContain("Not connected");
    expect(row({ ...status, desktopInstalled: false })).toContain("Connect Multilogin");
    expect(row({ ...status, connected: true, valid: true })).toContain("Manage");
    expect(row({ ...status, connected: true })).toContain("Reconnect");
  });

  it("offers the download on the card and one-step sign-in in the dialog", () => {
    const status = { connected: false, valid: false, secureStorageAvailable: true };
    expect(render(status)).toContain("Download Multilogin");
    const html = render(status, true);
    expect(html).toMatch(/autocomplete="current-password"/i);
    expect(html).toContain("Other ways to connect");
    expect(html).toMatch(/aria-expanded="false"/);
    expect(html).not.toContain("API token");
    expect(html).not.toContain("DevTools");

    // While the Multilogin sign-in window is open, the dialog shows the other methods.
    const other = render(status, true, "browser", true);
    expect(other).toContain("Sign in with email and password");
    expect(other).toContain("API token");
    expect(other).toMatch(/aria-expanded="true"/);
    expect(other).not.toMatch(/autocomplete="current-password"/i);
    expect(other).not.toContain("Sign in and connect");
  });

  it("names the account and workspace a token belongs to", () => {
    const html = render({
      connected: true,
      valid: true,
      secureStorageAvailable: true,
      account: { email: "pasha@example.com", workspaceName: "Shared team", workspaceRole: "manager" },
      browserProfiles: [{ id: "browser-1", name: "Amazon US" }],
    }, true);

    expect(html).toContain("Shared team · manager");
    expect(html).toContain("pasha@example.com");
  });

  it("falls back to a workspace id when the token carries no email", () => {
    const html = render({
      connected: true,
      valid: true,
      secureStorageAvailable: true,
      account: { workspaceId: "4f3a91c2-7788" },
    }, true);

    expect(html).toContain("Workspace 4f3a91c2");
  });

  it("offers the folders of the selected profile kind", () => {
    const html = renderToStaticMarkup(
      <MultiloginConnectorView
        status={{ connected: true, valid: true, secureStorageAvailable: true, folders: { browser: "f-1" } }}
        checking={false}
        busy={false}
        dialogOpen
        bearerToken=""
        confirmDisconnect={false}
        reconnecting={false}
        folders={[
          { id: "f-1", name: "Shared with me", kind: "browser", profilesCount: 3 },
          { id: "f-2", name: "Phones", kind: "mobile", profilesCount: 0 },
        ]}
        foldersLoading={false}
        profileKind="browser"
        onSignIn={noop}
        workspaceName="Work"
        onOpen={noop}
        onClose={noop}
        onBearerTokenChange={noop}
        onConnect={noop}
        onDisconnectRequest={noop}
        onDisconnectCancel={noop}
        onDisconnect={noop}
        onReconnect={noop}
        onReconnectCancel={noop}
        onSelectFolder={noop}
        onOpenMultilogin={noop}
        onOpenMultiloginApp={noop}
        onOpenGuide={noop}
        onProfileKindChange={noop}
        onDownload={noop}
        onSelectProfile={noop}
        onClearSelection={noop}
      />,
    );

    expect(html).toContain("Shared with me (3)");
    expect(html).not.toContain("Phones");
    expect(html).toContain("All folders");
  });

  it("blocks connection when secure storage is unavailable", () => {
    const html = render({ connected: false, valid: false, secureStorageAvailable: false });

    expect(html).toContain("Unlock your system credential store");
    expect(html).toContain("disabled");
  });

  it("asks for a reconnect when Multilogin refused the saved token", () => {
    const html = render({ connected: true, valid: false, secureStorageAvailable: true, error: "Multilogin automation token is invalid or expired" });

    expect(html).toContain("The Multilogin token expired. Reconnect Multilogin with a fresh token.");
    expect(html).toContain(">Reconnect</button>");
    expect(html).not.toContain("automation token is invalid");
  });
});
