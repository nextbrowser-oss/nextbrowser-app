import { translate } from "../../../shared/lib/i18n";

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface FaqGroup {
  id: string;
  title: string;
  items: FaqItem[];
}

const path = (...labels: string[]) => labels.map((label) => translate(label)).join(" → ");

export const faqGroups = (): FaqGroup[] => [
  {
    id: "first-steps",
    title: translate("First steps"),
    items: [
      {
        id: "agent-required",
        question: translate("Do I need Claude Code or Codex?"),
        answer: translate("No. After sign-in the built-in Nextbrowser agent works with a free model for profiles on this computer. For a VPS profile or a Multilogin cloud phone, connect Claude Code, Codex, or another installed CLI agent in agent settings."),
      },
      {
        id: "profile-session",
        question: translate("What is the difference between a profile and a session?"),
        answer: translate("A profile is a saved browser identity: fingerprint, proxy, cookies, and storage. A session is that profile running as a browser that you and the agent can control."),
      },
      {
        id: "own-proxy",
        question: translate("Can I use my own proxy?"),
        answer: translate("Yes. Add it under %1 and use it for a profile. Its traffic goes through your proxy provider instead of the Nextbrowser allowance.", translate("Personal proxies")),
      },
    ],
  },
  {
    id: "profile-start",
    title: translate("Starting a profile"),
    items: [
      {
        id: "proxy-account",
        question: translate("What does “We couldn’t set up your proxy account” mean?"),
        answer: translate("The Nextbrowser service could not prepare the managed proxy for your account, so the profile was stopped. Try again in a minute. If it keeps happening, message support in Discord with the Ref code. A profile with your own proxy still starts meanwhile."),
      },
      {
        id: "allocation",
        question: translate("What does “%1” mean?", translate("Allocation unavailable")),
        answer: translate("%1 could not load the proxy traffic of your account. Press %2. If the message stays, contact support or use your own proxy.", translate("Proxy usage"), translate("Refresh proxy usage")),
      },
      {
        id: "api-key",
        question: translate("Why is my API key rejected?"),
        answer: translate("Nextbrowser needs a Nextbrowser API key; a Clawbrowser key does not work. Sign out and sign in again to get a new key."),
      },
      {
        id: "vpn",
        question: translate("Why doesn’t a profile start while my VPN is on?"),
        answer: translate("Profiles connect to their proxy directly, so a VPN in system-proxy mode does not carry them. Turn on TUN (VPN) mode in your VPN app, or let gate.nodemaven.com bypass the VPN."),
      },
    ],
  },
  {
    id: "processes",
    title: translate("Processes"),
    items: [
      {
        id: "mission-control",
        question: translate("Why does the browser show up separately in Mission Control?"),
        answer: translate("On macOS the browser is its own window, kept under the %1 panel. Mission Control shows each window separately; when you leave it, the browser returns to the panel.", translate("Processes")),
      },
      {
        id: "empty-panel",
        question: translate("What if the %1 panel stays empty?", translate("Processes")),
        answer: translate("The browser window may be on another desktop or was replaced. After a few seconds press %1. If that does not help, press %2.", translate("Return to Nextbrowser"), translate("Restart in Processes")),
      },
      {
        id: "accessibility",
        question: translate("Why does Nextbrowser ask for Accessibility access?"),
        answer: translate("macOS lets only apps with Accessibility access move and resize another app’s window. Nextbrowser needs it to keep the browser inside %1.", translate("Processes")),
      },
    ],
  },
  {
    id: "agents-automation",
    title: translate("Agents and automation"),
    items: [
      {
        id: "skill-automation",
        question: translate("How is a skill different from %1?", translate("Automation Studio")),
        answer: translate("A skill gives the agent a reusable workflow to follow. %1 records a successful agent run and replays its steps exactly, without an AI agent.", translate("Automation Studio")),
      },
      {
        id: "schedules-sleep",
        question: translate("Do schedules run while the computer sleeps?"),
        answer: translate("No. Scheduled tasks run only while this device is awake."),
      },
      {
        id: "captcha",
        question: translate("Does Nextbrowser always solve captchas?"),
        answer: translate("No. It can detect a captcha and try supported handling, but success is not guaranteed, and some pages need you to solve it yourself."),
      },
    ],
  },
  {
    id: "data-support",
    title: translate("Data and support"),
    items: [
      {
        id: "device-data",
        question: translate("What device data does Nextbrowser send?"),
        answer: translate("While you are signed in, a snapshot of this computer and app is sent to speed up support and tune fingerprints. Turn off any group in %1.", path("Settings", "Privacy", "Device data")),
      },
      {
        id: "report",
        question: translate("How do I report a problem?"),
        answer: translate("Open %1, then send the report to support in Discord with the Ref code from the error. Nothing is sent automatically.", path("Settings", "General", "Copy diagnostics")),
      },
    ],
  },
];

const searchTerms = (query: string) => query.toLocaleLowerCase().split(/\s+/).filter(Boolean);

const matchesTerms = (item: FaqItem, terms: string[]) => {
  const text = `${item.question} ${item.answer}`.toLocaleLowerCase();
  return terms.every((term) => text.includes(term));
};

export function filterFaq(groups: FaqGroup[], query: string): FaqGroup[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return groups;
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => matchesTerms(item, terms)) }))
    .filter((group) => group.items.length > 0);
}

/** Keep answer matches discoverable, but put the most relevant question first for Enter. */
export function suggestedQuestions(groups: FaqGroup[], query: string): FaqItem[] {
  const terms = searchTerms(query);
  const items = groups.flatMap((group) => group.items);
  if (!terms.length) return items;
  const score = (item: FaqItem) => {
    const title = item.question.toLocaleLowerCase();
    return terms.filter((term) => title.includes(term)).length;
  };
  return items.filter((item) => matchesTerms(item, terms)).sort((a, b) => score(b) - score(a));
}
