import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
const failedCreates = [];
let workspaceOutage = true;
const core = createServer(async (request, response) => {
  const send = (code, value) => {
    response.writeHead(code, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  const match = /^\/v1\/(workspaces|projects)(?:\/([^/?]+))?$/.exec(request.url);
  if (!match) return send(404, {});
  if (request.headers.authorization !== "Bearer " + token) return send(401, {});
  const [, collection, id] = match;
  const items = records[collection];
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
  items.set(id, { ...input, id, revision: revision + 1 });
  send(200, { revision: revision + 1 });
});

let vite, app, page;
try {
  await new Promise((resolve, reject) => core.once("error", reject).listen(0, "127.0.0.1", resolve));
  const endpoint = "http://127.0.0.1:" + core.address().port;
  const config = path.join(data, "runtime", "config");
  await mkdir(config, { recursive: true });
  await writeFile(path.join(config, "config.json"), JSON.stringify({ api_key: token, api_base_url: endpoint }));
  vite = await createVite({ root, server: { host: "127.0.0.1", port: 0, strictPort: false }, logLevel: "error" });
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
  page.setDefaultTimeout(15000);
  await page.locator("#app-sidebar").waitFor();
  await page.evaluate(async () => (await import("/src/lib/interfaceLanguage.ts")).selectInterfaceLanguage("en"));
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
