import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { _electron } from 'playwright-core';
import { APP_SETTINGS_FILE, createAppSettings } from '../electron/app-settings.cjs';

// A fresh development profile; no account, browser profile or network credentials are used.
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const profile = await mkdtemp(path.join(tmpdir(), 'nb-visual-qa-'));
const userData = path.join(profile, 'app');
const env = { ...process.env, NEXTBROWSER_DEV_DATA_ROOT: profile, NBC_AUTO_UPDATE: '0', NEXTBROWSER_ERROR_REPORTING: '0', NEXTBROWSER_DEVICE_REPORTING: '0', NEXTBROWSER_SMOKE_LAUNCH: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
let app;
try {
  // The first renderer reconciles its cache with the main process before preview navigation.
  const seed = { 'nextbrowser.interfaceLanguage': 'ru', 'nextbrowser.theme': 'light' };
  const settings = createAppSettings({ file: path.join(userData, APP_SETTINGS_FILE) });
  await settings.update({ values: seed, migrated: Object.keys(seed) });
  app = await _electron.launch({ args: [root, '--user-data-dir=' + userData], executablePath: createRequire(import.meta.url)('electron'), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const update = page.locator('.runtime-update-prompt[aria-labelledby="runtime-update-title"]');
  await page.addLocatorHandler(update, () => update.getByRole('button', { name: /^(Позже|Later)$/ }).click());
  const url = new URL('dist/index.html', new URL('../', import.meta.url));
  url.searchParams.set('preview', 'main');
  await page.goto(url.href);
  await page.locator('html[data-theme]').waitFor({ state: 'attached' });
  const preferences = await page.evaluate(() => window.nextbrowser.readSettings().values);
  assert.equal(preferences['nextbrowser.interfaceLanguage'], 'ru');
  assert.equal(preferences['nextbrowser.theme'], 'light');
  // Runtime update availability can change the button label and opening tab.
  async function openGeneral() {
    await page.getByRole('button', { name: /^Настройки(?:,|$)/ }).click();
    await page.getByRole('tab', { name: 'Основные', exact: true }).click();
  }
  await openGeneral();
  const rail = page.locator('.settings-rail');
  const language = page.getByRole('combobox', { name: 'Язык интерфейса' });
  await language.waitFor();
  assert.equal(await language.evaluate(el => el.classList.contains('shared-select-trigger--field')), true);
  async function verifySettings(theme) {
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    const values = await rail.evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth, item: el.querySelector('#settings-tab-privacy').getBoundingClientRect().right, edge: el.getBoundingClientRect().right }));
    assert.ok(values.scroll <= values.client + 1, JSON.stringify(values));
    assert.ok(values.item <= values.edge + 1, JSON.stringify(values));
    const colors = await language.evaluate(el => { const probe = document.createElement('span'); probe.style.color = 'var(--text)'; el.parentElement.append(probe); const result = { foreground: getComputedStyle(el).color, text: getComputedStyle(probe).color }; probe.remove(); return result; });
    assert.equal(colors.foreground, colors.text, JSON.stringify(colors));
  }
  await verifySettings('light');
  const selectedTab = name => rail.getByRole('tab', { name, exact: true, selected: true });
  await selectedTab('Основные').press('ArrowDown');
  await selectedTab('Темы').press('ArrowUp');
  await selectedTab('Основные').waitFor();
  await page.getByRole('button', { name: 'Закрыть настройки' }).click();
  await page.getByRole('button', { name: 'Переключиться на тёмную тему' }).click();
  await openGeneral();
  await verifySettings('dark');
  await page.getByRole('button', { name: 'Закрыть настройки' }).click();
  async function verifyProxy(theme) {
    await page.getByRole('button', { name: 'Личный прокси' }).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    const search = page.getByRole('searchbox', { name: 'Поиск личных прокси' });
    const placeholder = await search.evaluate(el => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--glass-inverse-muted)';
      el.parentElement.append(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      const style = getComputedStyle(el, '::placeholder');
      return { color: style.color, opacity: style.opacity, expected };
    });
    assert.notEqual(placeholder.opacity, '0');
    assert.equal(placeholder.color, placeholder.expected, `${theme} proxy placeholder uses --glass-inverse-muted`);
    await page.getByRole('button', { name: 'Импортировать прокси' }).click();
    const modal = page.locator('.manual-proxy-modal');
    await modal.waitFor();
    const box = await modal.evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    assert.ok(box.scroll <= box.client + 1, JSON.stringify(box));
    await modal.getByRole('button', { name: 'Закрыть' }).click();
  }
  await verifyProxy('dark');
  await page.getByRole('button', { name: 'Переключиться на светлую тему' }).click();
  await verifyProxy('light');
  await page.getByRole('button', { name: 'Открыть расширения', exact: true }).click();
  await page.getByRole('button', { name: /Открыть мини-приложения/i }).click();
  const description = page.locator('.catalog-card p').first();
  await description.waitFor();
  assert.equal(await description.evaluate(el => getComputedStyle(el).flexShrink), '0');
  const cards = await page.locator('.catalog-card').evaluateAll(items => items.map(card => ({ card: card.getBoundingClientRect().bottom, actions: card.querySelector('.catalog-card-actions').getBoundingClientRect().bottom })));
  assert.ok(cards.every(({ card, actions }) => actions <= card + 1), JSON.stringify(cards));
  console.log('PASS: settings rail, field select, keyboard navigation, proxy input and bulk modal in both themes; catalog description in isolated Electron preview');
} finally {
  try { await app?.close(); }
  finally { await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); }
}
