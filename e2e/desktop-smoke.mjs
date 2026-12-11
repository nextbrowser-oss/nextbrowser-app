import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";
import { createServer as createVite } from "vite";
import { activeWorkspace, createWorkspace, deleteCurrentWorkspace, profileNames, projectNames, switchWorkspace, waitFor, workspaceNames } from "./lib/ui.mjs";
import { accountLabel, createProject, openAccount } from "./lib/ui-workflows.mjs";

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const data = await mkdtemp(path.join(tmpdir(), "nb-desktop-journeys-"));
const token = "local-e2e-fixture";
const records = { workspaces: new Map(), projects: new Map() };
const otherToken = "local-e2e-other";
const otherWorkspace = { id: "other-workspace", name: "Other account workspace", document: {},
  revision: 1, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
const otherRecords = { workspaces: new Map([[otherWorkspace.id, otherWorkspace]]), projects: new Map() };
const accounts = new Map([
  ["Bearer " + token, { records, owner_id: "desktop-smoke", email: "qa@example.test" }],
  ["Bearer " + otherToken, { records: otherRecords, owner_id: "other-account", email: "other-account@example.test" }],
]);
const configFile = path.join(data, "runtime", "config", "config.json");
const readJson = async file => JSON.parse(await readFile(file, "utf8"));
let rejectOwnerSync = false;
let rejectedProjectLists = 0;
const failedCreates = [];
let workspaceOutage = true;
const core = createServer(async (request, response) => {
  const send = (code, value) => {
    response.writeHead(code, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  const match = /^\/v1\/(workspaces|projects)(?:\/([^/?]+))?$/.exec(request.url);
  if (!match) return send(404, {});
  const account = accounts.get(request.headers.authorization);
  if (!account) return send(401, {});
  const [, collection, id] = match;
  const items = account.records[collection];
  if (rejectOwnerSync && account.records === records && collection === "projects") {
    if (request.method === "GET" && !id) rejectedProjectLists++;
    return send(401, { error: "Expired fixture credential" });
  }
  if (request.method === "GET" && !id) return send(200, { [collection]: [...items.values()] });
  if (request.method === "DELETE" && id) return send(items.delete(id) ? 200 : 404, {});
  if (request.method !== "PUT" || !id) return send(405, {});
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const input = JSON.parse(raw);
  if (collection === "workspaces" && workspaceOutage) {
    failedCreates.push(input.name);
    return send(502, {});
  }
  const revision = items.get(id)?.revision ?? 0;
  if (revision !== input.base_revision) return send(409, {});
  const timestamp = new Date().toISOString();
  items.set(id, { ...input, id, revision: revision + 1,
    created_at: items.get(id)?.created_at ?? timestamp, updated_at: timestamp });
  send(200, { revision: revision + 1 });
});

let vite, app, page;
try {
  await new Promise((resolve, reject) => core.once("error", reject).listen(0, "127.0.0.1", resolve));
  const endpoint = "http://127.0.0.1:" + core.address().port;
  const config = path.join(data, "runtime", "config");
  await mkdir(config, { recursive: true });
  await writeFile(configFile, JSON.stringify({ api_key: token, api_base_url: endpoint }));
  vite = await createVite({ root, server: { host: "127.0.0.1", port: 0, strictPort: false }, logLevel: "error",
    plugins: [{
      name: "desktop-smoke-local-cli", enforce: "pre",
      resolveId(source, importer) {
        if (source === "./electronBridge" && importer?.endsWith("/src/nextctl.ts")) {
          return path.join(root, "e2e/fixtures/cli-bridge.mjs");
        }
      },
    }],
  });
  await vite.listen();
  const env = {
    ...process.env, VITE_DEV_SERVER_URL: vite.resolvedUrls.local[0] + "?preview=login",
    NEXTBROWSER_DEV_DATA_ROOT: data, NEXTBROWSER_DEV_API_BASE_URL: endpoint, CLAWCTL_SKILL_SERVICE: endpoint,
    NEXTBROWSER_SMOKE_LAUNCH: "1", NEXTBROWSER_ERROR_REPORTING: "0", NEXTBROWSER_DEVICE_REPORTING: "0", NBC_AUTO_UPDATE: "0"
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)("electron"),
    args: [root, "--user-data-dir=" + path.join(data, "app")], env, timeout: 30000 });
  page = await app.firstWindow({ timeout: 30000 });
  // Only the external CLI is a fixture. Electron reads and clears the same config
  // file and sends project/workspace requests to the loopback server over HTTP.
  await page.exposeFunction("desktopSmokeCli", async args => {
    const config = await readJson(configFile);
    let data;
    if (args[0] === "config" && args[1] === "set" && args[2] === "--api-key") {
      assert.ok([token, otherToken].includes(args[3]));
      await writeFile(configFile, JSON.stringify({ ...config, api_key: args[3] }));
      data = {};
    } else if (args[0] === "identity") {
      const account = accounts.get("Bearer " + config.api_key);
      data = { identity: { valid: Boolean(account), owner_id: account?.owner_id, email: account?.email } };
    } else if (args[0] === "proxy-traffic") {
      data = { proxy_traffic: { limited: false, used_bytes: 0 } };
    } else {
      return { code: 1, stdout: "", stderr: "CLI command unavailable in the local fixture: " + args[0] };
    }
    return { code: 0, stdout: JSON.stringify({ ok: true, data }), stderr: "" };
  });
  page.setDefaultTimeout(15000);
  await page.locator("#app-sidebar").waitFor({ timeout: 60000 });
  await page.evaluate(async () => (await import("/src/lib/interfaceLanguage.ts")).selectInterfaceLanguage("en"));
  const optionalUpdate = page.getByRole("dialog", { name: "Browser toolset update available" });
  await page.addLocatorHandler(optionalUpdate, () => optionalUpdate.getByRole("button", { name: "Later" }).click());
  await (await openAccount(page)).getByRole("button", { name: "Sign in", exact: true }).waitFor();
  assert.equal(await accountLabel(page), "");
  console.log("Signed-out profile offers the browser sign-in action.");
  await page.goto(vite.resolvedUrls.local[0] + "?preview=main");
  await page.locator("#app-sidebar").waitFor();
  // Arrange an already paired, empty QA account. From here the real startup effect,
  // renderer, preload, IPC and project-sync HTTP code handle every user action.
  await page.evaluate(async () => {
    const { useStore } = await import("/src/store.ts");
    useStore.setState(state => ({
      accountOwnerId: "desktop-smoke", accountEmail: "qa@example.test", nextctlAvailable: true, workspacesLoaded: true,
      workspaces: [], activeWorkspaceId: undefined, conversations: [], workspaceSetupRequired: true,
      workspaceSetupAuto: "pending", runtime: { ...state.runtime, [state.agentId]: { ...state.runtime[state.agentId], ready: true, loggedIn: true } }
    }));
  });
  const gate = page.locator("form.workspace-setup-card");
  await gate.getByRole("heading", { name: "Create your workspace" }).waitFor();
  const outage = gate.getByRole("alert").getByText("Workspace sync is temporarily unavailable. Try again in a few minutes.", { exact: true });
  await outage.waitFor();
  assert.deepEqual(failedCreates, ["My workspace"]);
  const name = "QA workspace";
  const field = gate.getByRole("textbox", { name: /Workspace name/ });
  assert.equal(await field.inputValue(), "My workspace");
  await field.fill(name);
  await gate.getByRole("button", { name: "Continue", exact: true }).click();
  await outage.waitFor();
  assert.equal(await field.inputValue(), name);
  assert.deepEqual(failedCreates, ["My workspace", name]);
  assert.equal(records.workspaces.size, 0);
  workspaceOutage = false;
  await gate.getByRole("button", { name: "Continue", exact: true }).click();
  await gate.waitFor({ state: "detached" });
  assert.equal(await activeWorkspace(page), name);
  assert.deepEqual([...records.workspaces.values()].map(item => item.name), [name]);
  assert.equal(await accountLabel(page), "qa@example.test");
  console.log("First workspace: HTTP 502, service outage message, successful retry.");

  await createProject(page, "Research");
  await createWorkspace(page, "Second QA workspace");
  assert.deepEqual(await projectNames(page), []);
  assert.deepEqual(await profileNames(page), []);
  await switchWorkspace(page, name);
  assert.deepEqual(await projectNames(page), ["Research"]);
  await switchWorkspace(page, "Second QA workspace");
  await deleteCurrentWorkspace(page);
  await waitFor(async () => await activeWorkspace(page) === name, "the first workspace to become active");
  assert.deepEqual(await workspaceNames(page), [name]);
  assert.deepEqual([...records.workspaces.values()].map(item => item.name), [name]);
  console.log("Projects and workspaces: create, switch, isolate content, delete.");

  // Nothing on the server can supply this draft on a later login.
  const draft = "Unsynced owner draft";
  rejectOwnerSync = true;
  await createProject(page, draft);
  const activeChats = path.join(data, "app", "conversations.json");
  let originalDraft;
  await waitFor(async () => {
    originalDraft = (await readJson(activeChats)).find(project => project.title === draft);
    return Boolean(originalDraft);
  }, "the offline project to be saved on disk");
  const signOut = page.locator("#app-sidebar").getByRole("button", { name: "Sign out", exact: true });
  const denialsBeforeClick = rejectedProjectLists;
  await signOut.click();
  await signOut.waitFor({ state: "detached" });
  await (await openAccount(page)).getByRole("button", { name: "Sign in", exact: true }).waitFor();
  assert.ok(rejectedProjectLists > denialsBeforeClick, "sign-out must attempt project sync and receive HTTP 401");
  assert.equal(Object.hasOwn(await readJson(configFile), "api_key"), false);
  assert.deepEqual(await readJson(activeChats), []);
  assert.ok(![...records.projects.values()].some(project => project.title === draft));
  rejectOwnerSync = false;

  // A fresh renderer discards the previous account's in-memory state. Login
  // itself must restore from disk and sync using the newly selected credential.
  async function signInAs(key, email) {
    await page.goto(vite.resolvedUrls.local[0] + "?preview=login");
    const error = await page.evaluate(async key => {
      const { useStore } = await import("/src/store.ts");
      const { settingsStorage } = await import("/src/lib/settingsStorage.ts");
      const { saveOnboardingCompletion } = await import("/src/lib/onboarding.ts");
      saveOnboardingCompletion(settingsStorage);
      // This profile already has an agent connected, independently of the
      // Nextbrowser account being paired. Keep the agent setup dialog out of this flow.
      useStore.setState(state => ({ nextctlAvailable: true, runtime: { ...state.runtime,
        [state.agentId]: { ...state.runtime[state.agentId], ready: true, loggedIn: true } } }));
      await useStore.getState().login(key);
      return useStore.getState().loginError;
    }, key);
    assert.equal(error, undefined);
    assert.equal(await accountLabel(page), email);
  }
  await signInAs(otherToken, "other-account@example.test");
  assert.deepEqual(await workspaceNames(page), [otherWorkspace.name]);
  assert.deepEqual(await projectNames(page), []);
  assert.deepEqual(await readJson(activeChats), []);
  await signOut.click();
  await signOut.waitFor({ state: "detached" });
  assert.equal(otherRecords.projects.size, 0, "the second account must never receive the owner's draft");
  await signInAs(token, "qa@example.test");
  assert.equal(await activeWorkspace(page), name);
  assert.ok((await projectNames(page)).includes(draft), "owner sees the recovered draft");
  assert.deepEqual((await readJson(activeChats)).find(project => project.id === originalDraft.id), originalDraft);
  assert.deepEqual(records.projects.get(originalDraft.id)?.document, originalDraft, "owner synced the original draft");
  console.log("Sign out: project sync returned HTTP 401, credential cleared, draft isolated from the second account and restored to its owner.");
} catch (error) {
  if (page && !page.isClosed()) {
    const out = path.join(root, "e2e-out", "desktop-smoke");
    await mkdir(out, { recursive: true });
    await page.screenshot({ path: path.join(out, "failure.png"), timeout: 5000 }).catch(() => {});
  }
  throw error;
} finally {
  try { await app?.close(); } finally {
    await vite?.close();
    core.closeAllConnections();
    await new Promise(resolve => core.close(resolve));
    await rm(data, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  }
}
