import type { WebviewTag } from "electron";

// Transfer semantic colors only. In particular, theme wallpapers can contain private photos.
const paletteRoles = {
  bg: "--chat-bg",
  surface: "--panel",
  "surface-raised": "--card",
  text: "--text",
  muted: "--muted",
  border: "--line",
  accent: "--accent",
  "on-accent": "--on-accent",
};

function paletteCSS(root: HTMLElement) {
  const style = getComputedStyle(root);
  const scheme = style.colorScheme === "light" ? "light" : "dark";
  const declarations = [`--nb-color-scheme: ${scheme}`, `color-scheme: ${scheme}`];
  for (const [name, source] of Object.entries(paletteRoles)) {
    const value = style.getPropertyValue(source).trim();
    if (CSS.supports("color", value)) declarations.push(`--nb-${name}: ${value}`);
  }
  return `:root { ${declarations.join("; ")} }`;
}

export function syncMiniAppPalette(view: WebviewTag) {
  const root = document.documentElement;
  let ready = false;
  let requested = "";
  let revision = 0;
  let installed: string | undefined;

  async function remove(key: string) {
    try { await view.removeInsertedCSS(key); } catch { /* The guest may already have navigated or closed. */ }
  }

  async function refresh() {
    if (!ready) return;
    const css = paletteCSS(root);
    if (css === requested) return;
    requested = css;
    const current = ++revision;
    try {
      const key = await view.insertCSS(css);
      if (revision !== current) { await remove(key); return; }
      const previous = installed;
      installed = key;
      if (previous) await remove(previous);
    } catch {
      if (revision === current) requested = "";
    }
  }

  function documentReady() {
    ready = true;
    requested = ""; // A reload needs the same palette applied to its new document.
    void refresh();
  }

  const observer = new MutationObserver(() => { void refresh(); });
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "style"] });
  view.addEventListener("dom-ready", documentReady);
  return () => {
    observer.disconnect();
    view.removeEventListener("dom-ready", documentReady);
    ready = false;
    revision++;
    if (installed) void remove(installed);
  };
}
