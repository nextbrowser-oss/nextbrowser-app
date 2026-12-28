// What a user does in the Nextbrowser window, expressed through the visible
// UI only: buttons, fields and texts a person would use. No IPC, storage or
// backend calls drive a scenario.
import { blocked } from "./blocked.mjs";

export const sidebar = (page) => page.locator("#app-sidebar");

async function railPanel(page, name) {
  const panel = page.getByRole("dialog", { name, exact: true });
  if (!await panel.isVisible()) {
    await sidebar(page).getByRole("button", { name: `Open ${name}`, exact: true }).press("ArrowRight");
  }
  await panel.waitFor();
  return panel;
}

export async function openProjects(page) {
  const dock = page.getByRole("complementary", { name: "Projects", exact: true });
  return await dock.isVisible() ? dock : railPanel(page, "Projects");
}

export async function projectNames(page) {
  const panel = await openProjects(page);
  const tree = panel.getByRole("tree", { name: "Project folders" });
  await tree.waitFor();
  const names = await tree.getByRole("treeitem", { name: /^project / }).evaluateAll(rows =>
    rows.map(row => row.getAttribute("aria-label").slice("project ".length)));
  if (await panel.getAttribute("role") === "dialog") await page.keyboard.press("Escape");
  return names;
}

export async function profileNames(page) {
  const panel = await railPanel(page, "Processes");
  const names = await panel.locator(".live-session-row strong").allTextContents();
  await page.keyboard.press("Escape");
  return names;
}

export async function sectionCount(page, section) {
  if (section === "profiles") return (await profileNames(page)).length;
  if (section === "projects") return (await projectNames(page)).length;
  throw new Error(`Unknown section: ${section}`);
}

export async function openAccount(page) {
  const profile = page.getByRole("region", { name: "Profile", exact: true });
  if (!await profile.isVisible()) await sidebar(page).getByRole("button", { name: "Open Profile", exact: true }).click();
  await profile.waitFor();
  return profile;
}

const workspaceSwitcher = async page => (await openAccount(page)).getByRole("button", { name: /^Switch workspace, / });
export async function openWorkspaces(page) {
  const panel = page.getByRole("dialog", { name: "Workspaces", exact: true });
  if (!await panel.isVisible()) {
    const trigger = await workspaceSwitcher(page);
    await trigger.focus();
    await trigger.press("Enter");
  }
  await panel.waitFor();
  return panel;
}

export async function workspaceNames(page) {
  const panel = await openWorkspaces(page);
  const names = await panel.locator(".workspace-switcher-item").allTextContents();
  await page.keyboard.press("Escape");
  return names;
}

export async function activeWorkspace(page) {
  const label = await (await workspaceSwitcher(page)).getAttribute("aria-label");
  return label.slice("Switch workspace, ".length);
}

export async function createWorkspace(page, name) {
  await (await openWorkspaces(page)).getByRole("button", { name: "Create workspace", exact: true }).click();
  const field = page.getByRole("textbox", { name: /Workspace name/ });
  await field.fill(name);
  await field.press("Enter");
  await field.waitFor({ state: "detached", timeout: 30_000 });
  await waitFor(async () => (await activeWorkspace(page)) === name, `workspace «${name}» to become active`);
}

export async function switchWorkspace(page, name) {
  if ((await activeWorkspace(page)) === name) return;
  await (await openWorkspaces(page)).getByRole("button", { name, exact: true }).click();
  await waitFor(async () => (await activeWorkspace(page)) === name, `workspace «${name}» to become active`);
}

export async function deleteCurrentWorkspace(page) {
  const name = await activeWorkspace(page);
  await (await openWorkspaces(page)).getByRole("button", { name: `Delete workspace ${name}`, exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: /Delete workspace and contents/ }).click();
  await page.getByRole("alertdialog").waitFor({ state: "detached", timeout: 60_000 });
  return name;
}

