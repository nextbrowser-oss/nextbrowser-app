import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { createServer } from 'vite';
import sources from '../electron/personal-sources.cjs';

const root = path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const fixture = await mkdtemp(path.join(tmpdir(),'nb-account-ui-'));
const scanEnv = {LOCALAPPDATA:fixture,APPDATA:fixture,XDG_CONFIG_HOME:fixture,HOME:fixture,USERPROFILE:fixture,
  CODEX_HOME:path.join(fixture,'codex-data'),CLAUDE_CONFIG_DIR:path.join(fixture,'claude-data')};
await mkdir(scanEnv.CLAUDE_CONFIG_DIR,{recursive:true});
await writeFile(path.join(scanEnv.CLAUDE_CONFIG_DIR,'settings.json'),JSON.stringify({model:'fixture-model'}));
const source = path.join(sources.browserRoots(process.platform,fixture,scanEnv)[0].dir,'Default');
const firefoxRoot = sources.browserRoots(process.platform,fixture,scanEnv).find(s => s.browser === 'Firefox').dir;
await mkdir(path.join(firefoxRoot,'profiles','fixture'),{recursive:true});
await writeFile(path.join(firefoxRoot,'profiles.ini'),'[Profile0]\nName=Research\nPath=profiles/fixture\nIsRelative=1');
await writeFile(path.join(firefoxRoot,'profiles','fixture','sessionstore.js'),JSON.stringify({windows:[{tabs:[{entries:[{url:'https://example.test/'}]}]}]}));
await mkdir(source,{recursive:true});
const { DatabaseSync } = await import('node:sqlite');
const fixtureHistory = new DatabaseSync(path.join(source,'History'));
fixtureHistory.exec('CREATE TABLE urls (id INTEGER); INSERT INTO urls VALUES (1)'); fixtureHistory.close();
await writeFile(path.join(source,'Bookmarks'),JSON.stringify({version:1,roots:{bookmark_bar:{type:'folder',id:'1',children:[{type:'url',name:'Test',url:'https://example.test/'}]}}}));
const modules = await realpath(path.join(root,'node_modules'));
const server = await createServer({root,server:{host:'127.0.0.1',port:0,fs:{allow:[root,modules]}},logLevel:'error'});
let app;
try {
  await server.listen();
  const url = server.resolvedUrls.local[0] + '?preview=main';
  const env = {...process.env,VITE_DEV_SERVER_URL:url,NEXTBROWSER_DEV_DATA_ROOT:fixture,NEXTBROWSER_SMOKE_LAUNCH:'1',NBC_AUTO_UPDATE:'0',NEXTBROWSER_ERROR_REPORTING:'0',NEXTBROWSER_DEVICE_REPORTING:'0'};
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({args:[root,'--user-data-dir=' + path.join(fixture,'app')],executablePath:createRequire(import.meta.url)('electron'),env,timeout:20000});
  const page = await app.firstWindow({timeout:20000});
  page.setDefaultTimeout(14000);
  await page.locator('.app > .sidebar').waitFor();
  await app.evaluate((_electron,env) => { Object.assign(process.env,env); },scanEnv);
  await page.evaluate(async () => {
    await (await import('/src/lib/interfaceLanguage.ts')).selectInterfaceLanguage('en');
    const {useStore} = await import('/src/store.ts');
    useStore.setState({accountOwnerId:'account-ui-fixture'});
  });
  const firstRailButton = page.locator('#app-sidebar').getByRole('button').first();
  const projectSwitch = page.locator('#live-tab-chat');
  await page.locator('.live-new-session').click();
  await page.locator('.new-tab-menu').getByRole('button',{name:'Automation', exact:true}).click();
  await page.locator('.automation-studio').waitFor();
  for (const tab of ['guide','skills','mini-apps','live','usage','account']) {
    await page.evaluate(async tab => {
      (await import('/src/store.ts')).useStore.getState().setTab(tab);
      await new Promise(requestAnimationFrame);
    },tab);
    assert.equal(await page.locator('.main-view-navigation,.content > .tabbar,.content > .divider').count(),0,tab);
  }
  await page.getByRole('button',{name:'Back to main view'}).click();
  await projectSwitch.waitFor();
  assert.equal(await firstRailButton.getAttribute('aria-label'),'Open Profile');
  await firstRailButton.click();
  await page.getByRole('heading',{name:'My account'}).waitFor();
  assert.equal(await firstRailButton.getAttribute('aria-current'),'page');
  // The fixture still has traffic. Opening pricing must not send an invitation or initiate checkout.
  await app.evaluate(({shell}) => {
    globalThis.__pricingLinks = [];
    globalThis.__savedOpenExternal = shell.openExternal;
    shell.openExternal = async url => { globalThis.__pricingLinks.push(url); };
  });
  try {
    await page.getByRole('button',{name:'Buy traffic in NodeMaven',exact:true}).click();
    await page.getByText('NodeMaven pricing opened. After checkout, return here and refresh your usage.',{exact:true}).waitFor();
    assert.deepEqual(await app.evaluate(() => globalThis.__pricingLinks), ['https://dashboard.nodemaven.com/pricing?tab=MONTHLY_PLANS']);
  } finally {
    await app.evaluate(({shell}) => {
      shell.openExternal = globalThis.__savedOpenExternal;
      delete globalThis.__savedOpenExternal;
      delete globalThis.__pricingLinks;
    });
  }
  assert.equal(await page.getByRole('button',{name:/interface size/i}).count(),0);
  await page.getByRole('heading',{name:'Time in Nextbrowser'}).waitFor();
  await page.getByRole('heading',{name:'Visits',exact:true}).waitFor();
  assert.equal(await page.locator('.account-trend svg:visible').count(),2);
  assert.equal(await page.locator('.account-trend g[tabindex]').count(),2, 'each chart shows its one recorded day');
  assert.equal(await page.locator('.tabbar:visible,.main-view-navigation:visible,.content > .divider:visible').count(),0);
  const charts = page.locator('.account-profile-summary .account-trend');
  const durationChart = await charts.nth(0).boundingBox();
  const visitChart = await charts.nth(1).boundingBox();
  const reset = await page.getByRole('button',{name:'Reset password'}).boundingBox();
  assert.ok(durationChart.y >= reset.y + reset.height);
  assert.ok(durationChart.height >= 130 && visitChart.height >= 130);
  assert.ok(visitChart.y >= durationChart.y + durationChart.height && Math.abs(visitChart.x - durationChart.x) < 1);
  assert.equal(await charts.getByText('Date',{exact:true}).count(),2);
  await charts.nth(1).getByText('Number of visits',{exact:true}).waitFor();
  await page.evaluate(async () => {
    const { localDay } = await import('/src/lib/accountActivity.ts');
    const { settingsStorage } = await import('/src/lib/settingsStorage.ts');
    const { useStore } = await import('/src/store.ts');
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const first = localDay(yesterday.getTime());
    const today = localDay(Date.now());
    settingsStorage.setItem('nextbrowser.accountActivity.account-history-fixture',JSON.stringify({
      first, onlineSince:today, lastVisit:Date.now(), days:{[first]:{ms:120000,sessions:2},[today]:{ms:60000,onlineMs:240000,sessions:1}},
    }));
    useStore.setState({accountOwnerId:'account-history-fixture',accountCreatedAt:'2024-01-02T00:00:00Z'});
  });
  const visits = page.getByRole('region',{name:'Visits',exact:true});
  await charts.nth(0).getByText('Time (minutes)',{exact:true}).waitFor();
  const timeChart = page.getByRole('region',{name:'Time in Nextbrowser',exact:true});
  assert.equal(await timeChart.locator('.account-series-focus b').innerText(),'3 min 0 s');
  assert.equal(await timeChart.locator('.account-series-online b').innerText(),'4 min 0 s');
  assert.match(await timeChart.locator('.account-online-line').getAttribute('d'),/^\s*M[^L]+$/);
  assert.match(await timeChart.locator('.account-focus-line').getAttribute('d'),/^M.+L/);
  const points = timeChart.locator('g[tabindex]');
  await points.first().focus();
  await page.getByRole('tooltip').filter({hasText:'Not measured'}).waitFor();
  await points.last().hover();
  await page.getByRole('tooltip').filter({hasText:'Time online · 4 min 0 s'}).waitFor();
  assert.equal(await visits.locator('.account-chart-label').allTextContents().then(labels => labels.slice(0,3).join(',')),'0,1,2');
  await visits.getByRole('group',{name:'Visits by day'}).locator('g[tabindex]').first().focus();
  assert.equal(await visits.locator('b').innerText(),'2');
  const summary = page.locator('.account-profile-summary');
  const network = page.getByRole('region',{name:'Control my network data'});
  const signOut = page.locator('#app-sidebar').getByRole('button',{name:'Sign out',exact:true});
  assert.equal(await signOut.innerText(),'');
  assert.ok(await signOut.evaluate(el => el === el.parentElement.lastElementChild));
  assert.equal(await summary.getByRole('button',{name:'Sign out'}).count(),0);
  await signOut.hover();
  await page.getByRole('tooltip').filter({hasText:/^Sign out$/}).waitFor();
  const editPhoto = summary.getByRole('button',{name:'Edit avatar',exact:true});
  const edit = summary.getByRole('button',{name:'Edit display name',exact:true});
  const save = summary.getByRole('button',{name:'Save',exact:true});
  const cancel = summary.getByRole('button',{name:'Cancel',exact:true});
  assert.equal(await summary.locator('input').count(),0);
  const portrait = await summary.locator('.account-avatar').boundingBox();
  const editBox = await editPhoto.boundingBox();
  const details = await summary.locator('.account-identity-data').boundingBox();
  const heading = await summary.getByRole('heading',{name:'My account'}).boundingBox();
  assert.ok(Math.abs(portrait.x - heading.x) < 2 && details.x - portrait.x - portrait.width <= 25);
  assert.ok(portrait.width >= 72 && editBox.width <= 25 && details.x >= portrait.x + portrait.width);
  assert.ok(editBox.x >= portrait.x + portrait.width / 2 && editBox.x + editBox.width <= portrait.x + portrait.width + 1);
  assert.ok(editBox.y >= portrait.y + portrait.height / 2 && editBox.y + editBox.height <= portrait.y + portrait.height + 1);
  const column = await summary.boundingBox();
  const networkBox = await network.boundingBox();
  assert.ok(networkBox.x >= column.x + column.width);
  assert.ok(Math.abs(networkBox.y - column.y) < 1 && Math.abs(networkBox.height - column.height) < 1);
  const accountPage = page.getByRole('region',{name:'Profile',exact:true});
  await accountPage.evaluate(el => { el.style.maxWidth = '620px'; });
  const narrow = await summary.boundingBox();
  assert.ok((await network.boundingBox()).y >= narrow.y + narrow.height);
  await accountPage.evaluate(el => { el.style.removeProperty('max-width'); });
  await network.getByText(/Claude · .*Settings/).waitFor();
  await network.getByText('GitHub',{exact:true}).waitFor();
  assert.ok(await summary.getByRole('button',{name:'Reset password'}).isVisible());
  assert.ok(await summary.getByRole('button',{name:'Change sign-in email'}).isVisible());
  await edit.click();
  assert.ok(await summary.getByLabel('Nickname on this device').evaluate(input => input === document.activeElement));
  assert.equal(await edit.count(),0);
  assert.equal(await summary.locator('form').count(),1);
  const avatarBytes = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    canvas.getContext('2d').fillRect(0, 0, 8, 8);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('Nickname on this device').fill('Local test name');
  await save.hover();
  await page.getByRole('tooltip').filter({hasText:/^Save$/}).waitFor();
  await save.click();
  await page.getByRole('heading',{name:'Local test name'}).waitFor();
  assert.equal(await summary.locator('input').count(),0);
  await editPhoto.click();
  const avatar = page.getByRole('dialog',{name:'Avatar',exact:true});
  await avatar.locator('input[type=file]').setInputFiles({name:'fixture.png', mimeType:'image/png', buffer:Buffer.from(avatarBytes,'base64')});
  await summary.locator('.account-avatar img').waitFor();
  await avatar.getByRole('button',{name:'Save'}).click();
  const savedPhoto = await summary.locator('.account-avatar img').getAttribute('src');
  assert.equal(await firstRailButton.locator('img').getAttribute('src'),savedPhoto);
  await editPhoto.click();
  await avatar.getByRole('button',{name:'Use initials'}).click();
  assert.equal(await summary.locator('.account-avatar img').count(),0);
  await avatar.getByRole('button',{name:'Cancel'}).click();
  await edit.click();
  await summary.getByLabel('Nickname on this device').fill('Discard this name');
  await cancel.hover();
  await page.getByRole('tooltip').filter({hasText:/^Cancel$/}).waitFor();
  await cancel.click();
  await summary.getByRole('heading',{name:'Local test name'}).waitFor();
  assert.equal(await summary.locator('.account-avatar img').getAttribute('src'),savedPhoto);
  assert.equal(await summary.locator('input').count(),0);
  const ranges = page.getByRole('group',{name:'Usage range',exact:true});
  const custom = ranges.getByRole('button',{name:/^Start–end dates/});
  const refresh = page.getByRole('button',{name:'Refresh proxy usage',exact:true});
  assert.equal(await refresh.innerText(),'');
  // The purchase section can push the toolbar below the visible profile.
  await refresh.scrollIntoViewIfNeeded();
  await refresh.hover();
  await page.getByRole('tooltip').filter({hasText:/^Refresh proxy usage$/}).waitFor();
  assert.ok(await refresh.evaluate(el => {
    const style = getComputedStyle(el);
    return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderTopWidth === '0px';
  }));
  assert.equal(await custom.evaluate(el => el.previousElementSibling.textContent),'1 year');
  await custom.click();
  const calendar = page.getByRole('dialog',{name:'Traffic date range'});
  await calendar.waitFor();
  assert.ok(await calendar.evaluate(el => {
    const overlay = el.closest('.task-daterange__popover');
    const root = document.documentElement;
    const originalTheme = root.getAttribute('data-theme');
    try {
      return ['light','dark'].every(theme => {
        root.setAttribute('data-theme',theme);
        const style = getComputedStyle(overlay);
        const rgb = style.backgroundColor.match(/[\d.]+/g).map(Number);
        return Number(style.zIndex) >= 100000 && rgb.slice(0,3).every(channel => channel < 64) &&
          (rgb.length === 3 || rgb[3] >= 0.75) && style.backdropFilter.includes('blur');
      });
    } finally {
      if (originalTheme === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme',originalTheme);
    }
  }));
  for (const target of [calendar.getByRole('button',{name:'Previous month'}), calendar.getByRole('button',{name:'Apply',exact:true})]) {
    assert.ok(await target.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }));
  }
  await calendar.press('Escape');
  assert.equal(await ranges.getByRole('button',{name:'7 days'}).getAttribute('aria-pressed'),'true');
  await custom.click();
  await calendar.getByRole('button',{name:'Previous month'}).click();
  const days = calendar.locator('.task-daterange__cell:not([data-outside-month])');
  await days.filter({hasText:/^3$/}).first().click();
  await days.filter({hasText:/^9$/}).first().click();
  await calendar.getByRole('button',{name:'Apply',exact:true}).click();
  assert.match(await custom.innerText(),/^(\d{2})\/03\/(\d{4}) – \1\/09\/\2$/);
  assert.equal(await custom.getAttribute('aria-pressed'),'true');
  await page.getByRole('button',{name:'All time',exact:true}).click();
  assert.equal(await calendar.count(),0);
  await page.getByRole('button',{name:'Import agent data'}).click();
  await page.getByRole('button',{name:'Claude',exact:true}).click();
  await page.getByRole('switch',{name:'Settings',exact:true}).check();
  await page.getByRole('button',{name:'Import selected',exact:true}).click();
  await page.getByRole('button',{name:/settings.json/}).click();
  const agentItem = page.getByRole('dialog',{name:'settings.json'});
  await agentItem.getByText(/fixture-model/).waitFor();
  await agentItem.getByRole('button',{name:'Close settings.json'}).click();
  await page.getByRole('button',{name:'Close library'}).click();
  await page.getByRole('button',{name:'Import browser data'}).click();
  const list = page.getByRole('list',{name:'Browser profiles on this device'});
  const chrome = list.getByRole('button',{name:/Default Chrome · 2 available/});
  const firefox = list.getByRole('button',{name:/Research Firefox · 1 available/});
  await firefox.waitFor();
  assert.ok(await summary.evaluate(left => Math.abs(left.getBoundingClientRect().height - left.nextElementSibling.getBoundingClientRect().height) < 1));
  assert.ok(await chrome.isVisible());
  assert.equal(await page.locator('.personal-import [role=combobox]').count(),0);
  await firefox.click();
  const tabs = page.getByRole('switch',{name:'Open tabs'});
  await tabs.focus(); await tabs.press('Space'); assert.ok(await tabs.isChecked());
  assert.equal(await page.getByLabel('New personal profile name').inputValue(),'Firefox · Research');
  await chrome.click();
  const bookmarks = page.getByRole('switch',{name:'Bookmarks',exact:true});
  assert.equal(await bookmarks.isChecked(),false);
  assert.ok(await page.getByRole('switch',{name:'Browsing and download history'}).isEnabled());
  assert.ok(await tabs.isDisabled() && !await tabs.isChecked());
  await page.getByLabel('New personal profile name').fill('Local fixture');
  await bookmarks.check();
  await page.getByRole('button',{name:'Import selected data'}).click();
  await page.getByText('Personal · This device',{exact:true}).waitFor();
  const rows = page.locator('.personal-profile-row');
  const actions = rows.first().getByRole('button',{name:'Actions for Local fixture',exact:true});
  const menu = page.getByRole('menu',{name:'Actions for Local fixture',exact:true});
  assert.equal(await rows.first().getByRole('button').count(),1);
  await actions.focus();
  await actions.press('ArrowDown');
  await menu.getByRole('menuitem',{name:'Open profile',exact:true}).waitFor();
  assert.equal(await menu.getByRole('menuitem').count(),await menu.locator('[role=menuitem] svg').count());
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  assert.ok(await actions.evaluate(button => document.activeElement === button));
  assert.match(await page.locator('.personal-profiles [role=status]').innerText(),/Imported: Bookmarks/);
  await list.getByText('Imported',{exact:true}).first().waitFor();
  await page.locator('.personal-data-row').getByText('Imported',{exact:true}).waitFor();
  assert.ok(await bookmarks.isChecked() && await bookmarks.isDisabled());
  await page.getByRole('button',{name:'Close import'}).click();
  const recovery = page.getByRole('region',{name:'Recovery files'});
  await recovery.waitFor();
  const paths = await recovery.locator('code').allTextContents();
  assert.match(paths[0],/\.nbarchive$/); assert.match(paths[1],/\.nbkey$/);
  await app.evaluate(({dialog},files) => { dialog.showOpenDialog = async (_window,opts) => ({canceled:false,filePaths:[files[opts.filters[0].extensions[0] === 'nbkey' ? 1 : 0]]}); },paths);
  await actions.click();
  await menu.getByRole('menuitem',{name:/Scan browser data/}).click();
  await menu.waitFor({state:'hidden'});
  await list.getByText('Imported',{exact:true}).first().waitFor();
  await page.locator('.personal-data-row').getByText('Imported',{exact:true}).waitFor();
  assert.ok(await bookmarks.isChecked() && await bookmarks.isDisabled());
  assert.ok(await page.getByRole('button',{name:'Import selected data'}).isDisabled());
  await page.getByRole('button',{name:'Restore from archive…'}).click();
  await page.getByText('Restored into a separate personal profile.').waitFor();
  assert.equal(await rows.count(),2);
  assert.equal(await rows.getByRole('button').count(),2);
  await actions.click();
  await menu.getByRole('menuitem',{name:'Recovery files',exact:true}).click();
  await rows.first().locator('..').getByRole('region',{name:'Recovery files'}).waitFor();
  assert.equal(await rows.last().locator('..').getByRole('region',{name:'Recovery files'}).count(),0);
  const backdrop = await page.evaluate(() => {
    document.documentElement.style.setProperty('--chat-bg','#314b58');
    document.documentElement.style.setProperty('--chat-wallpaper','radial-gradient(circle, red 1px, transparent 1px)');
    const css = node => getComputedStyle(document.querySelector(node));
    return [css('.desktop-shell').backgroundColor,css('.desktop-shell').backgroundImage,css('.app > .content').backgroundColor,css('.app-titlebar').backgroundColor];
  });
  assert.equal(backdrop[0],'rgb(49, 75, 88)');
  assert.match(backdrop[1],/radial-gradient/);
  assert.deepEqual(backdrop.slice(2),['rgba(0, 0, 0, 0)','rgba(0, 0, 0, 0)']);
  await page.getByRole('button',{name:/^Settings(, update available)?$/}).click();
  await page.locator('.settings-modal').waitFor();
  await page.getByRole('tab',{name:'General'}).click();
  const size = page.locator('.settings-modal .ui-scale-value');
  const originalSize = await size.innerText();
  await page.getByRole('button',{name:'Increase interface size'}).click();
  assert.notEqual(await size.innerText(),originalSize);
  await page.getByRole('button',{name:'Decrease interface size'}).click();
  assert.equal(await size.innerText(),originalSize);
  assert.equal(await page.locator('.tabbar:visible,.main-view-navigation:visible').count(),0);
  assert.match(await page.locator('.settings-modal').evaluate(el => getComputedStyle(el).backgroundImage),/radial-gradient/);
  await page.keyboard.press('Escape');
  await page.locator('.settings-modal').waitFor({state:'hidden'});
  await page.evaluate(async () => {
    (await import('/src/store.ts')).useStore.setState({ logout: async () => { throw Error('Fixture sign-out failure'); } });
  });
  await signOut.click();
  await page.getByRole('dialog',{name:'Sign out failed'}).waitFor();
  console.log('Passed account charts, calendar layering, rail actions, profile editing, imports, recovery and settings navigation.');
} finally {
  try { await app?.close(); } finally { await server.close(); await rm(fixture,{force:true,recursive:true,maxRetries:5,retryDelay:150}); }
}
