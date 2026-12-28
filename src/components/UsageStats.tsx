import type { ReactNode } from "react";
import { formattingLocale, translate } from "../shared/lib/i18n";
import { Tooltip } from "../shared/ui";
import { formatHistoryDateLabel } from "../lib/trafficChart";
import { trafficTrends } from "../lib/trafficTrends";
import type { UsageHistory } from "../lib/proxyTraffic";
import { humanBytes, type ProxyTrafficHistoryPoint } from "../types";

export function TrendMark({ direction }: { direction?: number }) {
  if (direction == null) return null;
  const label = translate(direction > 0 ? "Increased compared with the first half of this period"
    : direction < 0 ? "Decreased compared with the first half of this period" : "Unchanged compared with the first half of this period");
  return <Tooltip content={label}><span className={"traffic-trend " + (direction > 0 ? "is-up" : direction < 0 ? "is-down" : "is-flat")}
    aria-label={label}>{direction > 0 ? "↑" : direction < 0 ? "↓" : "→"}</span></Tooltip>;
}

export function UsageStats({ history, partial, traffic, requests }: {
  history: UsageHistory; partial: boolean; traffic?: ReactNode; requests?: ReactNode;
}) {
  const points = history.data_points.filter(point => !history.missingDays?.has(point.label));
  const trends = partial ? undefined : trafficTrends(points);
  const peak = points.reduce<ProxyTrafficHistoryPoint | undefined>(
    (best, point) => !best || point.used_bytes > best.used_bytes ? point : best, undefined);
  const averageBytes = points.length ? history.total_bytes / points.length : 0;
  return (
    <dl className="proxy-usage-kpis chart-stats">
      <div className="proxy-usage-kpi">
        <dt>{traffic}{translate("Traffic in range")}</dt>
        <dd><TrendMark direction={trends?.traffic} />{humanBytes(history.total_bytes)}</dd>
      </div>
      <div className="proxy-usage-kpi">
        <dt>{requests}{translate("Requests")}</dt>
        <dd><TrendMark direction={trends?.requests} />{history.total_requests.toLocaleString(formattingLocale())}</dd>
      </div>
      <div className="proxy-usage-kpi">
        <dt>{translate("Daily average")}</dt>
        <dd><TrendMark direction={trends?.traffic} />{humanBytes(averageBytes)}</dd>
      </div>
      <div className="proxy-usage-kpi">
        <dt>{translate("Peak day")}</dt>
        <dd><TrendMark direction={trends?.peak} />{peak ? humanBytes(peak.used_bytes) : "—"}
          {peak && <small>{formatHistoryDateLabel(peak.label)}</small>}
        </dd>
      </div>
    </dl>
  );
}

export function UsageSources({ history }: { history: UsageHistory }) {
  if (!history.sources.length) return null;
  return (
    <details className="proxy-usage-source-totals"><summary>{translate("Traffic source totals")}</summary>
      {history.sources.map((source) => (
        <span key={source.source}>
          <strong>{source.source === "browser" ? translate("Browser") : translate("Proxy")}</strong>
          {" "}
          {humanBytes(source.used_bytes)}
          {" · "}
          {source.requests.toLocaleString(formattingLocale())} {translate("req")}</span>
      ))}
    </details>
  );
}
