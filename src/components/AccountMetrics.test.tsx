// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { localDay } from "../lib/accountActivity";
import { nextctlJson } from "../nextctl";
import { UsageView } from "./UsageView";

const state = vi.hoisted(() => ({ authed: true, accountOwnerId: "chart-test", proxy: undefined, githubStar: {}, refreshProxyData: vi.fn() }));
vi.mock("../store", () => ({ useStore: (select?: (value: typeof state) => unknown) => select ? select(state) : state }));
vi.mock("../nextctl", () => ({ nextctlJson: vi.fn() }));
vi.mock("../lib/analytics", () => ({ trackEvent: vi.fn() }));
const key = "nextbrowser.accountActivity.chart-test";
const today = localDay(Date.now());
function windowData(args: string[]) {
  const from = args[args.indexOf("--from") + 1], to = args[args.indexOf("--to") + 1];
  return { proxy_traffic_history: {
    from, to, timezone: "UTC", total_bytes: 7168, total_requests: 10,
    data_points: [{label: from, used_bytes: 1024, requests: 9}, {label: to, used_bytes: 6144, requests: 1}],
    top_domains: [], sources: [{source: "proxy", used_bytes: 7168, requests: 10}],
  } };
}
afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); });

it("plots all five metrics against the same baseline, even when the units differ", async () => {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const first = localDay(yesterday.getTime());
  localStorage.setItem(key, JSON.stringify({ first, lastVisit: 1, days: {
    [first]: {ms: 0, onlineMs: 0, sessions: 0}, [today]: {ms: 60000, onlineMs: 120000, sessions: 2},
  }}));
  vi.mocked(nextctlJson).mockImplementation(async args => windowData(args));
  const { container } = render(<UsageView inAccount />);
  await screen.findByText("NodeMaven data");
  const days = container.querySelectorAll(".account-trend g[tabindex]");
  const zeroDay = days[days.length - 2];
  const markers = [...zeroDay.querySelectorAll("circle")];
  expect(markers).toHaveLength(5);
  const baseline = Number(markers[0].getAttribute("cy"));
  for (const marker of markers) expect(Number(marker.getAttribute("cy"))).toBeCloseTo(baseline);
  const dateTicks = container.querySelectorAll(".account-trend line.account-chart-axis");
  expect(Number(dateTicks[0].getAttribute("y1"))).toBeCloseTo(baseline);
  const values = [...days[days.length - 1].querySelectorAll("circle")].map(node => Number(node.getAttribute("cy")));
  expect(values).toHaveLength(5);
  expect(values.every(y => y >= 0 && y < baseline)).toBe(true);
  expect(baseline - values[0]).toBeCloseTo(2 * (baseline - values[1]));
});

it("joins both NodeMaven series to local days and shares one range, summary and tooltip", async () => {
  const log = JSON.stringify({first: today, lastVisit: 1, days: {[today]: { ms: 60000, onlineMs: 120000, sessions: 2 }}});
  localStorage.setItem(key, log);
  vi.mocked(nextctlJson).mockImplementation(async args => windowData(args));
  const { container } = render(<UsageView inAccount />);
  await screen.findByText("NodeMaven data");
  const chart = container.querySelector(".account-activity-card")!;
  expect(chart.querySelectorAll("[data-series]")).toHaveLength(5);
  expect(container.querySelectorAll(".proxy-usage-presets")).toHaveLength(1);
  expect(container.querySelector(".proxy-traffic-chart")).toBeNull();
  expect(chart.querySelectorAll(".account-trend svg")).toHaveLength(1);
  const stats = chart.querySelectorAll(".chart-stats .proxy-usage-kpi");
  expect(stats).toHaveLength(7);
  expect(stats[3].textContent).toContain("7 KiB");
  expect(stats[4].textContent).toContain("10");
  expect(stats[5].textContent).toContain("1 KiB");
  expect(stats[6].textContent).toContain("6 KiB");
  expect(stats[3].querySelector(".traffic-trend.is-up")).toBeTruthy();
  expect(stats[4].querySelector(".traffic-trend.is-down")).toBeTruthy();
  const days = chart.querySelectorAll("g[tabindex]");
  expect(days).toHaveLength(7);
  expect(days[0].getAttribute("aria-label")).toContain("Visits: Not measured");
  expect(days[6].getAttribute("aria-label")).toContain("Traffic: 6 KiB");
  expect(days[6].getAttribute("aria-label")).toContain("Requests: 1");
  expect(days[6].getAttribute("aria-label")).toContain("Visits: 2");
  expect(vi.mocked(nextctlJson)).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(key)).toBe(log);
});

it("leaves failed months as gaps, not zeros, and only averages observed traffic days", async () => {
  let calls = 0;
  vi.mocked(nextctlJson).mockImplementation(async args => {
    if (++calls === 3) throw new Error("Unavailable window");
    return windowData(args);
  });
  const { container } = render(<UsageView inAccount />);
  await screen.findByText("NodeMaven data");
  fireEvent.click(screen.getByRole("button", { name: "90 days" }));
  await screen.findByText(/Some periods couldn't load/);
  const points = container.querySelectorAll(".account-trend g[tabindex]");
  expect(points).toHaveLength(90);
  expect(points[1].getAttribute("aria-label")).toContain("Traffic: 0 B");
  expect(points[30].getAttribute("aria-label")).toContain("Traffic: Not measured");
  expect(container.querySelector("[data-series=used_bytes]")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  expect(screen.getByText("Daily average").nextElementSibling?.textContent).toBe("239 B");
  expect(container.querySelector(".proxy-usage-kpis .traffic-trend")).toBeNull();
});

it("does not let stale data overwrite a newer date range and preserves the source breakdown", async () => {
  let late!: () => void;
  vi.mocked(nextctlJson).mockImplementationOnce(args => new Promise(resolve => { late = () => resolve(windowData(args)); }))
    .mockImplementation(async args => windowData(args));
  const { container } = render(<UsageView inAccount />);
  fireEvent.click(screen.getByRole("button", { name: "1 year" }));
  await screen.findByText("Traffic source totals");
  late();
  await waitFor(() => expect(container.querySelectorAll(".account-trend g[tabindex]")).toHaveLength(365));
  expect(container.querySelector(".proxy-usage-source-totals")?.textContent).toContain("91 KiB");
  expect(container.querySelector(".account-series-focus b")?.textContent).toBe("0 s");
});

it("keeps one keyboard stop for long ranges and does not infer trends from a partial activity log", async () => {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const first = localDay(yesterday.getTime());
  localStorage.setItem(key, JSON.stringify({ first, lastVisit: 1, days: {
    [first]: {ms: 10000, sessions: 2}, [today]: {ms: 20000, sessions: 1},
  }}));
  vi.mocked(nextctlJson).mockImplementation(async args => windowData(args));
  const { container } = render(<UsageView inAccount />);
  await screen.findByText("NodeMaven data");
  expect(container.querySelectorAll(".account-time-legend .traffic-trend")).toHaveLength(0);
  expect(container.querySelectorAll('.account-trend g[tabindex="0"]')).toHaveLength(1);
  const points = container.querySelectorAll('.account-trend g[tabindex]');
  fireEvent.keyDown(points[0], {key: "ArrowRight"});
  expect(document.activeElement).toBe(points[1]);
  fireEvent.keyDown(points[1], {key: "End"});
  expect(document.activeElement).toBe(points[6]);
});
