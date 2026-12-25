import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";
import { createServer } from "vite";

// Render the real workspace in an isolated, hidden Electron window. No system
// browser, user profile, real IPC credentials or external network is involved.
const rootDir = fileURLToPath(new URL('../', import.meta.url));
const data = await mkdtemp(path.join(tmpdir(), 'nextbrowser-tabs-'));
let host, vite, page;
// Hidden native windows may not get compositor frames on Windows. Screenshots
// are optional artifacts; every interaction below has its own DOM assertion.
const capture = async (options) => {
  if (process.env.NEXTBROWSER_TABS_SCREENSHOTS === '1') await page.screenshot(options);
};
try {
  vite = await createServer({ root: rootDir, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const env = { ...process.env, NB_TABS_TEST_ORIGIN: url };
  delete env.ELECTRON_RUN_AS_NODE;
  host = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'),
    args: [path.join(rootDir, 'e2e/fixtures/session-tabs-window.cjs'), '--user-data-dir=' + data], env });
  page = await host.firstWindow();
  await page.setViewportSize({ width: 1536, height: 920 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => route.request().url().startsWith(url) || route.request().url().startsWith("data:") ? route.continue() : route.abort());
  page.setDefaultTimeout(5000);
  await mkdir("e2e-out", { recursive: true });
  await page.addInitScript(() => {
    localStorage.setItem("nextbrowser.theme", "dark");
    localStorage.setItem("nextbrowser.appearance.liveDock.v1", JSON.stringify({
      axis: "x", percent: 50, first: { tabs: ["chat", "projects"] }, second: { tabs: ["live"] },
    }));
    localStorage.setItem("nextbrowser.interfaceLanguage", "ru");
    window.nextbrowser = {
      customWindowControls: true, on() { return () => {}; },
      async invoke(command) {
        if (command === "app_platform") return { platform: "win32", arch: "x64" };
        if (command === "app_update_status") return { status: "not-available" };
        if (command === "browser_runtime_update_status") return { status: "idle", runtimes: [] };
        if (command.endsWith("_list") || command.endsWith("_active_sessions")) return [];
        if (command === "github_star_status") return { eligible: false };
        return {};
      },
    };
  });
  await page.goto(url + "/?preview=main");
  const root = page.locator("#live-tab-chat");
  await root.waitFor({ timeout: 15000 });
  const first = await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts');
    const s = useStore.getState();
    const current = s.activeConversation();
    window.sent = [];
    useStore.setState({
      runtime: { ...s.runtime, [current.agent]: { ...s.runtime[current.agent], ready: true, loggedIn: true } },
      enqueue: (text, chip, id) => window.sent.push({ text, id }),
      recheckLogin: async () => {},
    });
    s.renameSession(current.id, "План поездки");
    s.openLiveSession();
    return current.id;
  });
  const pill = root.locator('xpath=ancestor::header');
  const add = pill.locator('.live-new-session');
  const picker = page.locator('.new-tab-menu');
  async function createSession(button = add) {
    await button.click();
    await picker.getByRole('button', { name: 'Новый сеанс', exact: true }).click();
  }
  const primary = page.locator("#live-side-chat .composer textarea");
  const secondary = page.locator('[id^="live-side-session:"] .composer textarea');
  const extra = page.locator('[id^="live-tab-session:"]');
  const menu = page.locator('.dock-tab-menu');
  const positions = menu.locator('.dock-tab-choices');
  const choose = pos => positions.locator('[data-position="' + pos + '"]');
  async function popup(tab) {
    await tab.click({button:"right"});
    await menu.locator('[aria-haspopup=menu]').hover();
    await positions.waitFor();
  }
  await page.locator("#live-tab-live").waitFor();
  assert.equal(await root.innerText(), "План поездки");
  await primary.fill("Первый черновик");
  assert.equal(await page.locator('.main-view-navigation,.chat-project-title').count(), 0);
  await add.click();
  await picker.waitFor();
  assert.equal(await extra.count(), 0);
  await picker.getByRole('button', {name:'Новый проект',exact:true}).click();
  await page.locator('#project-create-title').waitFor();
  await page.keyboard.press('Escape');
  await add.click();
  await picker.getByRole('button', {name:'Профиль браузера',exact:true}).click();
  await page.locator('.profile-create-dialog').waitFor();
  await page.keyboard.press('Escape');
  await createSession();
  await extra.waitFor();
  assert.equal(await extra.getAttribute("aria-selected"), "true");
  assert.equal(await extra.innerText(), "Session 2");
  assert.equal(await pill.locator('[role=tab]').last().innerText(), "Session 2");
  assert.ok((await extra.boundingBox()).x < (await add.boundingBox()).x);
  assert.equal(await secondary.inputValue(), "");
  await secondary.fill("Второй черновик");
  assert.equal(await root.locator('..').locator('.live-tab-close,.session-name-trigger').count(), 0);
  assert.equal(await extra.locator('..').locator('.live-tab-close,.session-name-trigger').count(), 2);
  const circle = await extra.locator('..').locator('.live-tab-close').evaluate(button => {
    const css = getComputedStyle(button);
    return [button.clientWidth, button.clientHeight, css.borderRadius];
  });
  assert.deepEqual(circle, [18,18,'50%']);
  await add.click();
  await picker.waitFor();
  await capture({ path: "e2e-out/tab-picker.png" });
  await page.keyboard.press('Escape');
  await pill.locator('.session-name-trigger').click();
  await pill.locator('input').fill("Билеты");
  await capture({ path: "e2e-out/tab-editor.png" });
  await pill.locator('input').press("Enter");
  const second = await page.evaluate(async () => (await import("/src/store.ts")).useStore.getState().activeConversation().id);
  assert.notEqual(first, second);
  await root.click();
  assert.equal(await primary.inputValue(), "Первый черновик");
  await extra.click();
  assert.equal(await secondary.inputValue(), "Второй черновик");
  await popup(extra);
  assert.ok((await positions.boundingBox()).x > (await menu.boundingBox()).x);
  await choose("bottom").hover();
  await page.locator(".menu-preview").waitFor();
  await capture({ path: "e2e-out/tabs-menu.png" });
  await page.keyboard.press("Escape");
  assert.equal(await menu.count(), 0);
  for (const pos of ["bottom", "top", "left", "right"]) {
    await popup(extra);
    await choose(pos).click();
    await primary.waitFor();
    await secondary.waitFor();
    const a = await primary.boundingBox(), b = await secondary.boundingBox();
    assert.ok(({bottom: a.y < b.y, top: a.y > b.y, left: a.x > b.x, right: a.x < b.x})[pos], pos);
    if (pos === "bottom") {
      await capture({ path: "e2e-out/tabs-split.png" });
      await primary.press("Enter");
      await secondary.press("Enter");
      assert.deepEqual(await page.evaluate(() => window.sent), [
        { text: "Первый черновик", id: first }, { text: "Второй черновик", id: second },
      ]);
    }
    await popup(extra);
    await choose("center").click();
    await pill.locator('[id^="live-tab-session:"]').waitFor();
    assert.equal(await primary.isVisible(), false);
  }
  await extra.click({button:"right"});
  await menu.locator('.dock-tab-actions button').last().click();
  assert.equal(await extra.count(), 0);
  await page.evaluate(async id => (await import("/src/store.ts")).useStore.getState().selectConversation(id), second);
  await extra.waitFor();
  assert.equal(await extra.innerText(), "Билеты");
  await pill.locator('.live-tab-close').click();
  assert.equal(await extra.count(), 0);
  await page.evaluate(async id => (await import("/src/store.ts")).useStore.getState().selectConversation(id), second);
  await extra.waitFor();
  for (let i = 0; i < 7; i++) await createSession();
  assert.equal(await extra.count(), 8);
  await page.setViewportSize({width: 920, height: 720});
  await createSession();
  const last = await extra.last().boundingBox(), plus = await add.boundingBox();
  assert.ok(last.x + last.width < plus.x && last.x >= (await pill.boundingBox()).x);
  await popup(extra.last());
  await page.mouse.click(300, 450);
  assert.equal(await menu.count(), 0);
  const other = await page.evaluate(async () => {
    const state = (await import("/src/store.ts")).useStore.getState();
    const session = state.activeConversation();
    const other = state.conversations.find(item => !item.projectId && item.id !== session.projectId && item.workspaceId === session.workspaceId);
    state.selectConversation(other.id);
    return other.id;
  });
  assert.equal(await extra.count(), 0);
  await page.evaluate(async id => (await import("/src/store.ts")).useStore.getState().selectConversation(id), second);
  await extra.first().waitFor();
  assert.equal(await extra.count(), 9);
  assert.equal(await extra.first().getAttribute("aria-selected"), "true");
  await page.evaluate(async id => {
    const state = (await import("/src/store.ts")).useStore.getState();
    state.selectConversation(id);
    state.setTab("chat");
  }, other);
  await page.locator("#live-tab-live").waitFor({state: "hidden"});
  const title = await root.innerText();
  assert.equal(await page.locator(".live-tab-entry").count(), 1);
  await page.setViewportSize({width: 1280, height: 830});
  await add.click();
  await picker.waitFor();
  await capture({path: "e2e-out/tab-create.png", clip: {x: 47, y: 0, width: 530, height: 390}});
  await page.keyboard.press("Escape");
  await pill.locator('.session-name-trigger').click();
  await pill.locator('input').fill("Редактирование");
  await pill.locator('button[type=button][aria-label="Отменить переименование"]').click();
  assert.equal(await root.innerText(), title);
  await pill.locator('.session-name-trigger').click();
  await pill.locator('input').fill("   ");
  assert.equal(await pill.locator('.session-name-form button[type=submit]').isDisabled(), true);
  await page.keyboard.press("Escape");
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; document.documentElement.style.colorScheme = "light"; });
  await pill.locator('.session-name-trigger').click();
  await pill.locator('input').fill("Маршрут на выходные");
  await capture({path: "e2e-out/tab-rename-light.png", clip: {x: 47, y: 0, width: 460, height: 86}});
  await page.mouse.click(580, 175);
  assert.equal(await root.innerText(), "Маршрут на выходные");
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; document.documentElement.style.colorScheme = "dark"; });
  await pill.locator('.session-name-trigger').click();
  await pill.locator('input').fill(title);
  await pill.locator('input').press("Enter");
  await pill.locator('.live-tab-close').click();
  const emptyAdd = page.locator('.app-titlebar .empty-tab-workspace .live-new-session');
  const emptyBox = await emptyAdd.boundingBox();
  assert.ok(emptyBox && emptyBox.x > (await page.locator('#app-sidebar').boundingBox()).width && emptyBox.y + emptyBox.height <= 40, 'last tab leaves + inside the caption');
  await emptyAdd.click();
  await picker.getByRole('button', {name:title, exact:true}).click();
  await root.waitFor();
  assert.equal(await root.innerText(), title);
  await createSession();
  await root.click();
  await pill.locator('.live-tab-close').click();
  assert.equal(await root.count(), 0);
  await extra.waitFor();
  await extra.locator('..').locator('.live-tab-close').click();
  await root.waitFor();
  await popup(root);
  await choose("left").click();
  const live = page.locator("#live-tab-live");
  await live.waitFor();
  assert.ok((await root.boundingBox()).x < (await live.boundingBox()).x);
  await createSession(live.locator('xpath=ancestor::header').locator('.live-new-session'));
  await extra.waitFor();
  assert.equal(await live.locator('xpath=ancestor::header').locator('[id^="live-tab-session:"]').count(), 1);
  assert.deepEqual(errors, []);
  console.log("Session tabs passed: creation, titles, independent drafts and sends, split preview, four directions, regroup, restore and overflow.");
} catch (error) {
  if (page) {
    await capture({ path: "e2e-out/tabs-failed.png" }).catch(() => {});
    console.error((await page.locator("body").innerText()).slice(0, 800));
  }
  throw error;
} finally {
  try { await host?.close(); }
  finally {
    await vite?.close();
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  }
}
