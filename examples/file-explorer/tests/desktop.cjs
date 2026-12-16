// Integration check against an installed Nextbrowser in a disposable user-data directory.
// NEXTBROWSER_BIN points to its executable. Requires playwright-core on the module path.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { _electron } = require("playwright-core");

async function check() {
  const pkgPath = path.resolve(__dirname, "../file-explorer.nbmini.json");
  const pkg = JSON.parse(await fs.readFile(pkgPath));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "explorer-qa-"));
  const userData = path.join(profile, "app");
  const desktop = path.resolve(__dirname, "../../..");
  const packaged = process.env.NEXTBROWSER_BIN;
  const env = { ...process.env, NEXTBROWSER_DEV_DATA_ROOT: profile, NEXTBROWSER_SMOKE_LAUNCH: "1", NBC_AUTO_UPDATE: "0", NEXTBROWSER_ERROR_REPORTING: "0", NEXTBROWSER_DEVICE_REPORTING: "0" };
  delete env.ELECTRON_RUN_AS_NODE;
  const modifier = process.platform === "darwin" ? "meta" : "control";
  let app;
  try {
    app = await _electron.launch({ executablePath: packaged || require("electron"),
      args: [...(packaged ? [] : [desktop]), "--user-data-dir=" + userData, "--lang=en-US"], env });
    assert.equal(await fs.realpath(await app.evaluate(({ app }) => app.getPath("userData"))), await fs.realpath(userData));
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    await page.addInitScript(() => { if (location.protocol === "file:") localStorage.setItem("nextbrowser.interfaceLanguage", "en"); });
    const url = packaged ? new URL(page.url()) : pathToFileURL(path.join(desktop, "dist", "index.html"));
    url.searchParams.set("preview", "main");
    await page.goto(url.href);
    await page.getByRole("button", { name: "Open Extensions", exact: true }).click();
    await page.getByRole("button", { name: "Open Mini Apps", exact: true }).click();
    await page.getByLabel("Mini app package").setInputFiles(pkgPath);
    await page.getByRole("button", { name: "Install mini app", exact: true }).click();
    const guest = page.locator("webview.mini-apps-guest");
    await guest.waitFor();
    const js = (fn, arg) => guest.evaluate((view, [source, data]) => view.executeJavaScript("(" + source + ")(" + JSON.stringify(data) + ")"), [fn.toString(), arg ?? null]);
    const wait = async predicate => {
      for (let i = 0; i < 80; i++) {
        if (await predicate()) return;
        await new Promise(ok => setTimeout(ok, 80));
      }
      throw Error("Timed out: " + predicate + "\n" + await js(() => ({ text: document.body.innerText, directory: document.querySelector("input[type=file]")?.webkitdirectory })).then(JSON.stringify));
    };
    await wait(() => js(() => document.querySelector("h1")?.textContent === "Проводник" && !document.querySelector(".import").disabled));
    const registered = await js(async () => (await document.modelContext.getTools()).map(t => t.name));
    assert.deepEqual(registered.sort(), [...pkg.tools].sort());
    console.log("Installed through Extensions and discovered all native WebMCP tools. Directory picker:", await js(() => typeof window.showDirectoryPicker));
    const major = await app.evaluate(() => Number(process.versions.chrome.split(".")[0]));
    async function tool(name, input = {}) {
      const reply = await js(async ({ name, input, major }) => {
        const api = document.modelContext;
        const descriptor = (await api.getTools()).find(t => t.name === name);
        return JSON.parse(await api.executeTool(descriptor, major < 155 ? JSON.stringify(input) : input));
      }, { name, input, major });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      return reply.value;
    }
    const folder = path.join(profile, "Project");
    await fs.mkdir(path.join(folder, "assets"), { recursive: true });
    await fs.writeFile(path.join(folder, "assets", "logo.svg"), "<svg/>");
    await fs.writeFile(path.join(folder, "readme.md"), "# Project");
    await fs.writeFile(path.join(folder, "notes.txt"), "notes");
    // Drive the Chromium directory input with a real on-disk folder, then inspect via native WebMCP.
    await app.evaluate(async ({ webContents }, folder) => {
      const web = webContents.getAllWebContents().find(w => w.getType() === "webview" && w.getURL() === "https://mini-app.invalid/index.html");
      web.debugger.attach("1.3");
      try {
        const { root } = await web.debugger.sendCommand("DOM.getDocument");
        const { nodeId } = await web.debugger.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: "input[type=file]" });
        await web.debugger.sendCommand("DOM.setFileInputFiles", { nodeId, files: [folder] });
      } finally { web.debugger.detach(); }
    }, folder);
    await wait(async () => (await tool("list_items")).total === 1);
    const root = (await tool("list_items")).items[0];
    assert.equal(root.name, "Project");
    const children = (await tool("list_items", { parent: root.id })).items;
    const assets = children.find(f => f.name === "assets");
    const files = children.filter(f => f.kind === "file");
    assert.equal(files.length, 2);
    assert.equal((await tool("list_items", { query: "LOGO" })).items[0].size, 6);
    const box = id => js(id => {
      const row = document.querySelector('[data-node-id="' + id + '"]');
      row.scrollIntoView({ block: "nearest" });
      const r = row.getBoundingClientRect();
      return { x: Math.round(r.x + Math.min(75, r.width / 2)), y: Math.round(r.y + r.height / 2) };
    }, id);
    const send = events => app.evaluate(async ({ webContents }, events) => {
      const web = webContents.getAllWebContents().find(w => w.getType() === "webview" && w.getURL() === "https://mini-app.invalid/index.html");
      web.focus();
      for (const event of events) {
        if (event.text) await web.insertText(event.text);
        else web.sendInputEvent(event);
        await new Promise(resolve => setTimeout(resolve, 35));
      }
    }, events);
    const click = async (id, modifiers = [], button = "left") => {
      const pos = await box(id);
      await send(["mouseDown", "mouseUp"].map(type => ({ type, ...pos, button, clickCount: 1, modifiers })));
    };
    const key = (keyCode, modifiers = []) => send(["keyDown", "keyUp"].map(type => ({ type, keyCode, modifiers })));
    await click(files[0].id);
    await click(files[1].id, [modifier]);
    assert.equal(await js(() => document.querySelectorAll('[aria-selected="true"]').length), 2);
    const from = await box(files[0].id), to = await box(assets.id);
    // Electron embeds the tree in a separate native input target. Deliver the HTML DnD
    // sequence to that document, including Chromium's asynchronous render between events.
    await js(async ({ from, to, drag, dest }) => {
      const transfer = new DataTransfer();
      const event = async (id, type, p) => {
        document.querySelector('[data-node-id="' + id + '"]').dispatchEvent(new DragEvent(type, {
          bubbles: true, cancelable: true, dataTransfer: transfer, clientX: p.x, clientY: p.y
        }));
        await new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)));
      };
      await event(drag, "dragstart", from); await event(dest, "dragover", to);
      await event(dest, "drop", to); await event(drag, "dragend", from);
    }, { from, to, drag: files[0].id, dest: assets.id });
    await wait(async () => (await tool("get_item", { id: files[1].id })).parent === assets.id);
    assert.equal((await tool("get_item", { id: files[0].id })).parent, assets.id);
    await key("Z", [modifier]);
    await wait(async () => (await tool("get_item", { id: files[0].id })).parent === root.id);
    if (process.platform === "darwin") await key("Z", [modifier, "shift"]);
    else await key("Y", [modifier]);
    await wait(async () => (await tool("get_item", { id: files[0].id })).parent === assets.id);
    console.log("Imported real directory. Multi-select, group drag, undo and redo passed.");
    await click(files[0].id);
    await click(files[0].id, [], "right");
    await js(() => [...document.querySelectorAll(".shared-tree-menuButton")].find(b => b.textContent.includes("Переименовать")).click());
    await wait(() => js(() => document.activeElement.matches(".shared-tree-renameInput")));
    await key("A", [modifier]); await send([{ text: "renamed.txt" }]); await key("Enter");
    await wait(async () => (await tool("get_item", { id: files[0].id })).name === "renamed.txt");
    await key("F", [modifier]); await send([{ text: "RENAME" }]);
    await wait(() => js(() => document.querySelectorAll("mark").length === 1 && document.querySelectorAll('[role="treeitem"]').length === 3));
    assert.equal(await js(() => document.querySelector(".shared-tree-row").draggable), true);
    await key("Escape");
    await click(files[0].id); await key("Delete");
    await wait(() => js(() => !!document.querySelector("dialog[open]")));
    await js(() => document.querySelector(".primary").click());
    await wait(async () => (await tool("list_items", { query: "renamed" })).total === 0);
    await js(() => document.querySelector(".toolbar button").click());
    await wait(async () => (await tool("list_items", { query: "renamed" })).total === 1);
    await guest.evaluate(view => view.reload());
    await wait(() => js(() => document.querySelectorAll('[role="treeitem"]').length > 0));
    assert.equal((await tool("get_item", { id: files[0].id })).name, "renamed.txt");
    assert.equal((await tool("get_history")).undo, null);
    console.log("Context rename, search, recursive ancestry, delete, toolbar undo and reload passed.");
  } finally {
    try { await app?.close(); } finally {
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    }
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
