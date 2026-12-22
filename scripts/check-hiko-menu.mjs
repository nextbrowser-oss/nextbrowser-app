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
  page.setDefaultTimeout(15000);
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
        if (command === "browser_runtime_update_install_status") return { status: "idle" };
        if (command === "browser_runtime_check_for_updates" || command === "browser_runtime_update_status") return { status: "idle", runtimes: [] };
        if (command.endsWith("_list") || command.endsWith("_active_sessions")) return [];
        if (command === "github_star_status") return { eligible: false };
        return {};
      },
    };
  });
  await page.goto(url + "/?preview=main");
  const root = page.locator("#live-tab-chat");
  await root.waitFor({ timeout: 15000 });
  await page.getByRole('button', {name: /^Настройки(?:,|$)/}).first().click();
  await page.getByRole('tab', {name: 'Темы', exact:true}).click();
  await page.getByRole('button', {name:'Цвет стекла', exact:true}).click();
  const palette = page.locator('.color-studio');
  assert.equal(await palette.evaluate(el => el.matches('.shared-popover') && !el.closest('[aria-modal=true]')), true);
  const entry = palette.locator('.studio-entry');
  const suggested = palette.locator('.studio-suggested button');
  assert.ok(await suggested.count() > 0, 'suggest active theme colors even before the first edit');
  const choice = await suggested.first().getAttribute('aria-label');
  await suggested.first().click();
  assert.equal(await entry.getByRole('textbox').inputValue(), choice.slice(0, 7));
  await entry.getByRole('button', {name:'RGB', exact:true}).click();
  const rgb = entry.getByRole('textbox', {name:'RGB'});
  await rgb.fill('rgb(41, 60, 96)');
  await entry.getByRole('button', {name:'HEX', exact:true}).click();
  assert.equal(await palette.getByLabel('HEX').inputValue(), '#293C60');
  await entry.getByRole('button', {name:'RGB', exact:true}).click();
  assert.equal(await rgb.inputValue(), '41, 60, 96');
  await rgb.fill('300, 10, 20');
  assert.equal(await palette.locator('.studio-apply').isDisabled(),true);
  await rgb.fill('0, 0, 0');
  await entry.getByRole('button', {name:'HEX', exact:true}).click();
  assert.equal(await palette.getByLabel('HEX').inputValue(), '#000000');
  const wheel = palette.locator('.studio-wheel');
  const boxWheel = await wheel.boundingBox();
  assert.ok(boxWheel);
  await wheel.click({position:{x:boxWheel.width/2,y:7}});
  await wheel.click({position:{x:boxWheel.width/2,y:boxWheel.height/2}});
  assert.match(await palette.getByLabel('HEX').inputValue(), /^#BF4040$/);
  const grid = palette.locator('.studio-swatches');
  assert.equal(await grid.evaluate(el => getComputedStyle(el).gap),'0px');
  await palette.getByRole('button', {name:'Nord', exact:true}).click();
  await palette.getByRole('button', {name:'#88C0D0', exact:true}).click();
  assert.equal(await palette.getByLabel('HEX').inputValue(), '#88C0D0');
  await entry.getByRole('button', {name:'RGB', exact:true}).click();
  await rgb.fill('32, 56, 46');
  await palette.getByRole('slider', {name:'Прозрачность'}).fill('32');
  await palette.getByRole('button', {name:'Применить'}).click();
  const blur = page.getByRole('slider', {name:/Размытие фона/});
  await blur.press('End');
  await page.keyboard.press('Escape');
  await page.reload();
  await root.waitFor({timeout:15000});
  await page.getByRole('button', {name:/^Настройки(?:,|$)/}).first().click();
  await page.getByRole('tab', {name:'Темы', exact:true}).click();
  await page.getByRole('button', {name:'Цвет стекла', exact:true}).click();
  const recent = palette.locator('.studio-history button');
  assert.equal(await palette.locator('.studio-history + .studio-entry + .studio-books').count(), 1);
  assert.equal(await entry.getByRole('textbox').count(), 1);
  await entry.getByRole('button', {name:'RGB', exact:true}).click();
  assert.equal(await rgb.inputValue(), '32, 56, 46');
  await entry.getByRole('button', {name:'HEX', exact:true}).click();
  assert.equal(await palette.getByRole('slider', {name:'Прозрачность'}).inputValue(),'32');
  assert.equal(await recent.count(),1);
  assert.equal(await recent.first().getAttribute('aria-pressed'),'true');
  // Changing the wheel without Apply must not create a history entry.
  await palette.getByLabel('HEX').fill('#abcdef');
  await page.getByRole('tab', {name:'Темы', exact:true}).click();
  await palette.waitFor({state:'hidden'});
  const trigger = page.getByRole('button', {name:'Цвет стекла', exact:true});
  await trigger.click();
  assert.equal(await recent.count(),1);
  assert.equal(await palette.getByLabel('HEX').inputValue(),'#20382E');
  await palette.getByLabel('HEX').fill('#a799be');
  await palette.getByRole('button', {name:'Применить'}).click();
  await trigger.click();
  assert.equal(await recent.count(),2);
  await recent.last().click();
  assert.equal(await palette.getByLabel('HEX').inputValue(),'#20382E');
  await palette.getByRole('button', {name:'Применить'}).click();
  await trigger.click();
  assert.equal(await recent.count(),2);
  await palette.getByLabel('HEX').fill('#336699');
  await palette.getByRole('slider', {name:'Прозрачность'}).fill('0');
  await recent.first().click();
  assert.equal(await palette.getByLabel('HEX').inputValue(),'#20382E');
  assert.equal(await palette.getByRole('slider', {name:'Прозрачность'}).inputValue(),'32');
  await page.keyboard.press('Escape');
  await palette.waitFor({state:'hidden'});
  await page.getByRole('tab', {name:'Темы', exact:true}).waitFor();
  await page.setViewportSize({width:420,height:510});
  await trigger.click();
  assert.ok(await palette.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth;
  }));
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1536,height:920});
  await page.keyboard.press('Escape');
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
  await page.evaluate(async () => {
    const {useStore} = await import('/src/store.ts');
    const s = useStore.getState();
    useStore.setState({ profiles: [{name: 'hiko-profile', display_name: 'Hiko Demo', country: 'DE', proxy_mode: 'managed'}],
      statuses: {'hiko-profile': 'stopped'}, loadProxyCountries: async () => {}, loadPersonalProxies: async () => {},
      workspaces: s.workspaces.map(w => ({...w, profileNames:['hiko-profile'], profileToolsets:{'hiko-profile':'camoufox'}})) });
  });
  await add.click();
    await picker.locator('[data-picker=session]').hover();
    // A filtered ancestor prevents the nested list from blurring the underlying page.
    const glass = await picker.locator('.new-tab-search').evaluate(el => ({
      parent: getComputedStyle(el.parentElement).backdropFilter,
      panel: getComputedStyle(el).backdropFilter,
      base: getComputedStyle(el.parentElement, '::before').backdropFilter,
    }));
    const styles = await picker.locator('.new-tab-search').evaluate(el => {
      const surface = css => [css.backgroundColor, css.backdropFilter, css.boxShadow];
      return [surface(getComputedStyle(el)), surface(getComputedStyle(el.parentElement, '::before')),
        surface(getComputedStyle(document.querySelector('.chat-composer-dock .composer')))];
    });
    assert.deepEqual(styles[0], styles[2]);
    assert.deepEqual(styles[1], styles[2]);
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--glass-opacity')), '68%');
    assert.match(glass.panel, /blur\(60px\)/);
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--glass-inverse-solid')), '#20382e');
    assert.equal(glass.parent, 'none');
    assert.match(glass.panel, /blur\(/);
    assert.match(glass.base, /blur\(/);
    await picker.getByRole('combobox').fill('план');
    assert.equal(await picker.getByRole('option').count(), 1);
    await picker.getByRole('combobox').press('Enter');
    await picker.waitFor({state:'hidden'});
    await add.click();
    await picker.locator('[data-picker=process]').hover();
    await picker.getByRole('combobox').fill('demo');
    await picker.getByRole('option', {name:'Hiko Demo'}).click();
  const profileTab = page.locator('#live-tab-live');
  await profileTab.getByText('Hiko Demo').waitFor();
  await profileTab.click({button:'right'});
  await menu.getByText('Настройки профиля').click();
  const editor = page.locator('.profile-connection-editor');
  await editor.waitFor();
  assert.match(await editor.innerText(), /Camoufox/);
  assert.match(await editor.innerText(), /Hiko Demo/);
  assert.match(await editor.innerText(), /Germany/);
  assert.match(await editor.innerText(), /Управляемый прокси/);
  console.log('Named process, picker search, profile settings and country OK');
  await page.keyboard.press('Escape');
  await editor.waitFor({state:'hidden'});
  assert.deepEqual(errors, []);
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