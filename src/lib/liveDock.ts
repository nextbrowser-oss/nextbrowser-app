export const livePanels = ["live", "chat", "projects"] as const;
export type MiniPanel = `mini:${string}`;
export type SessionPanel = `session:${string}`;
export type LivePanel = typeof livePanels[number] | MiniPanel | SessionPanel;
export const sessionPanel = (id: string): SessionPanel => `session:${encodeURIComponent(id)}`;
export const isSessionPanel = (value: unknown): value is SessionPanel =>
  typeof value === "string" && /^session:[^,|/\s]+$/.test(value);
export const isChatPanel = (panel: LivePanel): panel is "chat" | SessionPanel =>
  panel === "chat" || isSessionPanel(panel);
export const isMiniPanel = (value: unknown): value is MiniPanel =>
  typeof value === "string" && /^mini:(?:[a-z][a-z0-9-]{1,47}|workspace\.[a-f0-9]{64})$/.test(value);
export const miniPanel = (id: string): MiniPanel => `mini:${id}`;
export function panelIds(layout: Dock): LivePanel[] {
  return "tabs" in layout ? layout.tabs : [...panelIds(layout.first), ...panelIds(layout.second)];
}
export type Edge = "left" | "right" | "top" | "bottom" | "center";
type Axis = "x" | "y";
export type Dock = { tabs: LivePanel[] } | { axis: Axis; percent: number; first: Dock; second: Dock };
export interface Rect { left: number; top: number; width: number; height: number }
export interface Group extends Rect { tabs: LivePanel[]; selected: LivePanel }
export interface Divider extends Rect { path: string; axis: Axis; span: number; percent: number }
export const dockKey = "nextbrowser.appearance.liveDock.v1";
export const dockFocusKey = "nextbrowser.appearance.liveDockFocus.v1";
export function readDockFocus(saved: string | null): LivePanel[] {
  const panels = saved?.split(",");
  if (panels && new Set(panels).size === panels.length && livePanels.every(panel => panels.includes(panel))
    && panels.every(panel => livePanels.some(id => id === panel) || isMiniPanel(panel) || isSessionPanel(panel))) return panels as LivePanel[];
  return ["chat", "projects", "live"];
}
export const limitSplit = (percent: number) => Math.min(80, Math.max(20, Math.round(percent)));

export function readDock(saved: string | null, legacyWidth: string | null): Dock {
  const seen = new Set<LivePanel>();
  function valid(node: Dock | null, depth: number): boolean {
    if (!node || typeof node !== "object" || depth > 64) return false;
    if ("tabs" in node) return Array.isArray(node.tabs) && node.tabs.length > 0 && node.tabs.every(tab => {
      if ((!livePanels.some(id => id === tab) && !isMiniPanel(tab) && !isSessionPanel(tab)) || seen.has(tab)) return false;
      seen.add(tab);
      return true;
    });
    return (node.axis === "x" || node.axis === "y") && Number.isInteger(node.percent)
      && node.percent >= 20 && node.percent <= 80 && valid(node.first, depth + 1) && valid(node.second, depth + 1);
  }
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (valid(parsed, 0) && livePanels.every(id => seen.has(id))) return parsed;
    } catch { /* Fall back to the original workspace layout. */ }
  }
  const width = Number(legacyWidth);
  return { axis: "x", percent: width >= 30 && width <= 65 ? Math.round(width) : 52,
    first: { tabs: ["live"] }, second: { tabs: ["chat", "projects"] } };
}

export function without(node: Dock, panel: LivePanel): Dock | null {
  if ("tabs" in node) {
    const tabs = node.tabs.filter(tab => tab !== panel);
    return tabs.length ? { tabs } : null;
  }
  const first = without(node.first, panel), second = without(node.second, panel);
  return first && second ? { ...node, first, second } : first ?? second;
}

export function dockPanel(layout: Dock, panel: LivePanel, target: LivePanel, edge: Edge): Dock {
  if (panel === target || !panelIds(layout).includes(target)) return layout;
  function insert(node: Dock): Dock {
    if (!("tabs" in node)) return { ...node, first: insert(node.first), second: insert(node.second) };
    if (!node.tabs.includes(target)) return node;
    if (edge === "center") return { tabs: [...node.tabs, panel] };
    const before = edge === "left" || edge === "top";
    const own = { tabs: [panel] };
    return { axis: edge === "left" || edge === "right" ? "x" : "y", percent: 50,
      first: before ? own : node, second: before ? node : own };
  }
  const rest = without(layout, panel);
  return rest ? insert(rest) : layout;
}

