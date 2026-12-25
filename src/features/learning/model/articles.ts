import { translate } from "../../../shared/lib/i18n";
import agentPicker from "../../../assets/guide/agent-picker.webp";
import automationBuilder from "../../../assets/guide/automation-builder.webp";
import automationRecorder from "../../../assets/guide/automation-recorder.webp";
import chatDraft from "../../../assets/guide/chat-draft.webp";
import overview from "../../../assets/guide/overview.webp";
import processes from "../../../assets/guide/processes.webp";
import profileCreate from "../../../assets/guide/profile-create.webp";
import projects from "../../../assets/guide/projects.webp";
import proxyForm from "../../../assets/guide/proxy-form.webp";
import proxyPopover from "../../../assets/guide/proxy-popover.webp";
import scheduleEditor from "../../../assets/guide/schedule-editor.webp";
import skills from "../../../assets/guide/skills.webp";

export interface ArticleImage {
  src: string;
  alt: string;
}

export interface ArticleSection {
  heading: string;
  paragraphs: string[];
  image?: ArticleImage;
}

export interface Article {
  id: string;
  icon: string;
  tint: string;
  minutes: number;
  title: string;
  lead: string;
  cover: ArticleImage;
  sections: ArticleSection[];
}

const image = (src: string, alt: () => string): ArticleImage => ({ src, get alt() { return alt(); } });