/**
 * connection: "none" | "managed" | "personal"; toolset: "Clawbrowser" |
 * "DasBrowser" | "Camoufox" | "Multilogin"; country: a name or ISO code the
 * country search understands; personalProxy: the saved proxy's visible name.
 */
export async function createProfile(page, { name, connection = "managed", country = "US", toolset = "Clawbrowser", personalProxy }) {
  await (await railPanel(page, "Processes")).getByRole("button", { name: "Create browser profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Create profile" });
  await dialog.waitFor();
  try {
    await fillProfileDialog(page, dialog, { name, connection, country, toolset, personalProxy });
  } catch (error) {
    // Leave the window usable for the next step.
    if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Close profile creation" }).click().catch(() => {});
    throw error;
  }
  await waitFor(async () => (await profileNames(page)).includes(name), `profile «${name}» in the sidebar`, 60_000);
}

async function fillProfileDialog(page, dialog, { name, connection, country, toolset, personalProxy }) {
  await dialog.getByRole("textbox", { name: /Profile name/ }).fill(name);
  await dialog.getByRole("combobox", { name: "Browser toolset" }).click();
  await dialog.getByRole("option", { name: new RegExp(`^${toolset}\\b`) }).click();
  if (toolset === "Multilogin" && await page.getByText(/^(Connect Multilogin|Connect detected account)$/).first().isVisible().catch(() => false)) {
    blocked("The Multilogin connector is not connected: it needs an API token from the Multilogin desktop app");
  }
  const connectionName = { none: /^No proxy/, managed: /^Managed proxy/, personal: /^Personal proxy/ }[connection];
  const connectionPicker = dialog.getByRole("combobox", { name: "Connection", exact: true });
  if (await connectionPicker.count()) {
    await connectionPicker.click();
    await dialog.getByRole("option", { name: connectionName }).click();
  } else if (toolset === "Multilogin" && connection === "personal") {
    await dialog.getByRole("tab", { name: "Personal proxy", exact: true }).click();
  }
  if (connection === "managed") await chooseCountry(page, dialog, country);
  if (connection === "personal") {
    await dialog.getByRole("combobox", { name: /^Personal proxy/ }).click();
    await page.getByRole("option", { name: new RegExp(escape(personalProxy)) }).first().click();
  }
  await dialog.locator('button[type="submit"]').click();
  await waitFor(async () => {
    if (!(await dialog.count())) return true;
    const error = dialog.locator('[class~="error"], [role="alert"]').first();
    if (await error.count() && await error.isVisible()) throw new Error(`Create profile: ${(await error.innerText()).trim()}`);
    return false;
  }, "the Create profile dialog to close", 120_000);
}

export async function chooseCountry(page, scope, country) {
  await scope.getByLabel("Proxy country", { exact: true }).click();
  await page.getByLabel(/^Search countries/).fill(country);
  const option = page.getByRole("option", { name: new RegExp(`\\b${escape(country)}\\b`, "i") }).first();
  await option.click();
}

export async function deleteProfile(page, name) {
  await openProfileActions(page, name);
  await page.getByRole("dialog", { name: `Profile actions for ${name}` }).getByRole("button", { name: /Delete profile/ }).click();
  const confirm = page.getByRole("dialog", { name: `Delete profile "${name}"?` });
  await confirm.getByRole("button", { name: /^Delete/ }).click();
  await waitFor(async () => !(await profileNames(page)).includes(name), `profile «${name}» to leave the sidebar`, 60_000);
}

export async function openProfileActions(page, name) {
  const overview = await openProcesses(page);
  await overview.getByRole("button", { name: `Settings for ${name}`, exact: true }).click();
  await page.getByRole("dialog", { name: `Profile actions for ${name}` }).waitFor();
}

async function openProcesses(page) {
  const overview = page.getByRole("region", { name: "Processes", exact: true });
  if (!await overview.isVisible()) await openMainView(page, "Processes");
  await overview.waitFor();
  return overview;
}