/** Split a tab from its group first. An already detached tab moves alongside the other pane. */
export function dockTarget(groups: Group[], panel: LivePanel, groupWith = false) {
  const own = groups.find(group => group.tabs.includes(panel));
  const others = groups.filter(group => group !== own);
  const other = isChatPanel(panel) ? others.find(group => group.tabs.some(isChatPanel)) ?? others[0] : others[0];
  if (groupWith) return other?.selected;
  if (own && own.selected !== panel) return own.selected;
  return own?.tabs.find(tab => tab !== panel && isChatPanel(tab))
    ?? own?.tabs.find(tab => tab !== panel) ?? other?.selected;
}

export function resizeDock(node: Dock, path: string, percent: number): Dock {
  if ("tabs" in node) return node;
  if (!path) return { ...node, percent: limitSplit(percent) };
  const child = path[0] === "0" ? "first" : "second";
  return { ...node, [child]: resizeDock(node[child], path.slice(1), percent) };
}

/** The split right beside the Live browser's own group, and whether Live is its first side. */
export function liveSplit(node: Dock, path = ""): { path: string; liveFirst: boolean } | undefined {
  if ("tabs" in node) return undefined;
  const holdsLive = (child: Dock) => "tabs" in child && child.tabs.includes("live");
  if (holdsLive(node.first)) return { path, liveFirst: true };
  if (holdsLive(node.second)) return { path, liveFirst: false };
  return liveSplit(node.first, path + "0") ?? liveSplit(node.second, path + "1");
}

function splitAt(node: Dock, path: string): Dock {
  if (!path || "tabs" in node) return node;
  return splitAt(path[0] === "0" ? node.first : node.second, path.slice(1));
}

/** The Live browser's share of its split, in percent. */
export function liveShare(layout: Dock): number | undefined {
  const split = liveSplit(layout);
  const node = split && splitAt(layout, split.path);
  if (!split || !node || "tabs" in node) return undefined;
  return split.liveFirst ? node.percent : 100 - node.percent;
}

export function withLiveShare(layout: Dock, share: number): Dock {
  const split = liveSplit(layout);
  return split ? resizeDock(layout, split.path, split.liveFirst ? share : 100 - share) : layout;
}

/** A phone screen is narrow, so its Live browser starts narrower than a browser's. */
export type LiveDevice = "browser" | "phone";
export const DEFAULT_LIVE_SHARE: Record<LiveDevice, number> = { browser: 52, phone: 30 };
export const liveShareKey = (device: LiveDevice) => `nextbrowser.liveDock.share.${device}`;

export function readLiveShare(saved: string | null): number | undefined {
  const share = Number(saved);
  return saved !== null && Number.isInteger(share) && share >= 20 && share <= 80 ? share : undefined;
}

export function dockFrames(layout: Dock, bounds: Rect, browserOpen: boolean, focus: LivePanel[], projectsPinned = false, available: (panel: LivePanel) => boolean = () => true) {
  const groups: Group[] = [], dividers: Divider[] = [];
  const shown = (tab: LivePanel) => available(tab) && (tab !== "live" || browserOpen) && (tab !== "projects" || !projectsPinned);
  const visible = (node: Dock): boolean => "tabs" in node ? node.tabs.some(shown) : visible(node.first) || visible(node.second);
  function visit(node: Dock, rect: Rect, path: string) {
    if ("tabs" in node) {
      const tabs = node.tabs.filter(shown);
      const selected = focus.find(tab => tabs.includes(tab)) ?? tabs[0];
      if (selected) groups.push({ ...rect, tabs, selected });
      return;
    }
    if (!visible(node.first)) return visit(node.second, rect, path + "1");
    if (!visible(node.second)) return visit(node.first, rect, path + "0");
    const [size, start] = node.axis === "x" ? ["width", "left"] as const : ["height", "top"] as const;
    const gap = Math.min(9, rect[size]), span = rect[size] - gap;
    const first = Math.round(span * node.percent / 100);
    visit(node.first, { ...rect, [size]: first }, path + "0");
    dividers.push({ ...rect, [start]: rect[start] + first, [size]: gap, path, axis: node.axis, span, percent: node.percent });
    visit(node.second, { ...rect, [start]: rect[start] + first + gap, [size]: span - first }, path + "1");
  }
  visit(layout, bounds, "");
  return { groups, dividers };
}

export function dropAt(groups: Group[], panel: LivePanel, x: number, y: number) {
  const group = groups.find(g => x >= g.left && y >= g.top && x < g.left + g.width && y < g.top + g.height);
  if (!group) return;
  const target = group.selected !== panel ? group.selected : group.tabs.find(tab => tab !== panel);
  if (!target) return;
  const dx = (x - group.left) / group.width, dy = (y - group.top) / group.height;
  const distance = Math.min(dx, 1 - dx, dy, 1 - dy);
  let edge: Edge = "center";
  if (group.tabs.includes(panel) || distance < 0.28) {
    if (distance === dx) edge = "left";
    else if (distance === 1 - dx) edge = "right";
    else edge = distance === dy ? "top" : "bottom";
  }
  return { target, edge };
}