export const ARTICLES: Article[] = [
  {
    id: "interface-tour",
    icon: "safari",
    tint: "var(--info)",
    minutes: 2,
    get title() { return translate("A quick tour of the interface"); },
    get lead() { return translate("Three areas: the left bar, the tabs above the chat and the chat itself."); },
    cover: image(overview, () => translate("Nextbrowser with the chat open")),
    get sections() {
      return [
        {
          heading: translate("The left bar"),
          paragraphs: [
            translate("The logo opens nextbrowser.com. Below it are your profile, Projects, personal proxies, Extensions, Schedules, this Guide and Processes."),
            translate("Settings and Sign out are at the bottom."),
          ],
          image: image(projects, () => translate("The Projects list opened from the left bar")),
        },
        {
          heading: translate("Projects and sessions"),
          paragraphs: [
            translate("A project keeps its chat, its files and the profiles it works with. Start a new project for every separate job, so tasks don’t get mixed up."),
          ],
        },
        {
          heading: translate("The way back"),
          paragraphs: [
            translate("Select a session tab at the top to return to its chat. If all tabs are closed, use + to reopen a session."),
          ],
        },
      ];
    },
  },
  {
    id: "browser-profiles",
    icon: "person.2.fill",
    tint: "var(--success)",
    minutes: 3,
    get title() { return translate("Browser profiles"); },
    get lead() { return translate("Why every account needs its own profile, and how to create one."); },
    cover: image(processes, () => translate("Processes with two profiles")),
    get sections() {
      return [
        {
          heading: translate("What a profile is"),
          paragraphs: [
            translate("A profile is a separate browser with its own cookies, logins and history. Profiles don’t share them, so your accounts stay apart."),
            translate("Processes shows every profile as a card. A running profile has a live preview; a stopped one opens with a click."),
          ],
          image: image(processes, () => translate("Profile cards in Processes")),
        },
        {
          heading: translate("Creating a profile"),
          paragraphs: [
            translate("Click “Create profile”, give it a name, choose the browser and how it connects: the Nextbrowser proxy with a country, your personal proxy or no proxy."),
          ],
          image: image(profileCreate, () => translate("The profile creator")),
        },
        {
          heading: translate("Good habits"),
          paragraphs: [
            translate("One account, one profile. Name profiles after what they are for, for example “shop-us” or “research-de”."),
          ],
        },
      ];
    },
  },
  {
    id: "agent-and-chat",
    icon: "bubble.left.and.bubble.right.fill",
    tint: "var(--pink)",
    minutes: 3,
    get title() { return translate("The agent and the chat"); },
    get lead() { return translate("How to give the agent a task it can finish."); },
    cover: image(agentPicker, () => translate("Provider & model of the built-in agent")),
    get sections() {
      return [
        {
          heading: translate("Choosing the agent"),
          paragraphs: [
            translate("A new project asks which agent should work in it: the built-in Nextbrowser agent or your own CLI, such as Claude Code or Codex. You can change it while the chat is empty."),
            translate("The button under the message field opens Provider & model, where you choose the model the built-in agent uses."),
          ],

        },
        {
          heading: translate("Writing a good task"),
          paragraphs: [
            translate("Say which site to open, what to do there and what result you want. For example: “Open example.com, collect the five newest titles and save them as a table.”"),
            translate("The agent works in the profile selected for the chat. Nothing happens until you press Send."),
          ],
          image: image(chatDraft, () => translate("A task written in the chat")),
        },
        {
          heading: translate("Watching the work"),
          paragraphs: [
            translate("While the agent works, open Processes to watch the browser live and take over if needed."),
          ],
        },
      ];
    },
  },
  {
    id: "proxies",
    icon: "globe",
    tint: "var(--warn)",
    minutes: 2,
    get title() { return translate("Proxies and countries"); },
    get lead() { return translate("Which proxy to use and where to keep your own."); },
    cover: image(proxyPopover, () => translate("The personal proxies list")),
    get sections() {
      return [
        {
          heading: translate("The Nextbrowser proxy"),
          paragraphs: [
            translate("A profile on the Nextbrowser proxy gets a country when you create it. You can change the country later from the profile’s menu."),
          ],
        },
        {
          heading: translate("Your own proxies"),
          paragraphs: [
            translate("Personal proxies are saved once in the left bar and can then be chosen in any profile. Paste a single address or import a list."),
          ],
          image: image(proxyForm, () => translate("Adding a personal proxy")),
        },
      ];
    },
  },
  {
    id: "skills",
    icon: "sparkles",
    tint: "var(--cyan)",
    minutes: 2,
    get title() { return translate("Skills"); },
    get lead() { return translate("Ready-made workflows that save you from explaining the same thing twice."); },
    cover: image(skills, () => translate("The Skills page")),
    get sections() {
      return [
        {
          heading: translate("What a skill does"),
          paragraphs: [
            translate("A skill tells the agent how to do one job well: fill a login from a password manager, reply on a social network, extract data from a page."),
            translate("Skills are grouped by category. Your own saved skills and scripts have their own tabs."),
          ],
          image: image(skills, () => translate("Skill categories and cards")),
        },
        {
          heading: translate("Running a skill"),
          paragraphs: [
            translate("Connect an agent first, then press Run on a card. Skills work with any connected agent."),
          ],
        },
      ];
    },
  },
  {
    id: "automation",
    icon: "play.rectangle.on.rectangle.fill",
    tint: "var(--red)",
    minutes: 3,
    get title() { return translate("Automation"); },
    get lead() { return translate("Turn one successful run into a repeatable workflow."); },
    cover: image(automationRecorder, () => translate("Automation Studio")),
    get sections() {
      return [
        {
          heading: translate("Recorder"),
          paragraphs: [
            translate("Start recording, do the task in the browser once and stop. The run is saved with every step."),
          ],
          image: image(automationRecorder, () => translate("The Recorder section")),
        },
        {
          heading: translate("Workflow Builder"),
          paragraphs: [
            translate("Open a recording as a workflow to check each step and choose the exact page elements. A workflow replays without AI, so it is fast and predictable."),
          ],
          image: image(automationBuilder, () => translate("The Workflow Builder section")),
        },
        {
          heading: translate("Artifact Center"),
          paragraphs: [
            translate("Files that workflows save, such as tables and exports, are kept here on this computer."),
          ],
        },
      ];
    },
  },
  {
    id: "schedules",
    icon: "clock.arrow.circlepath",
    tint: "var(--accent)",
    minutes: 2,
    get title() { return translate("Schedules"); },
    get lead() { return translate("Let tasks run by themselves at the time you choose."); },
    cover: image(scheduleEditor, () => translate("A new schedule")),
    get sections() {
      return [
        {
          heading: translate("Setting up a schedule"),
          paragraphs: [
            translate("Open Schedules from the left bar and press “New schedule”. Choose the time, the days and what should run."),
          ],
          image: image(scheduleEditor, () => translate("Time and days of a schedule")),
        },
        {
          heading: translate("When it runs"),
          paragraphs: [
            translate("Schedules run while this device is awake, even when the Nextbrowser window is closed."),
          ],
        },
      ];
    },
  },
];

export const articleById = (id?: string) => ARTICLES.find((article) => article.id === id);
