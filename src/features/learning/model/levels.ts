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
  /** CSS selector of a whole window to look over; it is lit instead of a single control. */
  area?: string;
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
  illustration: LevelIllustration;
  articleId: string;
  title: string;
  summary: string;
  description: string;
  outcome: string;
  badge: string;
  badgeDescription: string;
  /** Opens the section the level starts in, when an earlier level already taught the way there. */
  open?: (state: AppState) => void;
  steps: LevelStep[];
}

const learn = (target: string) => `[data-learn="${target}"]`;

export const LEVELS: Level[] = [
  {
    id: "orientation",
    icon: "safari",
    tint: "var(--info)",
    illustration: "compass",
    articleId: "interface-tour",
    get title() { return translate("Find your way"); },
    get summary() { return translate("Where everything lives in the app."); },
    get description() { return translate("The narrow bar on the left is your map. Every icon opens one place: projects, proxies, extensions, schedules, this Guide and Processes."); },
    get outcome() { return translate("You will know where to find projects and running browsers."); },
    get badge() { return translate("Navigator"); },
    get badgeDescription() { return translate("Find your projects and open the list of running browsers."); },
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
    ],
  },
  {
    id: "profiles",
    icon: "person.2.fill",
    tint: "var(--success)",
    illustration: "profiles",
    articleId: "browser-profiles",
    get title() { return translate("Browser profiles"); },
    get summary() { return translate("A separate browser for every account."); },
    get description() { return translate("A profile is a separate browser with its own cookies, logins and country. Profiles don’t share them, so you can keep several accounts apart."); },
    get outcome() { return translate("You will know how to create a profile and pick its country and proxy."); },
    get badge() { return translate("Profile keeper"); },
    get badgeDescription() { return translate("Open the profile creator and explore the country and proxy settings."); },
    open: (state) => state.showLiveOverview(),
    steps: [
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
        area: ".profile-create-dialog",
        check: ({ find }) => !find(".profile-create-dialog"),
      },
    ],
  },
  {
    id: "proxies",
    icon: "globe",
    tint: "var(--warn)",
    illustration: "proxy",
    articleId: "proxies",
    get title() { return translate("Proxies and countries"); },
    get summary() { return translate("Open sites as if you were in another country."); },
    get description() { return translate("A proxy sends the browser’s traffic through another computer, so websites see that computer’s country and IP address."); },
    get outcome() { return translate("You will know where to add your own proxy."); },
    get badge() { return translate("Globetrotter"); },
    get badgeDescription() { return translate("Find your personal proxies and open the form to add one."); },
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
        area: ".manual-proxy-modal",
        check: ({ find }) => !find(".manual-proxy-modal"),
      },
    ],
  },
  {
    id: "agent-chat",
    icon: "bubble.left.and.bubble.right.fill",
    tint: "var(--pink)",
    illustration: "chat",
    articleId: "agent-and-chat",
    get title() { return translate("Talk to the agent"); },
    get summary() { return translate("Describe a task in plain words."); },
    get description() { return translate("The agent is an AI that uses the browser for you. You write what you need, it opens pages, clicks and collects the result."); },
    get outcome() { return translate("You will know how to choose an agent and write your first task."); },
    get badge() { return translate("Commander"); },
    get badgeDescription() { return translate("Choose a model and draft your first task for the agent."); },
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
        get hint() { return translate("Click the agent name below the message field, choose an agent, then click Connect or Set up."); },
        target: ["agent-connect", "agent-picker"],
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
    id: "skills",
    icon: "sparkles",
    tint: "var(--cyan)",
    illustration: "skills",
    articleId: "skills",
    get title() { return translate("Skills"); },
    get summary() { return translate("Ready-made workflows for the agent."); },
    get description() { return translate("A skill is a saved instruction the agent can follow: log in with a password manager, reply on social networks, collect data."); },
    get outcome() { return translate("You will know where to find skills and your own saved ones."); },
    get badge() { return translate("Skill collector"); },
    get badgeDescription() { return translate("Find your saved skills in My skills."); },
    steps: [
      {
        id: "skills",
        get title() { return translate("Open Skills"); },
        get hint() { return translate("Click the puzzle icon in the left bar, then choose “Skills”."); },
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
    illustration: "automation",
    articleId: "automation",
    get title() { return translate("Automation"); },
    get summary() { return translate("Record once, replay without AI."); },
    get description() { return translate("Automation remembers what was done in the browser and repeats it step by step. A replay does not use AI, so it is fast and always the same."); },
    get outcome() { return translate("You will know the three parts of Automation."); },
    get badge() { return translate("Automator"); },
    get badgeDescription() { return translate("Explore the workflow builder and find the results of automation runs."); },
    open: (state) => state.setTab("chat"),
    steps: [
      {
        id: "open",
        get title() { return translate("Open Automation"); },
        get hint() { return translate("Click the logo at the top left to open chat, then click + next to the tabs and choose “Automation”."); },
        // From anywhere but the chat, the way there starts at the logo.
        target: ["view-automation", "new-tab", "nav-home"],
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
    illustration: "schedule",
    articleId: "schedules",
    get title() { return translate("Schedules"); },
    get summary() { return translate("Tasks that repeat on their own."); },
    get description() { return translate("A schedule runs a task again and again: every morning, every hour or on chosen days."); },
    get outcome() { return translate("You will know how to set up a recurring task."); },
    get badge() { return translate("Timekeeper"); },
    get badgeDescription() { return translate("Open the schedule editor for a recurring task."); },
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
        area: ".schedule-editor",
        check: ({ find }) => !find(".schedule-editor"),
      },
    ],
  },
];

export interface Rank {
  /** Completed levels the rank needs. */
  minLevels: number;
  title: string;
}

export const RANKS: Rank[] = [
  { minLevels: 0, get title() { return translate("Newcomer"); } },
  { minLevels: 2, get title() { return translate("Explorer"); } },
  { minLevels: 4, get title() { return translate("Operator"); } },
  { minLevels: 6, get title() { return translate("Automation pro"); } },
  { minLevels: LEVELS.length, get title() { return translate("Nextbrowser master"); } },
];

export function rankFor(levels: number): { current: Rank; next?: Rank } {
  const index = RANKS.reduce((found, rank, i) => (levels >= rank.minLevels ? i : found), 0);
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
