import { translate } from "../shared/lib/i18n";
import type { AppTab } from "../types";

export type GuideAction =
  | "account"
  | "agent"
  | "profiles"
  | "start_session"
  | "identity"
  | "personal_proxies"
  | "projects"
  | "workspaces"
  | Extract<AppTab, "chat" | "skills" | "live" | "usage" | "scheduled" | "automation" | "mini-apps" | "connectors" | "mcp">;

/** Guide actions handled by GuideView itself rather than by opening an app tab. */
export const GUIDE_SPECIAL_ACTIONS: ReadonlySet<GuideAction> = new Set<GuideAction>([
  "account", "agent", "profiles", "start_session", "identity", "personal_proxies", "projects", "workspaces",
]);

export interface GuideFeature {
  id: string;
  icon: string;
  title: string;
  caption: string;
  tint: string;
  action: GuideAction;
  actionLabel: string;
  /** Extra English search words; the visible title and caption are searched too. */
  keywords?: string;
}

export interface GuideFeatureGroup {
  id: string;
  title: string;
  description: string;
  /** Color of the group's dot and of its features' icons. */
  tint: string;
  features: GuideFeature[];
}

export const GUIDE_FEATURE_GROUPS: GuideFeatureGroup[] = [
  {
    id: "browser",
    get title() { return translate("Browser"); },
    get description() { return translate("Profiles, identity, and network for every browser."); },
    tint: "var(--info)",
    features: [
      {
        id: "profiles",
        icon: "person.2.fill",
        get title() { return translate("Profiles"); },
        get caption() { return translate("Create, select, start, or stop profiles."); },
        tint: "var(--accent)",
        action: "profiles",
        get actionLabel() { return translate("Show profiles"); },
      },
      {
        id: "identity",
        icon: "globe",
        get title() { return translate("Identity"); },
        get caption() { return translate("Change country or proxy, or add your own proxies."); },
        tint: "var(--success)",
        action: "identity",
        get actionLabel() { return translate("Open profile actions"); },
        keywords: "country location proxy fingerprint",
      },
      {
        id: "personal-proxies",
        icon: "network",
        get title() { return translate("Personal proxies"); },
        get caption() { return translate("Save your own proxies to use in profiles."); },
        tint: "var(--warn)",
        action: "personal_proxies",
        get actionLabel() { return translate("Manage proxies"); },
        keywords: "proxy socks http",
      },
      {
        id: "traffic",
        icon: "chart.bar.fill",
        get title() { return translate("Traffic"); },
        get caption() { return translate("See usage, requests, and top domains."); },
        tint: "var(--info)",
        action: "usage",
        get actionLabel() { return translate("View usage"); },
        keywords: "usage stats requests",
      },
      {
        id: "live",
        icon: "waveform",
        get title() { return translate("Processes"); },
        get caption() { return translate("Watch and control the active browser."); },
        tint: "var(--red)",
        action: "live",
        get actionLabel() { return translate("Open Processes"); },
        keywords: "running live stop window",
      },
    ],
  },
  {
    id: "agents",
    get title() { return translate("Agent"); },
    get description() { return translate("Who does the work, and where it is kept."); },
    tint: "var(--pink)",
    features: [
      {
        id: "agents",
        icon: "cpu.fill",
        get title() { return translate("Agent"); },
        get caption() { return translate("Use the built-in agent or connect your own CLI."); },
        tint: "var(--purple)",
        action: "agent",
        get actionLabel() { return translate("Choose agent"); },
        keywords: "cli model claude codex",
      },
      {
        id: "conversations",
        icon: "bubble.left.and.bubble.right.fill",
        get title() { return translate("Chat"); },
        get caption() { return translate("Start or continue a task."); },
        tint: "var(--pink)",
        action: "chat",
        get actionLabel() { return translate("Open Chat"); },
        keywords: "task message",
      },
      {
        id: "projects",
        icon: "folder",
        get title() { return translate("Projects"); },
        get caption() { return translate("Each project keeps its own chat and profiles."); },
        tint: "var(--info)",
        action: "projects",
        get actionLabel() { return translate("Show projects"); },
        keywords: "project folder",
      },
      {
        id: "workspaces",
        icon: "square.stack.3d.up.fill",
        get title() { return translate("Workspaces"); },
        get caption() { return translate("Separate sets of profiles and projects."); },
        tint: "var(--success)",
        action: "workspaces",
        get actionLabel() { return translate("Create workspace"); },
        keywords: "workspace",
      },
    ],
  },
  {
    id: "automation",
    get title() { return translate("Tools"); },
    get description() { return translate("Turn one good run into something repeatable."); },
    tint: "var(--success)",
    features: [
      {
        id: "skills",
        icon: "square.grid.2x2.fill",
        get title() { return translate("Skills"); },
        get caption() { return translate("Use or create reusable browser workflows."); },
        tint: "var(--cyan)",
        action: "skills",
        get actionLabel() { return translate("Open Skills"); },
        keywords: "workflow",
      },
      {
        id: "automation",
        icon: "play.rectangle.on.rectangle.fill",
        get title() { return translate("Automation"); },
        get caption() { return translate("Record an agent run and replay it without AI."); },
        tint: "var(--red)",
        action: "automation",
        get actionLabel() { return translate("Open Automation"); },
        keywords: "record replay",
      },
      {
        id: "scheduled",
        icon: "clock.arrow.circlepath",
        get title() { return translate("Schedules"); },
        get caption() { return translate("Run recurring tasks while this device is awake."); },
        tint: "var(--accent)",
        action: "scheduled",
        get actionLabel() { return translate("Open schedules"); },
        keywords: "schedule cron timer recurring",
      },
      {
        id: "mini-apps",
        icon: "desktopcomputer",
        get title() { return translate("Mini Apps"); },
        get caption() { return translate("Apps the agent can work in by name."); },
        tint: "var(--pink)",
        action: "mini-apps",
        get actionLabel() { return translate("Open Mini Apps"); },
        keywords: "apps",
      },
    ],
  },
  {
    id: "integrations",
    get title() { return translate("Integrations"); },
    get description() { return translate("Bring in outside profiles and tools."); },
    tint: "var(--warn)",
    features: [
      {
        id: "connectors",
        icon: "arrow.up.forward.app",
        get title() { return translate("Connectors"); },
        get caption() { return translate("Connect Multilogin profiles and cloud phones."); },
        tint: "var(--purple)",
        action: "connectors",
        get actionLabel() { return translate("Open Connectors"); },
        keywords: "multilogin phone cloud",
      },
      {
        id: "extensions",
        icon: "wrench",
        get title() { return translate("Extensions"); },
        get caption() { return translate("Add MCP servers your agents can use."); },
        tint: "var(--cyan)",
        action: "mcp",
        get actionLabel() { return translate("Open Extensions"); },
        keywords: "mcp server tools",
      },
    ],
  },
];
