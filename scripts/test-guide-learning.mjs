import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";

// Plays every Guide level the way a person would: start it, follow the
// highlighted control, and check that the coach ticks each step and hands out
// the reward.
// Actual renderer clicks; preview state and stubbed IPC. No account,
// credentials or external requests are used.
const port = 1433;
const url = `http://127.0.0.1:${port}`;
const out = path.resolve("e2e-out/guide-learning");
// A server left on this port would answer instead of this checkout.
if (await fetch(url).then(() => true, () => false)) throw new Error(`Port ${port} is busy; stop whatever is using it and run again.`);
const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { windowsHide: true, stdio: "ignore" });
let browser;
try {
  for (let attempt = 0; ; attempt++) {
    try { if ((await fetch(url)).ok) break; } catch {}
    if (attempt >= 150) throw new Error("Guide learning QA server did not start.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || (process.platform === "win32" ? path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe") : process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"),
    headless: true,
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("**/*", (route) => route.request().url().startsWith(url) || route.request().url().startsWith("data:") ? route.continue() : route.abort());
  await context.addInitScript(() => {
    localStorage.setItem("nextbrowser.theme", new URLSearchParams(location.search).get("theme") || "dark");
    window.nextbrowser = {
      customWindowControls: true,
      on() { return () => {}; },
      async invoke(command) {
        if (command === "nextctl_version") return "1.2.39";
        if (command === "nextctl_supports_skill") return true;
        if (command === "browser_runtime_update_status") return { status: "ready", checkedAt: Date.now(), runtimes: [] };
        if (command === "browser_runtime_available") return true;
        if (command === "browser_runtime_install_status" || command === "browser_runtime_update_install_status") return { status: "idle" };
        if (command === "app_update_status") return { status: "not-available" };
        if (command === "app_platform") return { platform: "darwin", arch: "arm64" };
        if (command === "error_reporting_status") return { enabled: false, available: false };
        if (command === "github_star_status") return { eligible: false };
        if (command === "dashboard_auth_status") return { authed: true };
        if (command === "user_mcp_list") return [];
        if (["automation_workflows_list", "automation_recordings_list", "automation_runs_list", "automation_shares_list", "artifact_list"].includes(command)) return [];
        if (command === "user_mcp_catalog") return { items: [], cursor: "" };
        if (command === "manual_proxies_list" || command === "browser_runtime_clawbrowser_active_sessions") return [];
        if (command === "builtin_agent_status") return { settings: { provider: "openrouter", model: "demo/model" }, keys: { openrouter: true }, secureStorage: true, configured: true, problem: "" };
        if (command === "builtin_agent_models") return { models: [{ id: "demo/model", tools: true }], defaultModel: "demo/model" };
        return {};
      },
    };
  });
  await mkdir(out, { recursive: true });
  const errors = [];
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${url}/?preview=main`);
  await page.getByRole("button", { name: "Open nextbrowser.com" }).waitFor();
  await page.evaluate(async () => {
    const { useStore } = await import("/src/store.ts");
    const state = useStore.getState();
    useStore.setState({
      accountOwnerId: "qa-owner",
      accountName: "QA Tester",
      profiles: [{ name: "shop-us", country: "US" }, { name: "research-de", country: "DE" }],
      statuses: { "shop-us": "stopped", "research-de": "running" },
      selectedProfile: "shop-us",
      workspaces: state.workspaces.map((workspace) => ({ ...workspace, profileNames: ["shop-us", "research-de"] })),
    });
    state.setTab("guide");
  });

  // Learning mode is the default.
  const modeTab = (name) => page.getByRole("tab", { name });
  await modeTab("Learning").waitFor();
  assert.equal(await modeTab("Learning").getAttribute("aria-selected"), "true");
  const levelButtons = page.locator(".learn-node-button");
  assert.equal(await levelButtons.count(), 7);
  assert.match(await levelButtons.nth(0).getAttribute("aria-label"), /Ready to play/);
  assert.match(await levelButtons.nth(1).getAttribute("aria-label"), /Locked/);
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(out, "01-learning.png") });

  // Only the list should move. In particular the Guide itself must not just hide an overflowing page.
  const pageBox = page.locator('.guide-page');
  const pathBox = page.locator('.learn-path-scroll');
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  async function checkLevels(width, height, label) {
    await page.setViewportSize({width, height});
    await settle();
    const [tabs, rank, detail] = await Promise.all(['.guide-mode-switch', '.learn-rank', '.learn-level'].map(s => page.locator(s).boundingBox()));
    assert.ok(Math.abs(tabs.x - rank.x) < 1 && Math.abs(tabs.width - rank.width) < 1, 'tabs span the rank card');
    if (width > 660) assert.ok(Math.abs(tabs.y - detail.y) < 1, 'detail starts at the tabs');
    assert.equal(await page.getByRole('button', {name:'Replay tour'}).count(), 0);
    const layout = await pageBox.evaluate(el => ({
      page: el.scrollHeight - el.clientHeight, horizontal: el.scrollWidth - el.clientWidth,
      outer: el.closest('.tab-content').scrollHeight - el.closest('.tab-content').clientHeight,
      path: el.querySelector('.learn-path').clientHeight,
      detailBottom: el.querySelector('.learn-level-actions').getBoundingClientRect().bottom,
      detailSpace: el.querySelector('.learn-level-scroll').clientHeight,
    }));
    assert.ok(layout.page <= 1 && layout.horizontal <= 1 && layout.outer <= 1, `Guide overflows at ${width}×${height}: ${JSON.stringify(layout)}`);
    assert.ok(layout.detailBottom <= height + 1 && layout.detailSpace > 40, `level actions and description fit at ${width}×${height}`);
    const fixed = () => page.evaluate(() => ['.guide-toolbar','.learn-rank','.learn-level','.learn-level-actions'].map(s => document.querySelector(s).getBoundingClientRect().top));
    const initial = await fixed();
    const range = await pathBox.evaluate(el => {
      el.scrollTop = 0;
      return el.scrollHeight - el.clientHeight;
    });
    assert.ok(range > 0, `levels should scroll inside their own panel at ${width}×${height}`);
    await pathBox.hover();
    await page.mouse.wheel(0, range + 300);
    await page.waitForFunction(() => {
      const el = document.querySelector('.learn-path-scroll');
      return el.scrollHeight - el.clientHeight - el.scrollTop < 2;
    }, undefined, {timeout:3500});
    await page.mouse.wheel(0, 400);
    await settle();
    assert.equal(await pageBox.evaluate(el => el.scrollTop), 0);
    assert.deepEqual(await fixed(), initial);
    assert.equal(await pathBox.evaluate(el => getComputedStyle(el).scrollbarWidth), 'none');
    assert.ok(await pathBox.evaluate(el => getComputedStyle(el).maskImage !== 'none'), 'top fade indicates previous levels');
    assert.equal(await page.locator('.learn-level-scroll').evaluate(el => el.scrollTop), 0);
    assert.ok(await levelButtons.last().evaluate(el => el.getBoundingClientRect().bottom <= el.closest('.learn-path-scroll').getBoundingClientRect().bottom + 1));
    await page.screenshot({path:path.join(out, `${label}-${width}.png`)});
    await pathBox.evaluate(el => { el.scrollTop = 0; });
  }
  const awardsButton = page.getByRole('button', {name:'Achievements', exact:true});
  async function checkAwards(done) {
    const rank = page.locator('.learn-rank');
    assert.equal(await rank.locator('.learn-badge').count(), 0);
    assert.equal(await rank.locator('.learn-rank-count').textContent(), `${done} of 7 levels`);
    assert.ok(await rank.evaluate(el => {
      const rect = selector => el.querySelector(selector).getBoundingClientRect();
      const counter = rect('.learn-rank-count'), meter = rect('.learn-meter'), icon = rect('.learn-trophy');
      return Math.abs(counter.right - meter.right) < 1 && counter.bottom <= meter.top &&
        icon.bottom <= counter.top + 1 && Math.abs(icon.right - counter.right) < 1;
    }), 'trophy and count are aligned above the right end of the meter');
    await awardsButton.click();
    const gallery = page.getByRole('dialog', { name:'Achievements', exact:true });
    await gallery.waitFor();
    assert.ok(await gallery.locator('li').evaluateAll(cards => {
      const [first, second] = cards.map(card => card.getBoundingClientRect());
      return first.top === second.top && second.left > first.left;
    }), 'achievements form a card grid');
    assert.equal(await gallery.locator('li.is-earned').count(), done);
    assert.equal(await gallery.locator('li svg.level-art').count(), 7);
    assert.ok(await gallery.locator('li p').evaluateAll(nodes => nodes.length === 7 && nodes.every(n => n.textContent.trim())));
    await gallery.locator('li').last().scrollIntoViewIfNeeded();
    await page.keyboard.press('Escape');
    await gallery.waitFor({state:'detached'});
    assert.ok(await awardsButton.evaluate(el => document.activeElement === el));
  }
  await checkAwards(0);
  await checkLevels(960, 640, 'levels');
  await checkLevels(540, 700, 'stacked');
  await page.setViewportSize({width:1440,height:900});
  await settle();

  // A long description scrolls inside its own box and starts at the top.
  const scroller = page.locator(".learn-level-scroll");
  assert.equal(await scroller.evaluate((element) => element.scrollTop), 0);
  assert.ok(await scroller.evaluate((element) => getComputedStyle(element).overflowY === "auto"));

  const coach = page.locator(".learn-coach");
  const coachTitle = coach.locator("h3");
  const click = (selector) => page.locator(`${selector}:visible`).first().click();
  const levelOf = async () => page.evaluate(async () => {
    const { LEVELS } = await import("/src/features/learning/model/levels.ts");
    const { useLearning } = await import("/src/features/learning/model/progress.ts");
    const practice = useLearning.getState().practice;
    const level = LEVELS.find((item) => item.id === practice?.levelId);
    const step = level?.steps[practice?.stepIndex ?? -1];
    return { practice, step: step?.id, targets: [step?.area ?? step?.target ?? []].flat() };
  });

  // How a person carries out each step once the coach points at it.
  const doStep = {
    "orientation/projects": () => click('[data-learn="nav-projects"]'),
    "orientation/processes": async () => {
      // The open Projects list takes the first click to close.
      await page.keyboard.press("Escape");
      await click('[data-learn="nav-live"]');
      if (await page.locator(".recent-projects[role=dialog]").count()) await click('[data-learn="nav-live"]');
    },
    "profiles/creator": () => click('[data-learn="create-profile"]'),
    "profiles/close": () => page.getByRole("button", { name: "Close profile creation" }).click(),
    "agent-chat/chat": () => click('[data-learn="nav-home"]'),
    "agent-chat/connect": async () => {
      // Connecting a real CLI is outside a test; the agent reports ready instead.
      await click('[data-learn="agent-picker"]');
      await page.locator('.agent-model-picker [data-learn="agent-connect"]:visible').waitFor();
      await page.keyboard.press("Escape");
      await page.evaluate(async () => {
        const { useStore } = await import("/src/store.ts");
        const state = useStore.getState();
        useStore.setState({ runtime: { ...state.runtime, [state.agentId]: { ...state.runtime[state.agentId], ready: true, loggedIn: true, version: "2.1.0" } } });
      });
    },
    "agent-chat/picker": () => click('[data-learn="agent-picker"]'),
    "agent-chat/draft": () => page.locator('[data-learn="composer"]:visible').fill("Open example.com and tell me the page title"),
    "proxies/list": () => click('[data-learn="nav-proxy"]'),
    "proxies/create": () => click('[data-learn="proxy-create"]'),
    "proxies/close": () => page.keyboard.press("Escape").then(async () => {
      if (await page.locator(".manual-proxy-modal").count()) await page.locator(".manual-proxy-modal").getByRole("button", { name: /Close|Back|Cancel/ }).first().click();
    }),
    "skills/skills": async () => {
      await click('[data-learn="nav-extensions"]');
      await click('[data-learn="nav-skills"]');
    },
    "skills/mine": () => click('[data-learn="skills-tab-my-skills"]'),
    // The level opens the chat by itself.
    "automation/open": async () => {
      await click('[data-learn="new-tab"]');
      await click('[data-learn="view-automation"]');
    },
    "automation/builder": () => click('[data-learn="automation-workflows"]'),
    "automation/artifacts": () => click('[data-learn="automation-artifacts"]'),
    "schedules/open": () => click('[data-learn="nav-scheduled"]'),
    "schedules/new": () => click('[data-learn="schedule-new"]'),
    "schedules/close": () => page.locator(".schedule-editor").getByRole("button", { name: "Cancel" }).click(),
  };

  const levelIds = await page.evaluate(async () => (await import("/src/features/learning/model/levels.ts")).LEVELS.map((level) => level.id));
  for (const [index, levelId] of levelIds.entries()) {
    await page.evaluate(async () => { const { useStore } = await import("/src/store.ts"); useStore.getState().setTab("guide"); });
    await levelButtons.nth(index).click();
    await page.getByRole("button", { name: /^(Start level|Play again)$/ }).click();
    await coach.waitFor();
    let steps = 0;
    for (;;) {
      const { practice, step, targets } = await levelOf();
      if (!practice || practice.finished) break;
      const title = await coachTitle.textContent();
      if (step === "draft") {
        // The model choice still lies over the message field: no shade until it is closed.
        await coach.getByText("Another window covers the control.").waitFor();
        assert.equal(await page.locator(".learn-shade").count(), 0);
        await page.keyboard.press("Escape");
      }
      if (targets.length) {
        // The coach always has something on screen to point at.
        await page.locator(".learn-spotlight").waitFor({ timeout: 2000 }).catch(async () => {
          await page.screenshot({ path: path.join(out, `fail-${levelId}-${step}.png`) });
          assert.fail(`${levelId}/${step}: none of ${targets.join(", ")} is on screen to highlight`);
        });
        assert.equal(await page.locator(".learn-shade").count(), 1, `${levelId}/${step}: the rest of the window is dark`);
        assert.equal(await page.locator(".learn-shade").evaluate((element) => getComputedStyle(element).pointerEvents), "none", "clicks outside the control still work");
        if (/^(close|draft)$/.test(step)) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(out, `step-${levelId}-${step}.png`) }); }
        if (steps === 0) { await page.waitForTimeout(700); await page.screenshot({ path: path.join(out, `${String(index + 2).padStart(2, "0")}-${levelId}-coach.png`) }); }
      }
      const action = doStep[`${levelId}/${step}`];
      assert.ok(action, `no QA action for ${levelId}/${step}`);
      await action();
      // The coach ticks the step, then shows the next one or the reward.
      await page.waitForFunction((title) => {
        const coach = document.querySelector(".learn-coach");
        if (document.querySelector(".learn-course")) return true;
        return !coach || coach.classList.contains("is-finished") || coach.querySelector("h3")?.textContent !== title;
      }, title, { timeout: 5000 }).catch(async (error) => {
        await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(out, `fail-${levelId}-${step}.png`) });
        throw new Error(`${levelId}/${step} ("${title}") was not counted: ${error.message}`);
      });
      steps += 1;
    }
    if (index === levelIds.length - 1) {
      // The last level ends the whole path.
      const course = page.getByRole("dialog", { name: "Learning complete!" });
      await course.waitFor();
      assert.equal(await course.locator(".learn-badge").count(), 7);
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(out, "09-course-complete.png") });
      await course.getByRole("button", { name: "Start your first task" }).click();
      await course.waitFor({ state: "detached" });
      const composer = page.locator('[data-learn="composer"]:visible');
      await composer.waitFor();
      // The task written in the chat level is still there and is not replaced.
      assert.equal(await composer.inputValue(), "Open example.com and tell me the page title");
      // With an empty field the example is filled in.
      await composer.fill("");
      await page.evaluate(async () => {
        const { useLearning } = await import("/src/features/learning/model/progress.ts");
        useLearning.setState({ practice: { levelId: "schedules", stepIndex: 2, finished: true, courseFinished: true } });
      });
      await course.getByRole("button", { name: "Start your first task" }).click();
      await page.getByText("Example loaded.").waitFor();
      assert.match(await composer.inputValue(), /^Open example\.com in the selected profile/);
      await page.screenshot({ path: path.join(out, "09-first-task.png") });
      await page.evaluate(async () => { const { useStore } = await import("/src/store.ts"); useStore.getState().setTab("guide"); });
      console.log(`ok ${index + 1} - ${levelId}: ${steps} steps, then the final screen and the first task`);
      break;
    }
    await coachTitle.filter({ hasText: "Level complete!" }).waitFor();
    await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(out, `${String(index + 2).padStart(2, "0")}-${levelId}-done.png`) });
    const next = coach.getByRole("button", { name: /^Next level/ });
    assert.ok(await next.count(), `${levelId} offers the next level`);
    await coach.getByRole("button", { name: "Back to the Guide" }).click();
    await page.locator(".learn-node.is-complete").nth(index).waitFor();
    if (index === 1) await checkAwards(2);
    console.log(`ok ${index + 1} - ${levelId}: ${steps} steps`);
  }
  assert.equal(await page.locator(".learn-node.is-complete").count(), 7);
  assert.match(await page.locator(".learn-rank").textContent(), /Nextbrowser master/);
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(out, "09-all-complete.png") });

  // After earning all badges the list is still bounded and restores the selected level.
  assert.ok(await levelButtons.last().evaluate(el => el.getBoundingClientRect().bottom <= el.closest('.learn-path-scroll').getBoundingClientRect().bottom + 1));
  await checkLevels(960, 640, 'completed');
  await checkAwards(7);
  await page.setViewportSize({width:1440, height:900});
  await settle();
  await pathBox.evaluate(el => { el.scrollTop = 0; });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(out, "09a-top.png") });
  const playTop = await page.getByRole("button", { name: "Play again" }).boundingBox();
  assert.ok(playTop.y + playTop.height <= 900, "the level's buttons are on screen at the top of the page");
  // Scrolled to the end, the card reaches the bottom of the level path.
  await pathBox.focus();
  await page.keyboard.press("End");
  await page.waitForFunction(() => {
    const el = document.querySelector('.learn-path-scroll');
    return el.scrollHeight - el.clientHeight - el.scrollTop < 2;
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, "09b-scrolled.png") });
  const [tree, card, play] = await Promise.all([page.locator(".learn-tree").boundingBox(), page.locator(".learn-level").boundingBox(), page.getByRole("button", { name: "Play again" }).boundingBox()]);
  assert.ok(Math.abs(tree.y + tree.height - (card.y + card.height)) <= 2, `card ends at ${card.y + card.height}px, path at ${tree.y + tree.height}px`);
  assert.ok(play.y + play.height <= 900, "the level's buttons are on screen after scrolling");

  // Documentation keeps the old Guide and adds the articles.
  await modeTab("Documentation").click();
  await page.getByRole("heading", { name: "Get started" }).waitFor();
  await page.getByRole("heading", { name: "Theory" }).scrollIntoViewIfNeeded();
  const docsScroll = await pageBox.evaluate(el => {
    const before = el.scrollTop;
    el.scrollTop = before > 0 ? 0 : el.scrollHeight;
    const moved = el.scrollTop !== before;
    el.scrollTop = before;
    return { moved, overflow: getComputedStyle(el).overflowY, height: el.scrollHeight, viewport: el.clientHeight };
  });
  assert.ok(docsScroll.moved && docsScroll.overflow === 'auto', `documentation remains page-scrollable: ${JSON.stringify(docsScroll)}`);
  assert.equal(await page.locator(".article-card").count(), 7);
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(out, "11-docs.png") });
  await page.locator(".article-card").nth(1).click();
  await page.getByRole("heading", { name: "Browser profiles", level: 2 }).waitFor();
  assert.ok(await page.locator(".article-figure img").count() >= 2);
  for (const image of await page.locator(".article-figure img").all()) {
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction((element) => element.complete, await image.elementHandle(), { timeout: 5000 });
    assert.ok(await image.evaluate((element) => element.complete && element.naturalWidth > 0), "screenshot loads");
  }
  await page.locator(".article-header").scrollIntoViewIfNeeded();
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(out, "12-article.png") });
  await page.getByRole("button", { name: "Go to the level" }).click();
  assert.equal(await modeTab("Learning").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator(".learn-node.is-selected .learn-node-button").getAttribute("aria-label").then((label) => /Browser profiles/.test(label)), true);
  console.log("ok - documentation, articles and the way back to the level");

  assert.deepEqual(errors, []);
  console.log("Guide learning QA passed.");
} finally {
  await browser?.close();
  vite.kill();
}
