import { translate } from "../shared/lib/i18n";
import { DateRangePicker, IconButton } from "../shared/ui";
import { UsageStats, UsageSources } from "./UsageStats";
import { useEffect, useMemo, useState } from "react";
import { nextctlJson } from "../nextctl";
import { useStore } from "../store";
import { invoke } from "../electronBridge";
import { discordUrl, repoUrl } from "../constants";
import { trackEvent } from "../lib/analytics";
import {
  isProxyTrafficExhausted,
  isProxyTrafficGateMessage,
  isProxyTrafficHistoryRangeValid,
  isTrustedNodeMavenURL,
  mergeProxyTrafficHistories,
  proxyTrafficHistoryCoverage,
  proxyTrafficHistoryMaxDays,
  proxyTrafficHistoryPresetDays,
  proxyTrafficHistoryWindows,
  type UsageHistory,
  type ProxyTrafficHistoryCoverage,
  type ProxyTrafficHistoryPreset,
} from "../lib/proxyTraffic";
import { trafficGateState } from "../lib/trafficGate";
import { humanBytes, type ProxyTrafficHistory } from "../types";
import { Icon, Spinner } from "./Icon";
import { AccountActivity, useChartPreferences } from "./AccountActivity";
import { TrafficChart } from "./TrafficChart";
import { GitHubConnectButton } from "./GitHubConnectButton";
import { GitHubStarCard } from "./GitHubStarReward";
import { shouldAskForGitHubStar } from "../lib/githubStarReward";

type RangePreset = ProxyTrafficHistoryPreset | "custom" | "all";


const historyRequestConcurrency = 3;

interface BackendHistoryResult {
  coverage: ProxyTrafficHistoryCoverage;
  history?: UsageHistory;
  loadedWindows: number;
  requestedWindows: number;
}

function dateValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + days);
  return dateValue(date);
}

async function loadBackendHistory(
  from: string,
  to: string,
  timezone: string,
  accountStart: string | undefined,
  cancelled: () => boolean,
): Promise<BackendHistoryResult> {
  const windows = proxyTrafficHistoryWindows(from, to, accountStart);
  const histories: ProxyTrafficHistory[] = [];

  for (let offset = 0; offset < windows.length; offset += historyRequestConcurrency) {
    if (cancelled()) break;
    const batch = windows.slice(offset, offset + historyRequestConcurrency);
    const results = await Promise.allSettled(batch.map(async (window) => {
      const payload = await nextctlJson<{ proxy_traffic_history: ProxyTrafficHistory }>([
        "proxy-traffic",
        "--from",
        window.from,
        "--to",
        window.to,
        "--timezone",
        timezone,
      ]);
      const history = payload.proxy_traffic_history;
      if (!Array.isArray(history?.data_points)) throw new Error("Missing usage history");
      return history;
    }));
    for (const result of results) {
      if (result.status === "fulfilled") histories.push(result.value);
    }
  }

  const coverage = proxyTrafficHistoryCoverage(windows.length, histories.length);
  return {
    coverage,
    history: histories.length
      ? mergeProxyTrafficHistories(histories, from, to, timezone)
      : undefined,
    loadedWindows: histories.length,
    requestedWindows: windows.length,
  };
}

