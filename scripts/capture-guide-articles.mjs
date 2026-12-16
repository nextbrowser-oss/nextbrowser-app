// Captures the screenshots used by the Guide's theory articles.
//
// Real renderer, preview mode, demo data and a stubbed IPC bridge: no account,
// credentials, browser runtime or external requests are used. Run after UI
// changes and commit the refreshed files in src/assets/guide.
//
//   node scripts/capture-guide-articles.mjs [--theme dark|light]
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";

const theme = process.argv.includes("--theme") ? process.argv[process.argv.indexOf("--theme") + 1] : "dark";
const port = 1432;
const url = `http://127.0.0.1:${port}`;
const outDir = path.resolve("src/assets/guide");
const viewport = { width: 1280, height: 800 };

// A server left on this port would answer instead of this checkout.
if (await fetch(url).then(() => true, () => false)) throw new Error(`Port ${port} is busy; stop whatever is using it and run again.`);
const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { windowsHide: true, stdio: "ignore" });
let browser;
try {
  for (let attempt = 0; ; attempt++) {
    try { if ((await fetch(url)).ok) break; } catch {}
    if (attempt >= 150) throw new Error("Capture server did not start.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || (process.platform === "win32" ? path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe") : process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"),
    headless: true,
  });
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1.5 });
  await page.route("**/*", (route) => route.request().url().startsWith(url) || route.request().url().startsWith("data:") ? route.continue() : route.abort());
  await page.addInitScript((theme) => {
    localStorage.setItem("nextbrowser.theme", theme);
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
        if (command === "browser_runtime_clawbrowser_active_sessions") return [];
        if (command === "manual_proxies_list") return [
          { id: "demo-1", name: "Office US", scheme: "socks5", host: "proxy.example.com", port: 1080, hasPassword: true },
          { id: "demo-2", name: "Backup DE", scheme: "http", host: "de.proxy.example.com", port: 8080, hasPassword: false },
        ];
        if (command === "builtin_agent_status") return { settings: { provider: "openrouter", model: "demo/model-large" }, keys: { openrouter: true }, secureStorage: true, configured: true, problem: "" };
        if (command === "builtin_agent_models") return { models: [{ id: "demo/model-large", tools: true }, { id: "demo/model-fast", tools: true, free: true }], defaultModel: "demo/model-large" };
        return {};
      },
    };
  }, theme);
  await page.goto(`${url}/?preview=main`);
  await page.getByRole("button", { name: "Back to main view" }).waitFor();
  // The build label says "dev" in previews; it is not part of what users see.
  await page.addStyleTag({ content: ".app-titlebar-version { visibility: hidden; } *, *::before, *::after { caret-color: transparent !important; }" });
  const store = (patch) => page.evaluate(async (patch) => {
    const { useStore } = await import("/src/store.ts");
    const state = useStore.getState();
    if (typeof patch === "string") {
      // Processes opens the way its rail button does: the overview of every profile.
      if (patch === "live") state.showLiveOverview();
      else state.setTab(patch);
      document.activeElement?.blur?.();
      return;
    }
    useStore.setState({
      ...patch,
      workspaces: state.workspaces.map((workspace) => ({ ...workspace, profileNames: ["shop-us", "research-de"] })),
    });
  }, patch);
  await store({
    profiles: [{ name: "shop-us", country: "US" }, { name: "research-de", country: "DE" }],
    statuses: { "shop-us": "stopped", "research-de": "running" },
    selectedProfile: "shop-us",
    personalProxies: [
      { id: "demo-1", name: "Office US", scheme: "socks5", host: "proxy.example.com", port: 1080, hasPassword: true },
      { id: "demo-2", name: "Backup DE", scheme: "http", host: "de.proxy.example.com", port: 8080, hasPassword: false },
    ],
  });

  // A connected agent, so the chat accepts a draft as it does for real users.
  await page.evaluate(async () => {
    const { useStore } = await import("/src/store.ts");
    const state = useStore.getState();
    useStore.setState({ runtime: { ...state.runtime, claude: { ...state.runtime.claude, ready: true, loggedIn: true, version: "2.1.0" } } });
  });

  await mkdir(outDir, { recursive: true });
  // Page transitions take 320 ms; some views leave only when theirs ends.
  const settle = () => page.waitForTimeout(900);
  const save = async (name, clipTo) => {
    await settle();
    let clip;
    if (clipTo) {
      const box = await page.locator(clipTo).first().boundingBox();
      if (!box) throw new Error(`Nothing to capture for ${name}: ${clipTo}`);
      const margin = 16;
      const x = Math.max(0, box.x - margin);
      const y = Math.max(0, box.y - margin);
      clip = { x, y, width: Math.min(viewport.width - x, box.width + margin * 2), height: Math.min(viewport.height - y, box.height + margin * 2) };
    }
    const png = await page.screenshot({ clip });
    // Chrome encodes WebP; no image tooling needed on the machine.
    const webp = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const scale = Math.min(1, 1600 / image.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    }, png.toString("base64"));
    const buffer = Buffer.from(webp, "base64");
    await writeFile(path.join(outDir, `${name}.webp`), buffer);
    console.log(`${name}.webp ${(buffer.length / 1024).toFixed(0)} KB`);
  };

  await page.locator('[data-learn="nav-live"]:visible').click();
  // The chat steps aside only when its exit animation ends.
  await page.waitForFunction(() => {
    const workspace = document.querySelector(".chat-live-workspace");
    workspace?.getBoundingClientRect();
    return !workspace || workspace.hidden;
  }, undefined, { polling: 100, timeout: 10_000 }).catch(async (error) => {
    console.log(await page.evaluate(async () => { const { useStore } = await import("/src/store.ts"); const s = useStore.getState(); return JSON.stringify({ tab: s.tab, live: s.liveSession, ws: s.activeWorkspaceId }); }));
    throw error;
  });
  await page.evaluate(() => document.activeElement?.blur?.());
  await save("processes");
  await page.locator('[data-learn="create-profile"]:visible').first().click();
  await save("profile-create", ".profile-create-dialog");
  await page.getByRole("button", { name: "Close profile creation" }).click();

  await store("chat");
  await save("overview");

  await page.getByRole("button", { name: "Open Projects" }).click();
  await save("projects", ".recent-projects");
  await page.getByRole("button", { name: "Open Projects" }).click();
  await page.evaluate(() => document.activeElement?.blur?.());


  await store("chat");
  await page.locator('[data-learn="composer"]:visible').fill("Open example.com, collect the five newest titles and save them as a table.");
  await save("chat-draft");
  await page.locator('[data-learn="agent-picker"]:visible').click();
  await save("agent-picker", ".agent-model-picker");
  await page.locator('[data-learn="agent-picker"]:visible').click();
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.locator('[data-learn="composer"]:visible').fill("");

  await page.getByRole("button", { name: "Personal proxy" }).click();
  await save("proxy-popover", ".personal-proxy-popover");
  await page.locator('[data-learn="proxy-create"]:visible').click();
  await save("proxy-form", ".manual-proxy-modal");
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.mouse.click(5, 5);

  await store("skills");
  await save("skills");

  await store("automation");
  await save("automation-recorder");
  await page.locator('[data-learn="automation-workflows"]:visible').click();
  await save("automation-builder");

  await page.evaluate(async () => { const { useStore } = await import("/src/store.ts"); useStore.getState().setTab("scheduled"); });
  await page.locator('[data-learn="schedule-new"]:visible').first().click();
  await save("schedule-editor", ".schedule-editor");
} finally {
  await browser?.close();
  vite.kill();
}
