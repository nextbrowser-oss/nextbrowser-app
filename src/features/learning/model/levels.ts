import { translate } from "../../../shared/lib/i18n";
import type { useStore } from "../../../store";

type AppState = ReturnType<typeof useStore.getState>;

export interface PracticeContext {
  state: AppState;
  /** The first visible element matching a CSS selector. */
  find: (selector: string) => Element | null;
}

export interface LevelStep {
  id: string;
  title: string;
  hint: string;
  /** `data-learn` values of the control the step points at, best first: the first one on screen is highlighted. */
  target?: string | string[];
  /** True once the user has done the step in the real interface. */
  check: (context: PracticeContext) => boolean;
  /** True when the step is already taken care of and is passed over. */
  skip?: (context: PracticeContext) => boolean;
}

export type LevelIllustration = "compass" | "profiles" | "chat" | "proxy" | "skills" | "automation" | "schedule";

/** The targets of a step in the order they should be tried. */
export const stepTargets = (step: LevelStep): string[] => (step.target === undefined ? [] : Array.isArray(step.target) ? step.target : [step.target]);

export interface Level {
  id: string;
  icon: string;
  tint: string;
  xp: number;
  illustration: LevelIllustration;
  articleId: string;
  title: string;
  summary: string;
  description: string[];
  outcome: string;
  badge: string;
  steps: LevelStep[];
}

const learn = (target: string) => `[data-learn="${target}"]`;