export async function profileStatus(page, name) {
  const overview = await openProcesses(page);
  const row = overview.getByRole("button", { name: `Open ${name}`, exact: true });
  return (await row.innerText()).replace(/\s+/g, " ").trim();
}

export async function startProfile(page, name, { timeoutMs = 240_000 } = {}) {
  const overview = await openProcesses(page);
  await overview.getByRole("button", { name: `Open ${name}`, exact: true }).click();
  const download = page.getByRole("button", { name: "Download & start", exact: true });
  await waitFor(async () => {
    if (await download.isVisible()) await download.click();
    if (await page.getByRole("button", { name: "Open Accessibility settings" }).isVisible()) blocked("Live View requires local system permission");
    const error = page.locator(".live-error");
    if (await error.isVisible()) throw new Error(`Start of «${name}» failed: ${await error.innerText()}`);
    const panel = await railPanel(page, "Processes");
    const row = panel.getByRole("button").filter({ has: page.getByText(name, { exact: true }) });
    const running = await row.getByText(/ · Running$/).isVisible();
    await page.keyboard.press("Escape");
    return running;
  }, `profile «${name}» to run`, timeoutMs);
}

export async function stopProfile(page, name) {
  if (/\bStopped\b/.test(await profileStatus(page, name))) return;
  await openProfileActions(page, name);
  const stop = page.getByRole("dialog", { name: `Profile actions for ${name}` }).getByRole("button", { name: "Stop profile", exact: true });
  await stop.click();
  await waitFor(async () => /\bStopped\b/.test(await profileStatus(page, name)), `profile «${name}» to stop`, 120_000);
}

// ---- Project chat ----

export async function openMainView(page, view) {
  await page.getByRole("button", { name: `Open ${view}`, exact: true }).click();
}

export async function setChatMode(page, mode) {
  const button = page.getByRole("group", { name: "Project chat mode" }).getByRole("button", { name: mode, exact: true });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
}

/** Sends one chat message and waits for the agent's reply to finish. */
export async function askAgent(page, text, { timeoutMs = 600_000 } = {}) {
  const replies = page.locator(".assistant-bubble");
  const before = await replies.count();
  const composer = page.getByRole("textbox", { name: /^Message / }).last();
  await composer.fill(text);
  await page.getByRole("button", { name: "Send message to the selected agent" }).click();
  await waitFor(async () => (await replies.count()) > before, "the agent's reply to appear", 60_000);
  const reply = replies.nth(before);
  await waitFor(async () => !(await reply.locator(".status-badge.status-streaming, .status-badge.status-queued").count()), "the agent to finish", timeoutMs, 2_000);
  const status = ((await reply.locator(".status-badge").getAttribute("class")) || "").match(/status-(\w+)/g)?.pop()?.slice(7) || "unknown";
  return { status, text: (await reply.locator(".msg-body").innerText()).trim() };
}

/** Closes whatever a failed step left open, so cleanups can use the window. */
export async function resetUi(page) {
  // A test build carries an old version, so the app offers an update; "Later" keeps the build.
  const later = page.getByRole("button", { name: "Later", exact: true });
  if (await later.isVisible().catch(() => false)) await later.click({ timeout: 5_000 }).catch(() => {});
  for (let i = 0; i < 3; i += 1) {
    const close = page.locator('.modal-overlay button[title="Close"], [role="dialog"] button[aria-label^="Close"], .modal-overlay button:has-text("Cancel")').first();
    if (await close.count() && await close.isVisible().catch(() => false)) await close.click({ timeout: 5_000 }).catch(() => {});
    else await page.keyboard.press("Escape").catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (!(await page.locator(".modal-overlay").count())) return;
  }
}

// ---- Waiting ----

export async function waitFor(check, what, timeoutMs = 30_000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      if (!/Timeout|not attached|detached/i.test(String(error?.message))) throw error;
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}${last ? ` (${last.message})` : ""}`);
}

export const escape = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
