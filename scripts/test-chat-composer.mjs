import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { textContrast } from "../e2e/lib/ui-settings.mjs";

// Mount the real ChatView and shared UI with a disposable store. All external traffic is blocked.
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ChatView} from '/src/components/ChatView.tsx';
import {SessionMiniApps} from '/src/components/SessionMiniApps.tsx';
import {TooltipProvider} from '/src/shared/ui/index.ts';
import {useStore} from '/src/store.ts';
import {applyLanguage} from '/src/shared/lib/i18n/index.ts';
import '/src/styles.css';
import '/src/components/liveView.css';
import '@fontsource/hanken-grotesk/400.css';
import '@fontsource/hanken-grotesk/500.css';
import '@fontsource/hanken-grotesk/600.css';
document.documentElement.dataset.theme=new URL(location.href).searchParams.get('theme')||'light';
window.sent=[];
window.nextbrowser={invoke:async(command)=>command==='select_chat_files'?[{name:'brief.md',path:'/fixture/brief.md',size:42}]:command==='multilogin_status'?{connected:false,valid:false}:undefined,on:()=>()=>{},filePathForFile:file=>'/fixture/'+file.name};
const messages=Array.from({length:32},(_,i)=>({id:'message-'+i,role:i%2?'assistant':'user',text:i%2?'The shared palette keeps the interface consistent in both themes. Scroll this conversation to see the messages pass behind the floating glass composer.\\n\\nThe input stays available while you read earlier messages.':'Review the next part of the interface and keep the dialog easy to read.',status:'done',createdAt:Date.now()-60000*(32-i)}));
useStore.setState({agentId:'codex',terminalChat:false,checking:false,authed:true,showOnboarding:false,
 conversations:[{id:'fixture-chat',agent:'codex',workspaceId:'fixture',title:'Project 1',messages,createdAt:Date.now(),updatedAt:Date.now()}],
 workspaces:[{id:'fixture',name:'UI review',profileNames:[],profileToolsets:{},createdAt:Date.now(),updatedAt:Date.now()}],activeWorkspaceId:'fixture',
 activeConversation:()=>useStore.getState().conversations[0],agentReady:()=>true,agentVersion:()=>'1.0.0',agentLoggedIn:()=>true,agentError:()=>undefined,
 enqueue:(...args)=>window.sent.push(args),selectedProfile:undefined,defaultSession:undefined,customScripts:[],appliedScripts:[]});
window.fixtureStore=useStore;
window.applyLanguage=applyLanguage;
const bySession = new URL(location.href).searchParams.has('new');
function FixtureChat() {
  const id = useStore(state => state.activeConversation()?.id);
  return React.createElement(ChatView, { key: id ?? 'new' });
}
const apps = { apps: [{ id: 'kanban', generation: 'fixture' }], open: () => {} };
createRoot(document.getElementById('root')).render(React.createElement(TooltipProvider,null,
  React.createElement(SessionMiniApps.Provider, { value: apps }, React.createElement(bySession ? FixtureChat : ChatView))));