export const LEVELS: Level[] = [
  {
    id: "orientation",
    icon: "safari",
    tint: "var(--info)",
    xp: 50,
    illustration: "compass",
    articleId: "interface-tour",
    get title() { return translate("Find your way"); },
    get summary() { return translate("Where everything lives in the app."); },
    get description() {
      return [
        translate("The narrow bar on the left is your map. Every icon opens one place: projects, proxies, extensions, schedules, this Guide and Processes."),
        translate("In this level you will open three of them yourself. Nothing is changed or deleted: you only look around."),
      ];
    },
    get outcome() { return translate("You will know where to find projects, running browsers and this Guide."); },
    get badge() { return translate("Navigator"); },
    steps: [
      {
        id: "projects",
        get title() { return translate("Open your projects"); },
        get hint() { return translate("Click the folder icon in the left bar. A list of your projects opens next to it."); },
        target: "nav-projects",
        check: ({ find }) => !!find(".recent-projects[role=dialog]"),
      },
      {
        id: "processes",
        get title() { return translate("Open Processes"); },
        get hint() { return translate("Click the pulse icon in the left bar. Here you see every browser and whether it is running."); },
        target: "nav-live",
        check: ({ state }) => state.tab === "live",
      },
      {
        id: "guide",
        get title() { return translate("Come back to the Guide"); },
        get hint() { return translate("Click the open book icon in the left bar."); },
        target: "nav-guide",
        check: ({ state }) => state.tab === "guide",
      },
    ],
  },
  {
    id: "profiles",
    icon: "person.2.fill",
    tint: "var(--success)",
    xp: 75,
    illustration: "profiles",
    articleId: "browser-profiles",
    get title() { return translate("Browser profiles"); },
    get summary() { return translate("A separate browser for every account."); },
    get description() {
      return [
        translate("A profile is a separate browser with its own cookies, logins and country. Profiles don’t share them, so you can keep several accounts apart."),
        translate("The agent always works inside a profile you choose. In this level you will open the profile creator and see what a profile is made of."),
      ];
    },
    get outcome() { return translate("You will know how to create a profile and pick its country and proxy."); },
    get badge() { return translate("Profile keeper"); },
    steps: [
      {
        id: "processes",
        get title() { return translate("Open Processes"); },
        get hint() { return translate("Click the pulse icon in the left bar. Your profiles are shown as cards."); },
        target: "nav-live",
        check: ({ state }) => state.tab === "live",
      },
      {
        id: "creator",
        get title() { return translate("Open the profile creator"); },
        get hint() { return translate("Click “Create profile” at the top of Processes."); },
        target: "create-profile",
        check: ({ find }) => !!find(".profile-create-dialog"),
      },
      {
        id: "close",
        get title() { return translate("Create the profile or close the window"); },
        get hint() { return translate("Look at the fields: name, browser and proxy. Create a profile if you need one, or close the window with ×."); },
        check: ({ find }) => !find(".profile-create-dialog"),
      },
    ],
  },
  {
    id: "agent-chat",
    icon: "bubble.left.and.bubble.right.fill",
    tint: "var(--pink)",
    xp: 100,
    illustration: "chat",
    articleId: "agent-and-chat",
    get title() { return translate("Talk to the agent"); },
    get summary() { return translate("Describe a task in plain words."); },
    get description() {
      return [
        translate("The agent is an AI that uses the browser for you. You write what you need, it opens pages, clicks and collects the result."),
        translate("You choose which agent works: the built-in one or your own CLI, such as Claude Code or Codex. The task is not sent until you press Send."),
      ];
    },
    get outcome() { return translate("You will know how to choose an agent and write your first task."); },
    get badge() { return translate("Commander"); },
    steps: [
      {
        id: "chat",
        get title() { return translate("Open the project chat"); },
        get hint() { return translate("Click the Nextbrowser logo at the top left. It always brings you back to the chat."); },
        target: "nav-home",
        check: ({ state }) => state.tab === "chat",
      },
      {
        id: "connect",
        get title() { return translate("Connect the agent"); },
        get hint() { return translate("The message field stays grey until an agent is connected. Press the Connect or Set up button in the chat and follow the steps."); },
        target: "agent-connect",
        check: ({ state }) => state.agentReady(),
        skip: ({ state }) => state.agentReady(),
      },
      {
        id: "picker",
        get title() { return translate("Open the model choice"); },
        get hint() { return translate("Click the agent name under the message field. Here you choose the provider and model of the built-in agent."); },
        target: "agent-picker",
        check: ({ find }) => !!find(".agent-model-picker[role=dialog]"),
      },
      {
        id: "draft",
        get title() { return translate("Write a task"); },
        get hint() { return translate("Type a task in the message field, for example: “Open example.com and tell me the page title”. You don’t have to send it."); },
        target: "composer",
        check: ({ find }) => ((find(learn("composer")) as HTMLTextAreaElement | null)?.value.trim().length ?? 0) >= 10,
      },
    ],
  },
  {
    id: "proxies",
    icon: "globe",
    tint: "var(--warn)",
    xp: 75,
    illustration: "proxy",
    articleId: "proxies",
    get title() { return translate("Proxies and countries"); },
    get summary() { return translate("Open sites as if you were in another country."); },
    get description() {
      return [
        translate("A proxy sends the browser’s traffic through another computer, so websites see that computer’s country and IP address."),
        translate("Profiles can use the Nextbrowser proxy or your own. Save your own proxies once and reuse them in any profile."),
      ];
    },
    get outcome() { return translate("You will know where to add your own proxy."); },
    get badge() { return translate("Globetrotter"); },
    steps: [
      {
        id: "list",
        get title() { return translate("Open personal proxies"); },
        get hint() { return translate("Click the network icon in the left bar."); },
        target: "nav-proxy",
        check: ({ find }) => !!find(".personal-proxy-popover[role=dialog]"),
      },
      {
        id: "create",
        get title() { return translate("Open the form for a new proxy"); },
        get hint() { return translate("Click + next to the search field."); },
        target: "proxy-create",
        check: ({ find }) => !!find(".manual-proxy-modal"),
      },
      {
        id: "close",
        get title() { return translate("Save the proxy or close the form"); },
        get hint() { return translate("Paste a proxy address if you have one, or close the form. You can come back to it at any time."); },
        check: ({ find }) => !find(".manual-proxy-modal"),
      },
    ],
  },
  {
    id: "skills",
    icon: "sparkles",
    tint: "var(--cyan)",
    xp: 100,
    illustration: "skills",
    articleId: "skills",
    get title() { return translate("Skills"); },
    get summary() { return translate("Ready-made workflows for the agent."); },
    get description() {
      return [
        translate("A skill is a saved instruction the agent can follow: log in with a password manager, reply on social networks, collect data."),
        translate("Skills work with any connected agent. Your own skills are kept under “My skills”."),
      ];
    },
    get outcome() { return translate("You will know where to find skills and your own saved ones."); },
    get badge() { return translate("Skill collector"); },
    steps: [
      {
        id: "extensions",
        get title() { return translate("Open Extensions"); },
        get hint() { return translate("Click the puzzle icon in the left bar."); },
        target: "nav-extensions",
        check: ({ find, state }) => !!find(".sidebar-extensions[role=dialog]") || state.tab === "skills",
      },
      {
        id: "skills",
        get title() { return translate("Open Skills"); },
        get hint() { return translate("Choose “Skills” in the list that opened."); },
        target: ["nav-skills", "nav-extensions"],
        check: ({ state }) => state.tab === "skills",
      },
      {
        id: "mine",
        get title() { return translate("Open “My skills”"); },
        get hint() { return translate("Click “My skills” in the row of categories at the top."); },
        target: "skills-tab-my-skills",
        check: ({ find }) => find(learn("skills-tab-my-skills"))?.getAttribute("aria-selected") === "true",
      },
    ],
  },
  {
    id: "automation",
    icon: "play.rectangle.on.rectangle.fill",
    tint: "var(--red)",
    xp: 125,
    illustration: "automation",
    articleId: "automation",
    get title() { return translate("Automation"); },
    get summary() { return translate("Record once, replay without AI."); },
    get description() {
      return [
        translate("Automation remembers what was done in the browser and repeats it step by step. A replay does not use AI, so it is fast and always the same."),
        translate("Recorder captures a run, Workflow Builder lets you edit the steps, and Artifact Center keeps the files your runs save."),
      ];
    },
    get outcome() { return translate("You will know the three parts of Automation."); },
    get badge() { return translate("Automator"); },
    steps: [
      {
        id: "open",
        get title() { return translate("Open Automation"); },
        get hint() { return translate("Go to the chat with the logo at the top left, then click “Automation” in the tabs above the chat."); },
        // From anywhere but the chat, the way there starts at the logo.
        target: ["view-automation", "nav-home"],
        check: ({ state }) => state.tab === "automation",
      },
      {
        id: "builder",
        get title() { return translate("Open Workflow Builder"); },
        get hint() { return translate("Click “Workflow Builder” in the row of sections."); },
        target: "automation-workflows",
        check: ({ find }) => !!find(`${learn("automation-workflows")}.active`),
      },
      {
        id: "artifacts",
        get title() { return translate("Open Artifact Center"); },
        get hint() { return translate("Click “Artifact Center”. Files saved by your runs appear here."); },
        target: "automation-artifacts",
        check: ({ find }) => !!find(`${learn("automation-artifacts")}.active`),
      },
    ],
  },
  {
    id: "schedules",
    icon: "clock.arrow.circlepath",
    tint: "var(--accent)",
    xp: 125,
    illustration: "schedule",
    articleId: "schedules",
    get title() { return translate("Schedules"); },
    get summary() { return translate("Tasks that repeat on their own."); },
    get description() {
      return [
        translate("A schedule runs a task again and again: every morning, every hour or on chosen days."),
        translate("Schedules run while this device is awake, even when the Nextbrowser window is closed."),
      ];
    },
    get outcome() { return translate("You will know how to set up a recurring task."); },
    get badge() { return translate("Timekeeper"); },
    steps: [
      {
        id: "open",
        get title() { return translate("Open Schedules"); },
        get hint() { return translate("Click the clock icon in the left bar."); },
        target: "nav-scheduled",
        check: ({ state }) => state.utilityDialog === "scheduled" || state.tab === "scheduled",
      },
      {
        id: "new",
        get title() { return translate("Start a new schedule"); },
        get hint() { return translate("Click “New schedule”."); },
        target: "schedule-new",
        check: ({ find }) => !!find(".schedule-editor"),
      },
      {
        id: "close",
        get title() { return translate("Save the schedule or close the form"); },
        get hint() { return translate("Look at the time and the days. Save a schedule if you need one, or close the form."); },
        check: ({ find }) => !find(".schedule-editor"),
      },
    ],
  },
];