export function UsageView({ inAccount = false }: { inAccount?: boolean } = {}) {
  const s = useStore();
  const today = dateValue(new Date());
  const registration = s.accountCreatedAt ? new Date(s.accountCreatedAt) : undefined;
  const accountStart = registration && Number.isFinite(registration.getTime()) && registration <= new Date() ? dateValue(registration) : undefined;
  const timezone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    [],
  );
  const owner = inAccount && s.authed ? s.accountOwnerId || undefined : undefined;
  const chart = useChartPreferences(owner);
  const [range, setRange] = useState<"all" | { from: string; to: string }>();
  const preset: RangePreset = range === "all" && accountStart ? "all" : typeof range === "object" ? "custom" : chart.config.period;
  const from = typeof range === "object" ? range.from : preset === "all" && accountStart ? accountStart : shiftDate(today, 1 - chart.config.period);
  const to = typeof range === "object" ? range.to : today;
  const [loaded, setHistory] = useState<UsageHistory>();
  const history = loaded?.from === from && loaded.to === to ? loaded : undefined;
  const [historyLoading, setHistoryLoading] = useState(true);
  const [refreshError, setRefreshError] = useState<string>();
  const [historyNotice, setHistoryNotice] = useState<string>();
  const [historyReload, setHistoryReload] = useState(0);
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [handoffNotice, setHandoffNotice] = useState<string>();
  const [handoffInviteSent, setHandoffInviteSent] = useState(false);
  const [handoffInviteEmail, setHandoffInviteEmail] = useState<string>();
  const [handoffInviteUnavailable, setHandoffInviteUnavailable] = useState(false);
  const gateState = trafficGateState(s.proxy);
  // A GitHub sign-up lifts its limit with a star, which replaces the Discord ask.
  const githubStar = useStore((state) => state.githubStar);
  const loadGitHubStar = useStore((state) => state.loadGitHubStar);
  const starAsked = shouldAskForGitHubStar(githubStar);
  useEffect(() => {
    if (githubStar === undefined) void loadGitHubStar().catch(() => undefined);
  }, [githubStar, loadGitHubStar]);
  useEffect(() => {
    setHandoffInviteSent(false);
    setHandoffInviteEmail(undefined);
    setHandoffInviteUnavailable(false);
    setHandoffNotice(undefined);
  }, [s.proxy?.provider_account_email, s.authed]);

  useEffect(() => {
    if (!s.authed) {
      setHistory(undefined);
      setHistoryNotice(translate("Sign in to view proxy usage."));
      setHistoryLoading(false);
      return;
    }
    if (!(preset === "all" && accountStart && from === accountStart && to <= today) && !isProxyTrafficHistoryRangeValid(from, to)) {
      setHistory(undefined);
      setHistoryNotice(translate("Choose a valid range of up to 1 year."));
      setHistoryLoading(false);
      return;
    }

    let cancelled = false;
    setHistory(undefined);
    setHistoryLoading(true);
    setHistoryNotice(undefined);
    void loadBackendHistory(from, to, timezone, preset === "all" ? accountStart : undefined, () => cancelled)
      .then((result) => {
        if (cancelled) return;
        setHistory(result.history);
        if (result.coverage === "partial") {
          setHistoryNotice(
            translate(owner ? "Some periods couldn't load (%1 of %2). Missing days are excluded from totals and averages."
              : "Some periods couldn't load (%1 of %2). Totals exclude them; gaps may appear as zero.", result.loadedWindows, result.requestedWindows),
          );
        } else if (result.coverage === "unavailable") {
          setHistoryNotice(translate("Usage history is unavailable. No history data is shown."));
        }
      })
      .catch(() => {
        if (cancelled) return;
        setHistory(undefined);
        setHistoryNotice(translate("Usage history is unavailable. Try again."));
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [from, historyReload, s.authed, s.accountOwnerId, owner, timezone, to, accountStart, preset, today]);

  const refreshUsage = async () => {
    setRefreshError(undefined);
    try {
      await s.refreshProxyData();
    } catch {
      setRefreshError(translate("Could not refresh your traffic allowance. Any previously loaded values may be out of date. Try Refresh again."));
    } finally {
      setHistoryReload((value) => value + 1);
    }
  };
  const openTrafficGateGitHub = () => {
    trackEvent("proxy_traffic_gate_github_opened", {
      surface: "usage_card",
      proxy_state: s.proxy?.state ?? "unknown",
      used_bytes_bucket: s.proxy ? Math.floor(s.proxy.used_bytes / (10 * 1024 * 1024)) * 10 : "unknown",
    });
    window.open(repoUrl, "_blank", "noopener,noreferrer");
  };
  const openTrafficGateDiscord = () => {
    trackEvent("proxy_traffic_gate_discord_opened", {
      proxy_state: s.proxy?.state ?? "unknown",
      used_bytes_bucket: s.proxy ? Math.floor(s.proxy.used_bytes / (10 * 1024 * 1024)) * 10 : "unknown",
    });
    window.open(discordUrl, "_blank", "noopener,noreferrer");
  };
  const openNodeMaven = async (kind: "access" | "pricing" | "dashboard") => {
    if (!s.proxy || handoffLoading) return;
    const url = kind === "access" ? s.proxy.provider_access_url
      : kind === "dashboard" ? s.proxy.dashboard_url : s.proxy.pricing_url;
    if (!isTrustedNodeMavenURL(url)) {
      setHandoffNotice(translate("The NodeMaven link is unavailable. Refresh and try again."));
      return;
    }
    setHandoffLoading(true);
    setHandoffNotice(undefined);
    trackEvent(`nodemaven_${kind}_opened`, { proxy_state: s.proxy.state, limited: s.proxy.limited });
    try {
      await invoke("open_external", { url });
      setHandoffNotice(kind === "access"
        ? translate("NodeMaven account setup opened in your browser.")
        : kind === "dashboard"
          ? translate("NodeMaven dashboard opened in your browser.")
          : translate("NodeMaven pricing opened. After checkout, return here and refresh your usage."));
    } catch {
      setHandoffNotice(translate("We couldn't open NodeMaven. Try again."));
    } finally {
      setHandoffLoading(false);
    }
  };
  const proxyExhausted = isProxyTrafficExhausted(s.proxy);
  const dashboardReady = handoffInviteSent || s.proxy?.provider_access_method === "email_sent";
  // Only the exhausted full allocation allows the backend to send an invite.
  // The account page can open the provider's own pricing and setup links earlier.
  const inviteEligible = gateState === "open" && proxyExhausted && !dashboardReady && !handoffInviteUnavailable;
  const directPricing = inAccount && s.authed && isTrustedNodeMavenURL(s.proxy?.pricing_url);
  const canBuyNodeMavenTraffic = inviteEligible || directPricing ||
    (dashboardReady && gateState === "open" && proxyExhausted && isTrustedNodeMavenURL(s.proxy?.pricing_url));
  const showSetup = !dashboardReady && !inviteEligible && (directPricing || handoffInviteUnavailable);
  const buyNodeMavenTraffic = async () => {
    if (!s.proxy || handoffLoading) return;
    if (!inviteEligible) {
      await openNodeMaven("pricing");
      return;
    }
    setHandoffLoading(true);
    setHandoffNotice(undefined);
    try {
      const result = await invoke<{ email: string; expiresInDays: number }>("nodemaven_send_invite");
      setHandoffInviteSent(true);
      setHandoffInviteEmail(result.email);
      setHandoffInviteUnavailable(false);
      setHandoffNotice(translate("The password setup link expires in %1 days.", result.expiresInDays));
      trackEvent("nodemaven_invite_sent", { proxy_state: s.proxy.state });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not send the NodeMaven email. Try again.";
      setHandoffInviteUnavailable(message.includes("not enabled yet"));
      setHandoffNotice(message.replace(/^Error invoking remote method 'nextbrowser:invoke': Error: /, ""));
    } finally {
      setHandoffLoading(false);
    }
  };
  const toolbar = (
    <div className="proxy-usage-toolbar">
      <div className="proxy-usage-presets" role="group" aria-label={translate("Usage range")}>
        {proxyTrafficHistoryPresetDays.map((days) => (
          <button
            key={days}
            className={preset === days ? "active" : ""}
            aria-pressed={preset === days}
            onClick={() => { setRange(undefined); chart.save({ ...chart.config, period: days }); }}
          >
            {days === proxyTrafficHistoryMaxDays ? translate("1 year") : translate("%1 days", days)}
          </button>
        ))}
        <DateRangePicker from={from} to={to} latest={today} selected={preset === "custom"} validRange={isProxyTrafficHistoryRangeValid}
          onApply={(start, end) => setRange({ from: start, to: end })}/>
        {accountStart && <button className={preset === "all" ? "active" : ""} aria-pressed={preset === "all"} onClick={() => {
          setRange("all");
        }}>{translate("All time")}</button>}
      </div>
      <IconButton label={translate("Refresh proxy usage")} hint={s.authed ? translate("Refresh proxy usage") : translate("Sign in to refresh proxy usage")}
        size="small" appearance="plain" className="proxy-usage-refresh" disabled={s.isRefreshing || !s.authed}
        onClick={() => void refreshUsage()}>
        {s.isRefreshing ? <Spinner size={15} /> : <Icon name="arrow.clockwise" size={15} />}
      </IconButton>
    </div>
  );
  const notices = <>
    {refreshError && <div role="alert" className="muted small">{refreshError}</div>}
    {historyNotice && (
      <div className="proxy-usage-notice">
        <Icon name="info.circle.fill" size={14} />
        {historyNotice}
      </div>
    )}
  </>;
  const loading = <div className="proxy-usage-loading"><Spinner size={18} /> {translate("Loading usage history…")}</div>;
  return <>
    {owner && <AccountActivity owner={owner} chart={chart} toolbar={toolbar} from={from} to={to}
      traffic={history} partial={!!historyNotice}>
      {notices}
      {historyLoading && loading}
    </AccountActivity>}
    <div className="page proxy-usage-page">
      <div className="claw-card control-card proxy-card proxy-usage-card">
        {s.proxy ? (
          <>
            {s.proxyWarning && !isProxyTrafficGateMessage(s.proxyWarning) && (
              <div className="warning-banner">
                <Icon name="exclamationmark.triangle.fill" size={14} />
                {s.proxyWarning}
              </div>
            )}
            <GitHubStarCard />
            {gateState === "blocked" && !starAsked && (
              <div className="proxy-traffic-gate" role="status">
                <div className="proxy-traffic-gate-heading">
                  <Icon name="lock.fill" size={16} />
                  <strong>{translate("Get 1 GB of free proxy traffic")}</strong>
                </div>
                {proxyExhausted && <p className="muted small">{translate("Free traffic is paused ·")} {humanBytes(s.proxy.remaining_bytes ?? 0)} {translate("remaining")}</p>}
                <p className="muted small">{translate("Connect GitHub and star nextbrowser-oss/nextbrowser-app. Your 1 GB unlocks once the star is checked. If you remove the star later, the bonus pauses again.")}</p>
                <div className="proxy-traffic-gate-actions">
                  {!githubStar?.githubUserId && s.accountOwnerId
                    ? <GitHubConnectButton key={s.accountOwnerId} owner={s.accountOwnerId} primary />
                    : <button className="btn-bordered-prominent" type="button" onClick={openTrafficGateGitHub}>
                        <Icon name="star.fill" size={13} />{translate("Open GitHub")}
                      </button>}
                  <button className="link small" type="button" onClick={openTrafficGateDiscord}>{translate("Questions? Ask in Discord")}</button>
                </div>
              </div>
            )}
            {s.proxy.provider === "nodemaven" && (canBuyNodeMavenTraffic || dashboardReady || showSetup) && (
              <div className={`nodemaven-handoff ${proxyExhausted ? "exhausted" : "ready"}`}>
                <div className="nodemaven-handoff-copy">
                  <Icon name={proxyExhausted ? "exclamationmark.triangle.fill" : "checkmark.circle.fill"} size={18} />
                  <div>
                    <strong>{showSetup || gateState === "blocked" ? translate("NodeMaven dashboard access") : proxyExhausted
                      ? dashboardReady || s.proxy.legacy_migrated ? translate("Proxy traffic has run out") : translate("Your free 1 GB has been used")
                      : translate("Your NodeMaven account is ready")}</strong>
                    {!showSetup && <p>
                      {gateState === "blocked" ? translate("Your dashboard remains available. Contact support about the paused proxy allowance before continuing browser work.")
                        : proxyExhausted
                        ? dashboardReady
                          ? translate("Buy more traffic in NodeMaven to continue. Your proxy credentials stay the same.")
                          : translate("Buy more traffic in NodeMaven to continue. We'll email you a link to set your password. Your proxy credentials stay the same.")
                        : translate("Your NodeMaven dashboard is ready whenever you need more traffic.")}
                    </p>}
                    {s.proxy.provider_account_email && <span>{translate("NodeMaven account:")} {s.proxy.provider_account_email}</span>}
                  </div>
                </div>
                {dashboardReady && (
                  <div className="nodemaven-account-email" role="status">
                    <strong>{translate("We've prepared your NodeMaven account")}</strong>
                    <p>{translate("A link to set your password has been sent to")}{" "}
                      <strong>{handoffInviteEmail || s.proxy.provider_account_email || translate("your email address")}</strong>.
                      {" "}{translate("Check your inbox and spam folder, set your password, then sign in to NodeMaven to buy traffic.")}</p>
                  </div>
                )}
                <div className="nodemaven-handoff-actions">
                  {dashboardReady && isTrustedNodeMavenURL(s.proxy.dashboard_url) && (
                    <button className="btn-bordered" disabled={handoffLoading} type="button" onClick={() => void openNodeMaven("dashboard")}>
                      <Icon name="arrow.up.right" size={13} />{translate("Open NodeMaven dashboard")}</button>
                  )}
                  {showSetup && isTrustedNodeMavenURL(s.proxy.provider_access_url) && (
                    <button className="btn-bordered" disabled={handoffLoading} type="button" onClick={() => void openNodeMaven("access")}>
                      <Icon name="person.crop.circle" size={13} />{translate("Set up account access")}</button>
                  )}
                  {canBuyNodeMavenTraffic && (
                    <button className="btn-bordered-prominent" disabled={handoffLoading} type="button" onClick={() => void buyNodeMavenTraffic()}>
                      {handoffLoading ? <Spinner size={13} /> : <Icon name="arrow.up.right" size={13} />}
                      {dashboardReady ? translate("Buy more traffic in NodeMaven") : translate("Buy traffic in NodeMaven")}
                    </button>
                  )}
                  {canBuyNodeMavenTraffic && (
                    <button className="btn-bordered" disabled={s.isRefreshing} type="button" onClick={() => void refreshUsage()}>{translate("I’ve added traffic — Refresh")}</button>
                  )}
                </div>
                {handoffNotice && <p className="nodemaven-handoff-notice" role="status">{handoffNotice}</p>}
              </div>
            )}
          </>
        ) : s.authed ? (
          <div className="proxy-locked" role="status">
            <Icon name="info.circle.fill" size={16} />
            <span>
              <strong>{translate("Allocation unavailable")}</strong>
              <span className="muted small">{translate("Refresh to try loading the latest proxy allocation.")}</span>
            </span>
          </div>
        ) : (
          <button className="proxy-locked" onClick={() => s.setDashboardKeyPromptOpen(true)}>
            <Icon name="lock.fill" size={16} />
            <span>
              <strong>{translate("Sign in required")}</strong>
              <span className="muted small">{translate("Unlock proxy traffic analytics and the enforced traffic limit.")}</span>
            </span>
          </button>
        )}
      </div>

      {!owner && <section className="proxy-usage-analytics" aria-label={translate("Proxy usage")}>
        {toolbar}
        {(historyLoading || !history) && <h2>{translate("Proxy usage")}</h2>}
        {notices}
        {historyLoading ? loading : history ? (
          <div className="claw-card proxy-usage-chart-card">
            <div className="proxy-usage-card-heading">
              <div>
                <h2>{translate("Proxy usage")}</h2>
                <span className="muted small">{translate("Traffic over time ·")} {history.timezone}</span>
              </div>
              <span className="proxy-usage-source-badge">{translate("NodeMaven data")}</span>
            </div>
            <UsageStats history={history} partial={!!historyNotice} />
            {history.data_points.length ? <TrafficChart points={history.data_points} />
              : <div className="proxy-usage-empty">{translate("No traffic recorded in this range.")}</div>}
            <UsageSources history={history} />
          </div>
        ) : null}
      </section>}
    </div>
  </>;
}
