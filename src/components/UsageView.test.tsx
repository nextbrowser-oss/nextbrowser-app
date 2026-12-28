import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ProxyTraffic } from "../types";
import { UsageView } from "./UsageView";

const state = vi.hoisted(() => ({
  authed: true,
  accountOwnerId: "fixture",
  isRefreshing: false,
  proxyWarning: undefined,
  refreshProxyData: vi.fn(),
  githubStar: undefined,
  loadGitHubStar: vi.fn(),
  proxy: undefined as ProxyTraffic | undefined,
}));

vi.mock("../store", () => ({ useStore: (select?: (value: typeof state) => unknown) => select ? select(state) : state }));
vi.mock("../lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("./TrafficChart", () => ({ TrafficChart: () => null }));

describe("Account metrics", () => {
  it("uses the existing usage toolbar inside the combined account chart, even while traffic loads", () => {
    const html = renderToStaticMarkup(<UsageView inAccount />);
    const chart = html.slice(html.indexOf("account-activity-card"), html.indexOf("</section>"));
    expect(chart).toContain("proxy-usage-presets");
    expect(chart).toContain("180 days");
    expect(chart).toContain("1 year");
    expect(chart).toContain("Start–end dates");
    expect(html.match(/aria-label="Usage range"/g)).toHaveLength(1);
    expect(html.match(/account-trend/g)).toHaveLength(1);
  });
});

describe("NodeMaven purchase handoff", () => {
  it.each([
    ["ok", 1_000_000_000, 500_000_000],
    ["ok", 1_048_576, 1_048_576],
    ["exhausted", 1_048_576, 0],
  ])("opens pricing from the account without sending an early invite (%s, %i)", (status, limit, left) => {
    state.proxy = {
      provider: "nodemaven", limited: true, state: status, limit_bytes: limit,
      remaining_bytes: left, used_bytes: limit - left,
      pricing_url: "https://dashboard.nodemaven.com/pricing",
      provider_access_url: "https://dashboard.nodemaven.com/accounts/password/reset/",
    };
    const html = renderToStaticMarkup(<UsageView inAccount />);
    expect(html.match(/Buy traffic in NodeMaven/g)).toHaveLength(1);
    expect(html).toContain("Set up account access");
    expect(html).not.toContain("email you a link");
    expect(html).not.toContain("Your NodeMaven account is ready");
  });

  it("does not offer an untrusted pricing link or a provider link for a legacy account", () => {
    state.proxy = { provider: "nodemaven", limited: true, state: "ok", limit_bytes: 100_000_000,
      used_bytes: 0, pricing_url: "https://nodemaven.com.invalid/pricing" };
    expect(renderToStaticMarkup(<UsageView inAccount />)).not.toContain("Buy traffic in NodeMaven");
    state.proxy = { ...state.proxy, provider: null, pricing_url: "https://dashboard.nodemaven.com/pricing" };
    expect(renderToStaticMarkup(<UsageView inAccount />)).not.toContain("Buy traffic in NodeMaven");
  });

  it("offers a verified GitHub link directly when a new user runs out of traffic", () => {
    state.proxy = { provider: "nodemaven", limited: true, used_bytes: 1048576,
      limit_bytes: 1048576, remaining_bytes: 0, state: "exhausted" } as ProxyTraffic;
    const html = renderToStaticMarkup(<UsageView />);
    expect(html).toContain("Connect GitHub");
    expect(html).not.toContain("Open GitHub");
  });
  it("offers the invitation after the full 1 GB trial is exhausted", () => {
    state.proxy = {
      provider: "nodemaven", limited: true, used_bytes: 1_000_000_000,
      limit_bytes: 1_000_000_000, remaining_bytes: 0, state: "exhausted",
      provider_account_email: "customer@example.com",
      provider_access_url: "https://dashboard.nodemaven.com/accounts/password/reset/",
      pricing_url: "https://dashboard.nodemaven.com/pricing",
    } as ProxyTraffic;
    const html = renderToStaticMarkup(<UsageView />);
    expect(html).toContain("Buy traffic in NodeMaven");
    expect(html).toContain("email you a link");
    expect(html).not.toContain("Set up account access");
  });

  it("does not offer the purchase invitation while trial traffic remains", () => {
    state.proxy = {
      provider: "nodemaven", limited: true, used_bytes: 500_000_000,
      limit_bytes: 1_000_000_000, remaining_bytes: 500_000_000, state: "ok",
    } as ProxyTraffic;
    expect(renderToStaticMarkup(<UsageView />)).not.toContain("Buy traffic in NodeMaven");
  });

  it("keeps dashboard access after an invite, including while traffic remains", () => {
    state.proxy = {
      provider: "nodemaven", limited: true, used_bytes: 500_000_000,
      limit_bytes: 1_000_000_000, remaining_bytes: 500_000_000, state: "ok",
      provider_access_method: "email_sent",
      dashboard_url: "https://dashboard.nodemaven.com/dashboard",
      pricing_url: "https://dashboard.nodemaven.com/pricing",
    } as ProxyTraffic;
    const html = renderToStaticMarkup(<UsageView />);
    expect(html).toContain("Open NodeMaven dashboard");
    expect(html).not.toContain("Buy traffic in NodeMaven");
    const account = renderToStaticMarkup(<UsageView inAccount />);
    expect(account).toContain("Buy more traffic in NodeMaven");
    expect(account).not.toContain("Set up account access");
  });

  it("offers another purchase and dashboard access when a later allocation runs out", () => {
    state.proxy = {
      provider: "nodemaven", limited: true, used_bytes: 2_000_000_000,
      limit_bytes: 2_000_000_000, remaining_bytes: 0, state: "exhausted",
      provider_access_method: "email_sent",
      dashboard_url: "https://dashboard.nodemaven.com/dashboard",
      pricing_url: "https://dashboard.nodemaven.com/pricing",
    } as ProxyTraffic;
    const html = renderToStaticMarkup(<UsageView />);
    expect(html).toContain("Open NodeMaven dashboard");
    expect(html).toContain("Buy more traffic in NodeMaven");
  });

  it("keeps the purchase handoff hidden during the human-review gate", () => {
    state.proxy = {
      provider: "nodemaven", limited: true, used_bytes: 10_000_000,
      limit_bytes: 100_000_000, remaining_bytes: 90_000_000, state: "ok",
      provider_account_email: "customer@example.com",
    } as ProxyTraffic;
    const html = renderToStaticMarkup(<UsageView />);
    expect(html).not.toContain("Your NodeMaven account is ready");
    expect(html).not.toContain("Buy traffic in NodeMaven");
  });

  it("offers purchase after a migrated small balance is exhausted", () => {
    state.proxy = {
      provider: "nodemaven", legacy_migrated: true, limited: true,
      used_bytes: 1_010_742, limit_bytes: 1_010_742, remaining_bytes: 0, state: "exhausted",
      provider_account_email: "customer@example.com",
    } as ProxyTraffic;
    const html = renderToStaticMarkup(<UsageView />);
    expect(html).toContain("Buy traffic in NodeMaven");
    expect(html).toContain("Proxy traffic has run out");
    expect(html).not.toContain("Ask in Discord");
  });

  it("keeps the dashboard link visible if a previously invited account is paused", () => {
    state.proxy = {
      provider: "nodemaven", limited: true, used_bytes: 100_000_000,
      limit_bytes: 100_000_000, remaining_bytes: 0, state: "exhausted",
      provider_access_method: "email_sent",
      dashboard_url: "https://dashboard.nodemaven.com/dashboard",
    } as ProxyTraffic;
    const html = renderToStaticMarkup(<UsageView />);
    expect(html).toContain("Open NodeMaven dashboard");
    expect(html).not.toContain("Buy more traffic in NodeMaven");
  });
});

describe("current allocation", () => {
  it("does not offer the rest of the free 1 GB while the traffic is paused", () => {
    state.proxy = {
      provider: "nodemaven", limited: true, used_bytes: 134 * 1024 * 1024,
      limit_bytes: 134 * 1024 * 1024, remaining_bytes: 0, state: "exhausted",
    } as ProxyTraffic;
    const html = renderToStaticMarkup(<UsageView />);
    expect(html).toContain("paused");
    expect(html).toContain("0 B remaining");
    expect(html).not.toContain("890 MiB remaining");
  });
});