export const TOTAL_XP = LEVELS.reduce((sum, level) => sum + level.xp, 0);

export interface Rank {
  minXp: number;
  title: string;
}

export const RANKS: Rank[] = [
  { minXp: 0, get title() { return translate("Newcomer"); } },
  { minXp: 125, get title() { return translate("Explorer"); } },
  { minXp: 300, get title() { return translate("Operator"); } },
  { minXp: 500, get title() { return translate("Automation pro"); } },
  { minXp: TOTAL_XP, get title() { return translate("Nextbrowser master"); } },
];

export function rankFor(xp: number): { current: Rank; next?: Rank } {
  const index = RANKS.reduce((found, rank, i) => (xp >= rank.minXp ? i : found), 0);
  return { current: RANKS[index], next: RANKS[index + 1] };
}

export type LevelState = "complete" | "available" | "locked";

/** Levels open one after another: each needs the one before it. */
export function levelStates(completed: ReadonlySet<string>): LevelState[] {
  return LEVELS.map((level, index) => {
    if (completed.has(level.id)) return "complete";
    if (index === 0 || completed.has(LEVELS[index - 1].id)) return "available";
    return "locked";
  });
}

export function earnedXp(completed: ReadonlySet<string>): number {
  return LEVELS.filter((level) => completed.has(level.id)).reduce((sum, level) => sum + level.xp, 0);
}