`;
const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", chromium.executablePath()].find(path => path && existsSync(path));
if (!executablePath) throw new Error("Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH to an installed Chromium browser.");
const output = resolve("e2e-out/chat-composer");
await mkdir(output, { recursive: true });
const server = await createServer({ cacheDir: resolve(output, "vite-cache"), configFile: false, define: { __APP_VERSION__: JSON.stringify("composer-fixture"), __ANALYTICS_ENABLED__: "false" },
  server: { host: "127.0.0.1", port: 0, fs: { allow: [resolve("."), realpathSync("node_modules/@fontsource/hanken-grotesk")] } }, plugins: [{
  name: "chat-composer-fixture",
  resolveId: id => id === "virtual:chat-composer-fixture" ? "\0chat-composer-fixture" : undefined,
  load: id => id === "\0chat-composer-fixture" ? fixture : undefined,
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (!request.url?.startsWith("/composer-fixture")) return next();
      response.setHeader("Content-Type", "text/html");
      response.end('<!doctype html><html><head><meta charset="utf-8"><title>Isolated ChatView fixture</title><style>#root{display:flex;height:100dvh}</style></head><body><div id="root"></div><script type="module" src="/@id/__x00__chat-composer-fixture"></script></body></html>');
    });
  },
}] });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: "reduce", locale: "en-US" });
  await page.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error" && /ResizeObserver/.test(message.text())) errors.push(message.text()); });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/composer-fixture`;
  const textarea = page.locator(".composer textarea");
  const send = page.getByRole("button", { name: "Send message to the selected agent" });
  const latest = page.locator(".messages .msg-assistant-wrap").last();
  const jump = page.getByRole("button", { name: "Scroll to latest message", exact: true });
  const composer = page.locator(".composer");
  const scrollToEnd = async () => {
    await page.locator(".messages").evaluate(element => { element.scrollTop = element.scrollHeight; });
    await page.waitForFunction(() => { const scroll = document.querySelector('.messages'); return scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<2; });
  };
  const lastIsVisible = async () => {
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('.messages .msg-assistant-wrap');
      return rows[rows.length - 1].getBoundingClientRect().bottom <= document.querySelector('.composer').getBoundingClientRect().top;
    });
    assert.ok((await latest.boundingBox()).y + (await latest.boundingBox()).height <= (await composer.boundingBox()).y, "last message clears the floating input");
  };
  for (const theme of ["light", "dark"]) {
    await page.goto(`${url}?theme=${theme}`);
    await textarea.waitFor().catch(async error => { console.error(errors); console.error((await page.locator("body").innerText()).slice(-3000)); throw error; });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.getByRole('group', { name: 'Project chat mode' }).count(), 0);
    assert.equal(await page.getByText(/Separate chat context/).count(), 0);
    const projectTitle = page.locator('.chat-project-title');
    assert.ok(await projectTitle.locator("strong").evaluate(node => Number(getComputedStyle(node).fontWeight)) >= 700);
    assert.equal(await page.locator('.chat-header').evaluate(node => getComputedStyle(node).position), 'absolute');
    const floatingHeader = await page.locator('.chat-header').boundingBox();
    const historyBounds = await page.locator('.messages').boundingBox();
    assert.ok(floatingHeader.y >= historyBounds.y && floatingHeader.y + floatingHeader.height > historyBounds.y, 'project title floats above the same scroll area');
    await scrollToEnd();
    await lastIsVisible();
    // A custom wallpaper normally gives system notices a solid caption surface.
    // Message actions and timestamps should sit directly on the same wallpaper.
    const footers = page.locator(".chat .msg-user-meta, .chat .msg-assistant-meta");
    const footerStyles = await footers.evaluateAll(async rows => {
      document.documentElement.style.setProperty("--chat-caption-bg", "var(--panel)");
      try {
        const faces = await document.fonts.load('500 16px "Bitcount Prop Single"', 'Save as skill 20:34');
        return {
          fontLoaded: faces.some(face => face.status === "loaded"),
          user: rows.some(row => row.classList.contains("msg-user-meta")),
          agent: rows.some(row => row.classList.contains("msg-assistant-meta")),
          clear: rows.every(row => getComputedStyle(row).backgroundColor === "rgba(0, 0, 0, 0)"),
          pixelText: rows.every(row => [...row.querySelectorAll("span, .save-workflow-btn")].every(
            el => getComputedStyle(el).fontFamily.startsWith('"Bitcount Prop Single"'))),
        };
      } finally {
        document.documentElement.style.removeProperty("--chat-caption-bg");
      }
    });
    assert.deepEqual(footerStyles, { fontLoaded: true, user: true, agent: true, clear: true, pixelText: true });
    await latest.screenshot({ path: resolve(output, `${theme}-message-footer.png`) });
    assert.equal(await jump.count(), 0, "no jump action while already at the bottom");
    await page.locator(".messages").evaluate(element => { element.scrollTop -= 200; });
    await jump.waitFor();
    const jumpBox = await jump.boundingBox();
    const composerBox = await composer.boundingBox();
    assert.ok(Math.abs(jumpBox.x + jumpBox.width / 2 - composerBox.x - composerBox.width / 2) <= 1, "jump action is centered over the composer");
    assert.ok(jumpBox.y + jumpBox.height < composerBox.y, "jump action clears the input");
    const readingPosition = await page.locator(".messages").evaluate(element => element.scrollTop);
    await page.evaluate(() => {
      const state = window.fixtureStore.getState();
      state.conversations[0].messages[state.conversations[0].messages.length - 1].text += '\n\nIncoming text while reading history. '.repeat(15);
      window.fixtureStore.setState({ conversations: [...state.conversations] });
    });
    await page.waitForTimeout(100);
    assert.ok(Math.abs(await page.locator(".messages").evaluate(element => element.scrollTop) - readingPosition) < 2, "incoming content does not pull the reader down");
    await page.screenshot({ path: resolve(output, `${theme}-scroll-to-latest.png`) });
    await jump.click();
    await jump.waitFor({ state: "detached" });
    await lastIsVisible();
    const colors = await composer.evaluate(element => ({ bg: getComputedStyle(element).backgroundColor, text: getComputedStyle(element).color, border: getComputedStyle(element).borderWidth, blur: getComputedStyle(element).backdropFilter }));
    assert.equal(colors.border, "0px");
    assert.equal(colors.text, theme === "light" ? "rgb(255, 255, 255)" : "rgb(244, 246, 251)");
    assert.equal(colors.bg, await composer.evaluate(node => getComputedStyle(node).getPropertyValue('--glass-inverse-bg').trim()));
    assert.ok(colors.blur.includes("blur(18px)"));
    assert.ok(Number(colors.bg.match(/,\s*([\d.]+)\)$/)?.[1]) < 0.9, "glass tint stays translucent");
    assert.equal(await textarea.evaluate(element => getComputedStyle(element).borderWidth), "0px");
    const customize = page.getByRole('button', { name: 'Customize composer appearance' });
    const skinDialog = page.getByRole('dialog', { name: 'Composer appearance' });
    const applySkin = skinDialog.getByRole('button', { name: 'Apply skin' });
    await textarea.fill('Keep this draft');
    await customize.click();
    for (const name of ['Blueprint', 'Risograph', 'smeta']) {
      await skinDialog.getByRole('button', { name, exact: true }).click();
      const model = skinDialog.getByRole('figure', { name: name + ' composer preview' });
      await model.waitFor();
      assert.equal(await model.locator('.composer').getAttribute('data-skin'), name.toLowerCase());
      assert.ok(await model.locator('textarea').getAttribute('placeholder'));
    }
    await skinDialog.screenshot({ path: resolve(output, `${theme}-composer-skins.png`) });
    await page.setViewportSize({ width: 320, height: 540 });
    const sample = await skinDialog.boundingBox();
    assert.ok(sample.x >= 0 && sample.x + sample.width <= 320);
    await page.setViewportSize({ width: 1100, height: 800 });
    await applySkin.click();
    assert.equal(await composer.getAttribute('data-skin'), 'smeta');
    const canvas = composer.locator('canvas');
    const frame = () => canvas.evaluate(node => node.toDataURL());
    const still = await frame();
    await page.waitForTimeout(170);
    assert.equal(await frame(), still, 'reduced motion keeps the map still');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(initial => document.querySelector('.composer canvas')?.toDataURL() !== initial, still);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await composer.screenshot({ path: resolve(output, `${theme}-smeta-composer.png`) });
    assert.equal(await textarea.inputValue(), 'Keep this draft');
    await customize.click();
    await skinDialog.getByRole('button', { name: 'Blueprint', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal(await composer.getAttribute('data-skin'), 'smeta', 'cancel retains the applied skin');
    await customize.click();
    if (theme === 'light') {
      await skinDialog.getByRole('button', {name:'Custom composer color'}).click();
      const studio = page.locator('.color-studio');
      await studio.getByLabel('HEX').fill('#f0e1bc');
      await studio.getByRole('button', {name:'Apply',exact:true}).click();
    }
    else await skinDialog.getByRole('button', { name: 'Use custom color #f0e1bc' }).click();
    await applySkin.click();
    assert.equal(await composer.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(240, 225, 188)');
    assert.equal(await textarea.evaluate(node => getComputedStyle(node).color), 'rgb(0, 0, 0)');
    await page.reload();
    await composer.waitFor();
    assert.equal(await composer.getAttribute('data-skin'), 'custom');
    await customize.click();
    await skinDialog.getByRole('button', { name: 'Classic', exact: true }).click();
    await applySkin.click();
    await scrollToEnd();
    assert.equal(await send.isDisabled(), true);
    const button = await send.boundingBox();
    assert.equal(button.width, button.height);
    assert.equal(await send.evaluate(element => getComputedStyle(element).borderRadius), "50%");
    for (const label of ["Attach local files to the next message", "Open scripts menu"]) {
      const action = page.getByRole("button", { name: label });
      const bounds = await action.boundingBox();
      assert.equal(bounds.height, 28);
      assert.ok(bounds.width > bounds.height);
      assert.ok((await action.textContent()).trim().length > 0);
    }
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(["Drop feedback test"], "drop-note.txt", { type: "text/plain" }));
      return data;
    });
    await page.locator(".messages").dispatchEvent("dragenter", { dataTransfer: transfer });
    await page.getByRole("status").filter({ hasText: "Drop files to attach" }).waitFor();
    await textarea.dispatchEvent("dragenter", { dataTransfer: transfer });
    await page.locator(".messages").dispatchEvent("dragleave", { dataTransfer: transfer });
    await page.screenshot({ path: resolve(output, `${theme}-file-drag.png`) });
    await textarea.dispatchEvent("drop", { dataTransfer: transfer });
    await page.getByRole("button", { name: "Remove drop-note.txt" }).waitFor();
    assert.equal(await page.locator(".file-drop-area__indicator").count(), 0);
    await page.getByRole("button", { name: "Remove drop-note.txt" }).click();
    await textarea.fill("A multiline draft\n".repeat(12));
    await page.waitForFunction(() => document.querySelector('.composer').getBoundingClientRect().height>180);
    await lastIsVisible();
    await page.getByRole("button", { name: "Attach local files to the next message" }).click();
    await page.getByText("brief.md", { exact: true }).waitFor();
    await scrollToEnd();
    await lastIsVisible();
    await page.getByRole("button", { name: "Open scripts menu" }).click();
    await page.locator(".script-menu").waitFor();
    const menu = await page.locator(".script-menu").boundingBox();
    const trigger = await page.getByRole("button", { name: "Open scripts menu" }).boundingBox();
    const area = await page.locator(".overlay-scroll-area").boundingBox();
    assert.ok(menu.height > 0 && menu.height <= 240 && menu.width <= 248);
    assert.ok(Math.abs(menu.x - trigger.x) <= 1, "menu starts at its trigger when there is room");
    assert.ok(menu.x >= area.x && menu.x + menu.width <= area.x + area.width);
    await page.screenshot({ path: resolve(output, `${theme}-scripts.png`) });
    await page.keyboard.press("Escape");
    await page.locator(".script-menu").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Remove brief.md" }).click();
    await textarea.fill("Hello");
    await textarea.press("Shift+Enter");
    assert.ok((await textarea.inputValue()).includes("\n"));
    assert.equal(await page.evaluate(() => window.sent.length), 0);
    await textarea.press("Enter");
    assert.equal(await page.evaluate(() => window.sent[0][0]), "Hello");
    assert.equal(await textarea.inputValue(), "");
    await textarea.fill("Preview the lighter interface");
    await page.getByRole("button", { name: "Send message to the selected agent" }).click();
    assert.equal(await page.evaluate(() => window.sent.length), 2);

    // Put an earlier message under the glass, rather than only taking an empty-background screenshot.
    await page.locator(".messages").evaluate(element => {
      const earlier = element.querySelectorAll('.msg-assistant-wrap')[12];
      const panel = document.querySelector('.composer').getBoundingClientRect();
      element.scrollTop += earlier.getBoundingClientRect().top - panel.top - 12;
    });
    await page.screenshot({ path: resolve(output, `${theme}-chat.png`) });
    await page.setViewportSize({ width: 420, height: 620 });
    await textarea.fill("Long draft on a narrow window\n".repeat(8));
    await scrollToEnd();
    await lastIsVisible();
    await page.locator(".messages").evaluate(element => { element.scrollTop -= 100; });
    await jump.waitFor();
    const compactJump = await jump.boundingBox();
    const compactComposer = await composer.boundingBox();
    assert.ok(Math.abs(compactJump.x + compactJump.width / 2 - compactComposer.x - compactComposer.width / 2) <= 1);
    assert.ok(compactJump.y + compactJump.height < compactComposer.y);
    await jump.click();
    await jump.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.screenshot({ path: resolve(output, `${theme}-compact.png`) });
    await page.evaluate(() => window.fixtureStore.setState({ customScripts: Array.from({ length: 18 }, (_, index) => ({ id: 'script-'+index, title: 'Reusable script with a longer name '+index, domain: 'example.com', js: '' })) }));
    await page.getByRole("button", { name: "Open scripts menu" }).click();
    await page.locator(".script-menu").waitFor();
    const narrowMenu = await page.locator(".script-menu").boundingBox();
    for (const reading of await textContrast(page, [".script-menu .section", ".script-menu button"])) {
      assert.ok(reading.ratio >= 4.5, JSON.stringify(reading));
    }
    const narrowArea = await page.locator(".overlay-scroll-area").boundingBox();
    assert.ok(narrowMenu.height <= 240 && narrowMenu.width <= 248);
    assert.ok(narrowMenu.x >= narrowArea.x && narrowMenu.x + narrowMenu.width <= narrowArea.x + narrowArea.width);
    assert.ok(narrowMenu.y >= narrowArea.y, "menu remains inside the chat viewport");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.evaluate(() => {
      window.fixtureStore.setState(state => ({
        runtime: { ...state.runtime, codex: { ...state.runtime.codex, runningReplyId: 'message-31' } },
        stopRunning: () => { window.stopped = true; },
      }));
    });
    await page.getByRole("button", { name: "Stop the running agent response" }).click();
    assert.equal(await page.evaluate(() => window.stopped), true);
    await page.evaluate(() => window.fixtureStore.setState({ agentReady: () => false }));
    await page.getByRole("button", { name: "Attach local files to the next message" }).waitFor();
    assert.equal(await textarea.isDisabled(), true);
    await page.locator(".messages").dispatchEvent("dragenter", { dataTransfer: transfer });
    await page.getByRole("status").filter({ hasText: "Connect an agent to attach files" }).waitFor();
    await page.locator(".messages").dispatchEvent("drop", { dataTransfer: transfer });
    assert.equal(await page.locator(".file-drop-area__indicator").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Remove drop-note.txt" }).count(), 0);
    await transfer.dispose();
    await scrollToEnd();
    await lastIsVisible();
    await page.evaluate(() => window.fixtureStore.setState({ agentReady: () => true, workingDir: '/fixture/project', runtime: {} }));
    assert.equal(await page.getByRole('button', { name: 'Open commands' }).count(), 0);
    const sentBeforeCommands = await page.evaluate(() => window.sent.length);
    await textarea.fill('/');
    const commands = page.getByRole('listbox', { name: 'Agent commands' });
    await commands.waitFor();
    assert.equal(await commands.evaluate(node => getComputedStyle(node).scrollbarWidth), 'none');
    assert.ok(await commands.evaluate(node => getComputedStyle(node).backdropFilter.includes('blur(18px)')));
    assert.equal(await commands.evaluate(node => node.parentElement === document.body), true);
    await commands.hover();
    await page.mouse.wheel(0, 200);
    await page.waitForFunction(() => document.querySelector('.shared-command-list').scrollTop > 0);
    await textarea.press('ArrowDown');
    assert.equal(await commands.getByRole('option', { selected: true }).getAttribute('id'), (await textarea.getAttribute('aria-activedescendant')));
    await page.screenshot({ path: resolve(output, `${theme}-slash-commands.png`) });
    await textarea.fill('/tit');
    await textarea.press('Tab');
    assert.equal(await textarea.inputValue(), '/title ');
    await textarea.fill('/title Renamed project');
    await send.click();
    await page.locator('.chat-project-title').filter({ hasText: 'Renamed project' }).waitFor();
    await textarea.fill('/title Project 1');
    await send.click();
    await projectTitle.waitFor();
    await textarea.fill('/version ');
    await textarea.press('Enter');
    await page.getByRole('status').filter({ hasText: 'Codex: 1.0.0' }).waitFor();
    assert.equal(await page.evaluate(() => window.sent.length), sentBeforeCommands, 'client commands never go to the model');
    await textarea.fill('/compress ');
    await send.click();
    await page.getByRole('alert').filter({ hasText: 'not supported by this chat adapter' }).waitFor();
    assert.equal(await page.evaluate(() => window.sent.length), sentBeforeCommands);
    await textarea.fill('');
    // The project popover lives in the permanent rail, outside this ChatView fixture.
    await page.evaluate(() => window.addEventListener('nextbrowser:open-projects', () => { window.projectMenuRequested = true; }));
    await textarea.fill('/sessions ');
    await send.click();
    assert.equal(await page.evaluate(() => window.projectMenuRequested), true);
    // A persisted terminal project still opens the regular chat and retains its summary.
    await page.evaluate(() => window.fixtureStore.setState(state => ({
      terminalChat: true,
      conversations: state.conversations.map((c, i) => i ? c : { ...c, chatMode: 'terminal', terminalPreview: 'Saved terminal activity for this project.', executionTarget: 'vps' }),
    })));
    assert.equal(await textarea.isVisible(), true);
    await page.getByText('Previous terminal activity', { exact: true }).click();
    await page.getByText('Saved terminal activity for this project.', { exact: true }).waitFor();
    await textarea.fill('Continue from the previous activity');
    await send.click();
    const continuedRequest = await page.evaluate(() => window.sent.at(-1));
    assert.equal(continuedRequest[0], 'Continue from the previous activity');
    assert.ok(continuedRequest[4].includes('Saved terminal activity for this project.'));
    await page.evaluate(() => window.fixtureStore.setState({
      runScript: (script, host) => { window.scriptRun = { title: script.title, host }; },
      runCustomScript: script => { window.scriptRun = { title: script.title, host: script.domain }; },
    }));
    await page.getByRole('button', { name: 'Open scripts menu' }).click();
    await page.locator('.script-menu button').first().click();
    assert.ok((await page.evaluate(() => window.scriptRun)).title);
    assert.equal(await textarea.isVisible(), true);
    for (const width of [420, 320]) {
      await page.setViewportSize({ width, height: 620 });
      await textarea.fill('');
      await textarea.fill('/');
      await commands.waitFor();
      const bounds = await commands.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 620);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.evaluate(() => {
      window.fixtureStore.setState({ createProject: (...args) => { window.createdProject = args; return 'created'; } });
      window.dispatchEvent(new Event('nextbrowser:create-project'));
    });
    const createProject = page.getByRole('dialog', { name: 'New project', exact: true });
    await createProject.waitFor();
    assert.equal(await createProject.getByRole('radio').count(), 0);
    await createProject.getByPlaceholder('Product research').fill('New chat project');
    await page.evaluate(() => window.fixtureStore.setState({ createProject: () => '' }));
    await createProject.getByRole('button', { name: 'Create project', exact: true }).click();
    await createProject.getByRole('alert').filter({ hasText: "couldn't create the project" }).waitFor();
    assert.equal(await createProject.getByPlaceholder('Product research').inputValue(), 'New chat project');
    await page.evaluate(() => window.fixtureStore.setState({ createProject: () => { throw new Error('This workspace is being deleted.'); } }));
    await createProject.getByRole('button', { name: 'Create project', exact: true }).click();
    await createProject.getByRole('alert').filter({ hasText: 'This workspace is being deleted.' }).waitFor();
    await page.evaluate(() => window.fixtureStore.setState({ createProject: (...args) => { window.createdProject = args; return 'created'; } }));
    await createProject.getByRole('button', { name: 'Create project', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.createdProject), ['New chat project', 'chat', 'codex']);
    await createProject.waitFor({ state: 'detached' });
    // API model selection uses real session actions; only external IPC is faked.
    await page.goto(`${url}?theme=${theme}`);
    await textarea.waitFor();
    await page.evaluate(() => {
      window.providerSettings = { provider: 'nvidia', model: 'nemotron-test', baseURL: '' };
      const status = () => ({ settings: window.providerSettings, keys: { nvidia: true, openrouter: true, deepseek: true }, configured: true, secureStorage: true, problem: '', providerName: window.providerSettings.provider, model: window.providerSettings.model });
      const original = window.nextbrowser.invoke;
      window.nextbrowser.invoke = async (command, args) => {
        if (command === 'builtin_agent_status') return status();
        if (command === 'builtin_agent_models') return { models: [{id: args.provider === 'openrouter' ? 'anthropic/claude-test' : 'nemotron-test', free: true}, ...Array.from({length:24}, (_,i)=>({id:'fixture-model-'+i}))], defaultModel: 'nemotron-test' };
        if (command === 'builtin_agent_settings_save') { window.providerSettings = args; return status(); }
        return original(command, args);
      };
      window.fixtureStore.setState({ activeConvId: { codex: 'fixture-chat' }, activeConversation: () => { const s=window.fixtureStore.getState(); return s.conversations.find(c=>c.id===s.activeConvId[s.agentId]); } });
    });
    const providerTrigger = page.getByRole('button', { name: 'Choose agent provider and model', exact: true });
    const scriptBounds = await page.getByRole('button', { name: 'Open scripts menu' }).boundingBox();
    const providerBounds = await providerTrigger.boundingBox();
    assert.ok(providerBounds.x > scriptBounds.x + scriptBounds.width, 'provider follows Scripts in the composer');
    await textarea.fill('Keep this draft while switching providers');
    await page.getByRole('button', { name: 'Attach local files to the next message' }).click();
    await providerTrigger.click();
    const providerMenu = page.getByRole('dialog', { name: 'Agent provider and model' });
    const providerSelect = providerMenu.getByRole('combobox', { name: 'Agent provider', exact: true });
    const openOverlay = async trigger => {
      // The model catalog changes the popover height asynchronously. Let the
      // ResizeObserver place it above the trigger before measuring the flyout.
      await page.waitForFunction(() => {
        const menu = document.querySelector('.agent-model-picker')?.getBoundingClientRect();
        const anchor = document.querySelector('.agent-model-picker-trigger')?.getBoundingClientRect();
        return menu && anchor && menu.top >= 0 && menu.bottom <= anchor.top;
      });
      const before = await providerMenu.boundingBox();
      await trigger.click();
      const flyout = providerMenu.locator('.shared-select-flyout:popover-open');
      await flyout.waitFor();
      assert.deepEqual(await providerMenu.boundingBox(), before, 'the dropdown preserves its parent popover bounds');
      assert.ok(await flyout.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight;
      }), 'the overlay is visible inside the viewport');
    };
    assert.equal(await providerMenu.getByText('Agent for this project', { exact: true }).count(), 0);
    assert.equal(await providerMenu.getByRole('combobox').count(), 1);
    await openOverlay(providerSelect);
    const providerSearch = providerMenu.getByRole('combobox', { name: 'Search providers', exact: true });
    await providerSearch.waitFor();
    assert.equal(await providerSearch.evaluate(node => node.parentElement.firstElementChild === node && node === document.activeElement), true);
    await providerSearch.fill('nvid');
    await providerMenu.getByRole('option', { name: 'NVIDIA', exact: true }).click();
    const modelSelect = providerMenu.getByRole('combobox', { name: 'Provider model', exact: true });
    await modelSelect.getByText('nemotron-test', {exact:true}).waitFor();
    await openOverlay(modelSelect);
    await providerMenu.getByRole('combobox', { name: 'Search provider models' }).fill('fixture-model-23');
    await providerMenu.getByRole('option', { name: 'fixture-model-23', exact: true }).click();
    assert.equal(await providerMenu.getByLabel('Agent model ID').inputValue(), 'fixture-model-23');
    await openOverlay(providerSelect);
    const providerList = providerMenu.getByRole('listbox', { name: 'Agent provider', exact: true });
    const sources = await page.evaluate(async () => {
      const { AGENTS, isBuiltinAgent } = await import('/src/agents.ts');
      const { BUILTIN_PROVIDERS } = await import('/src/lib/builtinAgent.ts');
      return [...BUILTIN_PROVIDERS, ...AGENTS.filter(agent => !isBuiltinAgent(agent))].map(item => item.name);
    });
    assert.deepEqual((await providerList.getByRole('option').allTextContents()).map(t => t.trim()), sources);
    assert.equal(await providerSearch.inputValue(), '');
    assert.equal(await providerMenu.locator('select').count(), 0);
    assert.equal(await providerList.evaluate(node=>getComputedStyle(node).scrollbarWidth), 'none');
    await page.waitForFunction(()=> { const b=document.querySelector('.agent-model-picker')?.getBoundingClientRect(); return b && b.x>=0 && b.y>=0 && b.right<=innerWidth && b.bottom<=innerHeight; });
    await page.screenshot({path:resolve(output, `${theme}-provider-select.png`)});
    await providerSearch.press('Escape');
    assert.equal(await providerMenu.isVisible(), true);
    assert.equal(await providerList.count(), 0);
    await providerSelect.click();
    await providerList.getByRole('option', { name:'OpenRouter', exact:true }).click();
    const freeModel = providerMenu.getByRole('combobox', { name: 'Free OpenRouter model' });
    await freeModel.waitFor();
    assert.ok(await providerMenu.evaluate(node=>getComputedStyle(node).backdropFilter.includes('blur(18px)')));
    assert.equal(await providerMenu.evaluate(node=>getComputedStyle(node).borderWidth), '0px');
    assert.equal(await providerMenu.evaluate(node=>getComputedStyle(node).scrollbarWidth), 'none');
    await page.screenshot({ path: resolve(output, `${theme}-provider-models.png`) });
    for (const width of [420, 320]) {
      await page.setViewportSize({width,height:620});
      await page.waitForFunction(()=> { const b=document.querySelector('.agent-model-picker')?.getBoundingClientRect(); return b && b.x>=0 && b.y>=0 && b.right<=innerWidth && b.bottom<=innerHeight; });
      const b=await providerMenu.boundingBox();
      assert.ok(b.x >= 0 && b.y >= 0 && b.x+b.width <= width && b.y+b.height <= 620, 'provider menu stays in the viewport');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth), false);
    }
    await openOverlay(freeModel);
    const search = providerMenu.getByRole('combobox', { name: /Search free models/ });
    await search.pressSequentially('claude');
    assert.equal(await search.inputValue(), 'claude');
    assert.equal(await search.evaluate(node=>node===document.activeElement), true);
    await providerMenu.getByRole('option', {name:'anthropic/claude-test',exact:true}).click();
    await page.setViewportSize({width:1100,height:800});
    await providerMenu.getByRole('button', {name:'Use model',exact:true}).click();
    await page.waitForFunction(()=>window.fixtureStore.getState().agentId==='nextbrowser');
    assert.equal(await textarea.inputValue(), 'Keep this draft while switching providers');
    await page.getByRole('button', {name:'Remove brief.md',exact:true}).waitFor();
    const selected = await page.evaluate(()=> {const s=window.fixtureStore.getState();return {settings:window.providerSettings,old:s.conversations[0],session:s.activeConversation()};});
    assert.equal(selected.settings.provider, 'openrouter');
    assert.equal(selected.settings.model, 'anthropic/claude-test');
    assert.equal(selected.old.messages.length, 32);
    assert.equal(selected.old.agent, 'codex');
    assert.equal(selected.session.projectId, 'fixture-chat');
    assert.equal(selected.session.agent, 'nextbrowser');
    assert.equal(selected.session.messages.length, 0);
    await customize.click();
    await skinDialog.getByRole('button', { name: 'Risograph', exact: true }).click();
    await applySkin.click();
    const permissionMode = composer.getByRole('combobox', { name: 'Agent permission mode' });
    assert.equal(await permissionMode.evaluate(node => getComputedStyle(node).color), await composer.evaluate(node => getComputedStyle(node).color));
    await customize.click();
    await skinDialog.getByRole('button', { name: 'Classic', exact: true }).click();
    await applySkin.click();
    await send.click();
    assert.equal((await page.evaluate(()=>window.sent.at(-1)))[0], 'Keep this draft while switching providers');
    await page.evaluate(() => window.fixtureStore.setState(state => ({
      runtime: { ...state.runtime, nextbrowser: { ...state.runtime.nextbrowser, ready: true, loggedIn: true, runningReplyId: 'other-session' } },
    })));
    assert.equal(await providerTrigger.isEnabled(), true);
    await providerTrigger.click();
    await providerSelect.getByText('OpenRouter', {exact:true}).waitFor();
    assert.equal(await providerSelect.isEnabled(), true);
    assert.equal(await providerMenu.getByRole('button', { name: 'Provider settings', exact: true }).isDisabled(), true);
    assert.equal(await providerMenu.getByRole('button', { name: 'Use model', exact: true }).isDisabled(), true);
    await providerSelect.click();
    assert.equal(await providerList.getByRole('option', { name: 'NVIDIA', exact: true }).count(), 0);
    await providerSearch.fill('herm');
    assert.equal(await providerList.getByRole('option').count(), 1);
    await providerSearch.press('Enter');
    await page.waitForFunction(() => window.fixtureStore.getState().agentId === 'hermes');
    assert.equal(await page.evaluate(() => window.fixtureStore.getState().activeConversation().id), selected.session.id);
    assert.equal(await page.evaluate(() => window.fixtureStore.getState().runtime.nextbrowser.runningReplyId), 'other-session');
    console.log(`${theme}: glass inversion, round actions, text entry, send, attachments, menu, growing overlay and compact scrolling passed`);

    await page.goto(`${url}?theme=${theme}`);
    await textarea.waitFor();
    await page.evaluate(async () => {
      const { applyLanguage } = await import("/src/shared/lib/i18n/index.ts");
      await applyLanguage("ru");
      window.fixtureStore.setState(state => {
        const messages = ["done", "queued", "failed", "timedOut", "needsAttention", "streaming"].map(status => ({
          id: status, role: "assistant", status, activityLabel: "Driving browser", text: "", createdAt: Date.now() - 137000,
        }));
        return {
          conversations: [{ ...state.conversations[0], messages }],
          runtime: { codex: { queue: [], runningReplyId: "streaming" } },
          stopRunning: () => { window.stopClicks = (window.stopClicks ?? 0) + 1; },
        };
      });
    });
    const stop = page.locator(".msg-meta").getByRole("button", { name: "Остановить этот запрос" });
    for (const width of [900, 320, 240]) {
      await page.setViewportSize({ width, height: 680 });
      await stop.scrollIntoViewIfNeeded();
      const fits = await stop.evaluate(button => {
        const label = document.createRange();
        label.selectNodeContents(button.querySelector("span"));
        const lines = [...label.getClientRects()];
        const box = button.getBoundingClientRect();
        const bubble = button.closest(".assistant-bubble").getBoundingClientRect();
        return lines.length === 1 && lines[0].top >= box.top && lines[0].bottom <= box.bottom &&
          lines[0].left >= box.left && lines[0].right <= box.right && box.left >= bubble.left && box.right <= bubble.right;
      });
      assert.ok(fits, `The Russian Stop label must fit its button and message at ${width}px`);
    }
    const statusLabels = [".status-done", ".status-queued", ".status-failed", ".status-timedOut", ".status-needsAttention", ".status-streaming", ".stop-inline"];
    for (const reading of await textContrast(page, statusLabels)) assert.ok(reading.ratio >= 4.5, JSON.stringify(reading));
    await stop.locator("..").screenshot({ path: resolve(output, `${theme}-compact-stop.png`) });
    await stop.press("Enter");
    assert.equal(await page.evaluate(() => window.stopClicks), 1);
    await page.setViewportSize({ width: 1100, height: 800 });
  }
  for (const [theme, fresh, reduce] of [["dark", false, false], ["light", true, false], ["light", false, true]]) {
    await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
    await page.goto(`${url}?theme=${theme}${fresh ? "&new" : ""}`);
    await textarea.waitFor();
    await page.evaluate(async fresh => {
      await window.applyLanguage("ru");
      const store = window.fixtureStore;
      const current = store.getState().activeConversation();
      // Queue through the real store, but never launch an agent.
      const saved = { ...current, id: 'saved', sessionTitle: 'План поездки', profileNames: ['work'], updatedAt: 20,
        messages: [{ role: 'user', text: 'Подбери маршруты на выходные', id: 'old', status: 'done', createdAt: 10 }] };
      const pins = { work: [{ id: 'docs', name: 'Docs', url: 'https://example.org/docs' }], second: [] };
      const revisions = { work: 'initial', second: 'initial' };
      const invoke = window.nextbrowser.invoke;
      window.nextbrowser.invoke = async (cmd, args) => {
        if (cmd === 'mini_apps_todo') return { generation: 'fixture', revision: 1, cards: [
          { id: '1', title: 'Проверить макет', stage: 'To do' }, { id: '2', title: 'Согласовать план', stage: 'In progress' },
          { id: '3', title: 'Собрать ссылки', stage: 'Done' }] };
        if (cmd !== 'start_page_pins') return invoke(cmd, args);
        if (args.workspaceId !== 'fixture' || args.runtime !== 'clawbrowser') throw new Error('Wrong pin scope');
        if (args.pins) {
          if (args.expectedRevision !== revisions[args.profile]) throw new Error('Wrong pin revision');
          pins[args.profile] = args.pins;
          revisions[args.profile] = crypto.randomUUID();
        }
        return { pins: pins[args.profile], pinsRevision: revisions[args.profile] };
      };
      store.setState({ accountOwnerId: 'tester', selectedProfile: 'work', profiles: [{ name: 'work' }, { name: 'second' }],
        workspaces: [{ ...store.getState().workspaces[0], profileNames: ['work', 'second'] }],
        conversations: fresh ? [] : [{ ...current, messages: [] }, saved, { ...saved, id: 'private', workspaceId: 'other' },
          { ...saved, id: 'another', profileNames: ['second'], sessionTitle: 'Другая сессия' }],
        runtime: { codex: { ready: true, loggedIn: true, queue: [] } },
        enqueue: store.getInitialState().enqueue, startConsumer: () => {} });
      await document.fonts.ready;
    }, fresh);
    const dock = page.locator(".chat-composer-dock");
    const measure = () => composer.evaluate(el => {
      const area = el.closest(".overlay-scroll-area").getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      const brand = el.closest(".chat-composer-dock").querySelector(".chat-home-brand");
      const home = el.closest(".chat-composer-dock").querySelector(".chat-home");
      const top = brand?.getBoundingClientRect().top ?? rect.top;
      const bottom = home?.getBoundingClientRect().bottom ?? rect.bottom;
      return { center: (top + bottom - area.top - area.bottom) / 2, barAbove: rect.top + rect.height / 2 < area.top + area.height / 2,
        fits: bottom - top + 40 <= area.height, bottom: area.bottom - rect.bottom,
        inset: parseFloat(getComputedStyle(el).getPropertyValue("--chat-bottom-inset")) };
    });
    assert.equal(await page.locator(".chat-empty-state, .chat-start-heading, .chat-start-tools").count(), 0);
    assert.equal(await textarea.count(), 1);
    const home = page.locator('.chat-home');
    assert.equal(await home.count(), 1, 'only one panel under the empty composer');
    await home.getByText('Docs', { exact: true }).waitFor({ timeout: 4000 });
    await home.getByText('Проверить макет').waitFor();
    assert.equal(await home.locator('.start-session').count(), fresh ? 0 : 1);
    if (!fresh) {
      await home.getByText('План поездки', { exact: true }).waitFor();
      await home.getByRole('button', { name: /Добавить сайт/ }).click();
      const editor = page.getByRole('dialog', { name: 'Добавить сайт' });
      await editor.getByLabel('Имя', { exact: true }).fill('Wiki');
      await editor.getByLabel('Сайт', { exact: true }).fill('example.org/wiki');
      await editor.getByRole('button', { name: 'Сохранить ярлык' }).click();
      await home.getByText('Wiki', { exact: true }).waitFor();
      await page.evaluate(() => window.fixtureStore.setState({ selectedProfile: 'second' }));
      await home.getByText('Другая сессия', { exact: true }).waitFor();
      assert.equal(await home.locator('.start-pin').count(), 0, 'pins do not leak between profiles');
      await page.evaluate(() => window.fixtureStore.setState({ selectedProfile: 'work' }));
      await home.getByText('Wiki', { exact: true }).waitFor();
    }
    for (const width of [360, 1100]) {
      await page.setViewportSize({ width, height: width === 360 ? 620 : 800 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const group = await measure();
      if (group.fits) assert.ok(Math.abs(group.center) <= 1, `center the entire start group at ${width}: ${JSON.stringify(group)}`);
      assert.ok(group.barAbove, 'the composer sits above the middle of the group');
      const logo = dock.locator('.chat-home-brand .brand-logo');
      assert.ok(await logo.evaluate(img => img.complete && img.naturalWidth > 0));
      const mark = await logo.boundingBox();
      const version = dock.locator('.chat-home-version');
      const wordmark = await dock.getByText('Nextbrowser', { exact: true }).boundingBox();
      const tag = await version.boundingBox();
      assert.ok(tag && tag.x > wordmark.x + wordmark.width && tag.y < wordmark.y + wordmark.height, 'version sits beside the wordmark');
      assert.ok(await version.evaluate(el => parseFloat(getComputedStyle(el).fontSize) <= 12 && el.textContent.trim().length > 0));
      const title = await page.locator('.chat-project-title').boundingBox();
      assert.ok(!title || mark.y >= title.y + title.height, `brand clears the chat title at ${width}`);
      assert.ok(mark.y >= 0 && mark.y + mark.height < (await composer.boundingBox()).y, 'brand above the composer');
      const pins = await home.locator('.start-shortcuts').boundingBox();
      const bar = await composer.boundingBox();
      assert.ok(pins.y >= bar.y + bar.height && await home.evaluate(el => el.scrollWidth <= el.clientWidth), 'pins below the input');
      const sessions = await home.locator('.start-resume').boundingBox();
      const tasks = await home.locator('.chat-todo').boundingBox();
      const task = home.locator('.chat-todo form input');
      await task.click();
      const taskStyle = await task.evaluate(input => {
        const css = getComputedStyle(input);
        return { focused: document.activeElement === input, outline: css.outlineStyle, shadow: css.boxShadow };
      });
      assert.deepEqual(taskStyle, { focused: true, outline: 'none', shadow: 'none' }, `${theme} task input at ${width}`);
      await task.fill('Проверить задачу');
      assert.equal(await task.inputValue(), 'Проверить задачу');
      await task.fill('');
      await task.press('Shift+Tab');
      assert.ok(await home.locator('.chat-todo-open').evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
      await page.keyboard.press('Tab');
      assert.ok(await task.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle === 'none'));
      assert.ok(sessions.y >= pins.y + pins.height && tasks.y >= pins.y + pins.height, 'widgets below pins');
      if (width === 1100) assert.ok(tasks.x > sessions.x + sessions.width && Math.abs(tasks.y - sessions.y) < 1, 'aligned widget columns');
      else assert.ok(tasks.y >= sessions.y + sessions.height, 'stack in narrow panes');
      await page.screenshot({ path: resolve(output, `${theme}-empty-chat-${width}.png`) });
      const modes = dock.locator('.chat-input-modes');
      const chatButton = modes.getByRole('button', { name: 'Чат с агентом' });
      assert.equal(await chatButton.getAttribute('aria-pressed', { timeout: 2500 }), 'true');
      const toggle = await modes.boundingBox();
      assert.ok(Math.abs(toggle.x - bar.x) <= 1 && toggle.y + toggle.height <= bar.y && toggle.width < bar.width,
        `mode switch at the left above the bar: ${JSON.stringify({ toggle, bar })}`);
      await textarea.fill('Черновик чата');
      await modes.getByRole('button', { name: 'Веб-поиск' }).click();
      const field = dock.getByRole('searchbox');
      const picker = dock.getByRole('combobox', { name: 'Поисковая система' });
      assert.equal(await field.inputValue(), '');
      const inputRect = await field.boundingBox(), engineRect = await picker.boundingBox();
      assert.ok(engineRect.x + engineRect.width <= inputRect.x && inputRect.width >= 105 &&
        Math.abs(inputRect.y + inputRect.height / 2 - engineRect.y - engineRect.height / 2) <= 1);
      await picker.click();
      const list = dock.getByRole('listbox');
      await list.waitFor();
      assert.deepEqual(await list.getByRole('option').allInnerTexts().then(labels => labels.map(s => s.trim())), ['Google', 'Bing', 'DuckDuckGo']);
      await list.locator('img').evaluateAll(images => Promise.all(images.map(img => img.decode())));
      const details = await list.evaluate(list => {
        const popup = list.closest(':popover-open');
        const rect = popup.getBoundingClientRect();
        return { filter: getComputedStyle(popup).backdropFilter, icons: list.querySelectorAll('img').length,
          inside: rect.x >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
          readable: list.clientWidth >= 145 && list.scrollWidth <= list.clientWidth };
      });
      assert.ok(details.icons === 3 && details.filter.includes('blur(') && details.inside && details.readable, JSON.stringify(details));
      await page.screenshot({ path: resolve(output, `${theme}-engines-${width}.png`) });
      await picker.press('Escape');
      await list.waitFor({ state: 'detached' });
      await picker.click();
      await picker.press('End');
      await picker.press('Enter');
      assert.equal((await picker.textContent()).trim(), 'DuckDuckGo');
      assert.ok(await field.evaluate(node => node === document.activeElement));
      if (width === 1100) {
        await page.evaluate(() => {
          window.searchCalls = [];
          window.fixtureStore.setState({ openLiveSession: (...args) => window.searchCalls.push(args) });
        });
        await field.fill('C++ & тест');
        await field.press('Enter');
        assert.deepEqual(await page.evaluate(() => window.searchCalls), [["clawbrowser:work", {
          runtime: "clawbrowser", url: "https://duckduckgo.com/?q=" + encodeURIComponent('C++ & тест'),
        }]]);
        assert.equal(await page.evaluate(() => window.fixtureStore.getState().activeConversation()?.messages.length ?? 0), 0);
      }
      await chatButton.click();
      assert.equal(await textarea.inputValue(), 'Черновик чата');
      await textarea.fill('');
    }
    if (!fresh && !reduce) {
      await page.evaluate(() => window.fixtureStore.setState({ customScripts: Array.from({ length: 18 }, (_, i) =>
        ({ id: 'local-' + i, title: 'Saved script ' + i, domain: 'example.org', js: '' })) }));
      await dock.locator('.script-wrap > button').click();
      const menu = dock.locator('.script-menu');
      for (const last of [false, true]) {
        assert.ok(await menu.evaluate(async (list, end) => {
          list.scrollTop = end ? list.scrollHeight : 0;
          await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
          const item = [...list.querySelectorAll('button')].at(end ? -1 : 0);
          const box = item.getBoundingClientRect();
          return item.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        }, last), `The ${last ? 'last' : 'first'} script must not be clipped by the centered dock`);
      }
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
    }
    await textarea.fill("Первое сообщение");
    assert.ok(Math.abs((await measure()).center) <= 1, "typing keeps the group centered");
    const start = await composer.boundingBox();
    if (fresh) await composer.getByRole("button", { name: "Отправить сообщение выбранному агенту" }).click();
    else await textarea.press("Enter");
    const motion = await dock.evaluate(el => {
      const animation = el.getAnimations()[0];
      if (!animation) return null;
      animation.pause();
      const sample = progress => {
        animation.currentTime = progress * animation.effect.getTiming().duration;
        return el.querySelector(".composer").getBoundingClientRect().y;
      };
      const positions = [0, 0.4, 1].map(sample);
      animation.finish();
      return positions;
    });
    if (reduce) assert.equal(motion, null, "reduced motion docks instantly");
    else {
      assert.ok(motion, "the first send animates the composer");
      assert.ok(Math.abs(motion[0] - start.y) <= 1 && motion[0] < motion[1] && motion[1] < motion[2], JSON.stringify(motion));
    }
    await page.getByText("Первое сообщение", { exact: true }).waitFor();
    assert.equal(await page.locator('.chat-home-brand, .chat-home, .chat-todo, .chat-input-modes, .chat-web-search').count(), 0, "the start group leaves on first send");
    const end = await measure();
    assert.ok(Math.abs(end.bottom - end.inset) <= 1, "the final position uses the rail inset");
    await textarea.fill("Второе сообщение");
    await textarea.press("Enter");
    await page.getByText("Второе сообщение", { exact: true }).waitFor();
    assert.equal(await dock.evaluate(el => el.getAnimations().length), 0, "later sends stay docked");
  }
  assert.deepEqual(errors, []);
  console.log(`Screenshots: ${output}`);
} finally {
  await browser?.close();
  await server.close();
}
