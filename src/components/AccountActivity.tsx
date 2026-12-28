import { formattingLocale, translate } from "../shared/lib/i18n";
import { proxyTrafficHistoryPresetDays, type ProxyTrafficHistoryPreset, type UsageHistory } from "../lib/proxyTraffic";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Settings, Activity } from "lucide-react";
import { humanBytes } from "../types";
import { TrendMark, UsageSources, UsageStats } from "./UsageStats";
import { activityChanged, recentActivity, type ActivityDay } from "../lib/accountActivity";
import { formatHistoryDateLabel, trafficChartMaximumBytes, trafficChartTickIndices } from "../lib/trafficChart";
import { ColorStudio } from "./ColorStudio";
import { settingsStorage } from "../lib/settingsStorage";
import { Button, Dialog, IconButton, Tooltip, TooltipContent } from "../shared/ui";

function duration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const secondPart = translate("%1 s", seconds % 60);
  if (minutes === 0) return secondPart;
  const hours = Math.floor(minutes / 60);
  const parts = [translate("%1 min", minutes % 60), secondPart];
  if (hours) parts.unshift(translate("%1 h", hours));
  return parts.join(" ");
}

// Every unit uses the same grid rows, but only the two duration lines share a numeric scale.
const divisions = 4;
function activityAxis(metric: Series, peak: number) {
  if (metric === "used_bytes") {
    const max = Math.ceil(trafficChartMaximumBytes(peak) / divisions) * divisions;
    return { label: "Traffic", max, ticks: Array.from({ length: divisions + 1 }, (_, i) => humanBytes(max * i / divisions)) };
  }
  let unit = 1, label = metric === "requests" ? "Requests" : "Number of visits";
  if (metric === "ms") {
    if (peak >= 3_600_000) { unit = 3_600_000; label = "Time (hours)"; }
    else if (peak > 0 && peak < 60_000) { unit = 1000; label = "Time (seconds)"; }
    else { unit = 60_000; label = "Time (minutes)"; }
  }
  const targetStep = Math.max(1, peak / unit / divisions);
  const magnitude = 10 ** Math.floor(Math.log10(targetStep));
  const step = ([1, 2, 5, 10].find(n => n * magnitude >= targetStep) ?? 10) * magnitude;
  const ticks = Array.from({ length: divisions + 1 }, (_, i) => i * step);
  return { label, ticks, max: divisions * step * unit };
}

const activityKeys = ["onlineMs", "ms", "sessions"] as const;
const metrics = [...activityKeys, "used_bytes", "requests"] as const;
type ChartDay = { label: string } & Partial<ActivityDay & { used_bytes: number; requests: number }>;
type Series = typeof metrics[number];
const labels = { onlineMs: "Time online", ms: "Active window", sessions: "Visits", used_bytes: "Traffic", requests: "Requests" };
const tokens = { onlineMs: "--success", ms: "--accent", sessions: "--warn", used_bytes: "--cyan", requests: "--pink" };
const strokes = ["", "8 5", "1 5", "8 4 1 4"];
const styles = ["Solid line", "Dashed line", "Dotted line", "Dash-dot line"];
type Line = { enabled: boolean; color: string; style: number };
type Preferences = { period: ProxyTrafficHistoryPreset; lines: Record<Series, Line> };
const preferenceKey = (owner: string) => "nextbrowser.activityChart." + owner;
function preferences(owner?: string): Preferences {
  let saved: Partial<Preferences> | null = null;
  try { if (owner) saved = JSON.parse(settingsStorage.getItem(preferenceKey(owner)) ?? "null"); } catch { /* Use theme defaults. */ }
  const lines = {} as Preferences["lines"];
  for (const id of metrics) {
    const line = saved?.lines?.[id];
    lines[id] = {
      enabled: line?.enabled !== false,
      color: typeof line?.color === "string" && /^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(line.color) ? line.color : "",
      style: line && Number.isInteger(line.style) && strokes[line.style] !== undefined ? line.style : id === "ms" ? 1 : 0,
    };
  }
  if (!metrics.some(id => lines[id].enabled)) metrics.forEach(id => { lines[id].enabled = true; });
  return { period: proxyTrafficHistoryPresetDays.find(n => n === saved?.period) ?? 7, lines };
}
function swatch(color: string, style: number) {
  return <svg width="28" height="12" aria-hidden="true"><path d="M2 6H26" stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeDasharray={strokes[style] || undefined} /></svg>;
}
function ChartSettings({ lines, close, apply }: {
  lines: Preferences["lines"]; close: () => void; apply: (lines: Preferences["lines"]) => void;
}) {
  const [draft, setDraft] = useState(lines);
  function update(id: Series, patch: Partial<Line>) {
    setDraft(prev => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }
  return <Dialog title={translate("Chart settings")} className="activity-settings" onClose={close}>
    {metrics.map(id => {
      const name = translate(labels[id]);
      const line = draft[id];
      const color = line.color || getComputedStyle(document.documentElement).getPropertyValue(tokens[id]).trim();
      return <div key={id} className="activity-setting">
        <label><input type="checkbox" checked={line.enabled} onChange={e => update(id, { enabled: e.target.checked })} />{name}</label>
        <ColorStudio label={translate("Line color: %1", name)} value={color} onChange={color => update(id, { color })} />
        <div className="activity-options" role="group" aria-label={name}>
          {styles.map((style, i) => <Tooltip key={style} content={translate(style)}>
            <button type="button" aria-label={translate(style)} aria-pressed={line.style === i} onClick={() => update(id, { style: i })}>{swatch(color, i)}</button>
          </Tooltip>)}
        </div>
      </div>;
    })}
    <footer>
      <Button onClick={close}>{translate("Cancel")}</Button>
      <Button disabled={!metrics.some(id => draft[id].enabled)} onClick={() => apply(draft)}>{translate("Apply")}</Button>
    </footer>
  </Dialog>;
}

function valueText(id: Series, value?: number) {
  if (value === undefined) return translate("Not measured");
  if (id === "used_bytes") return humanBytes(value);
  return id === "sessions" || id === "requests" ? value.toLocaleString(formattingLocale()) : duration(value);
}

export function useChartPreferences(owner?: string) {
  const [config, setConfig] = useState(() => preferences(owner));
  function save(next: Preferences) {
    setConfig(next);
    if (owner) settingsStorage.setItem(preferenceKey(owner), JSON.stringify(next));
  }
  return { config, save };
}

type ChartProps = {
  owner: string;
  from: string;
  to: string;
  toolbar: ReactNode;
  traffic?: UsageHistory;
  partial: boolean;
  chart: ReturnType<typeof useChartPreferences>;
  children: ReactNode;
};

export function AccountActivity({ owner, from, to, toolbar, traffic, partial, chart, children }: ChartProps) {
  const { config, save } = chart;
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(() => recentActivity(owner, 90));
  useEffect(() => {
    const update = () => setHistory(recentActivity(owner, 90));
    update();
    window.addEventListener(activityChanged, update);
    return () => window.removeEventListener(activityChanged, update);
  }, [owner]);
  const local = history.filter(day => day.label >= from && day.label <= to);
  const byDate = new Map(local.map(day => [day.label, day]));
  const days: ChartDay[] = traffic ? traffic.data_points.map(point => ({
    ...byDate.get(point.label),
    ...(traffic.missingDays?.has(point.label) ? { label: point.label } : point),
  })) : local;
  const series = metrics.filter(id => config.lines[id].enabled && days.some(day => day[id] !== undefined));
  const color = (id: Series) => config.lines[id].color || `var(${tokens[id]})`;
  const activeDays = local.filter(day => day.ms > 0 || day.sessions > 0).length;
  const title = translate("Metrics by day");
  const mark = (id: Series) => config.lines[id].enabled ? swatch(color(id), config.lines[id].style) : null;
  return <section className="account-activity-card proxy-usage-chart-card claw-card" aria-label={title}>
    <header>
      <Tooltip content={translate("Online includes background time while signed in and unlocked. Active window includes the embedded Live browser.")}>
        <h2 tabIndex={0}><Activity size={16} />{title}</h2>
      </Tooltip>
      {toolbar}
      <IconButton label={translate("Chart settings")} appearance="plain" aria-haspopup="dialog" onClick={() => setEditing(true)}><Settings size={17} /></IconButton>
    </header>
    <div className="account-metric-groups">
      <div>
        <div className="account-metric-caption muted small">{translate("Time in Nextbrowser")}</div>
        <dl className="account-time-legend chart-stats">
          {activityKeys.map(id => {
            const measured = local.filter(day => day[id] !== undefined);
            const sum = (values: typeof local) => values.reduce((total, day) => total + (day[id] ?? 0), 0);
            const half = Math.floor(local.length / 2);
            const direction = half && measured.length === local.length && local[0].label === from && local.at(-1)?.label === to
              ? Math.sign(sum(local.slice(-half)) - sum(local.slice(0, half))) : undefined;
            return <div key={id} className={"proxy-usage-kpi" + (id === "ms" ? " account-series-focus" : "")}>
              <dt>{mark(id)}{translate(labels[id])}</dt>
              <dd><TrendMark direction={direction} /><b>{valueText(id, measured.length ? sum(measured) : undefined)}</b></dd>
              {!!measured.length && measured[0].label > from && <small>{translate("Since %1", formatHistoryDateLabel(measured[0].label))}</small>}
            </div>;
          })}
        </dl>
      </div>
      {traffic && <div>
        <div className="account-metric-caption muted small">
          <span>{translate("Traffic over time ·")} {traffic.timezone}</span>
          <span className="proxy-usage-source-badge">{translate("NodeMaven data")}</span>
        </div>
        <UsageStats history={traffic} partial={partial} traffic={mark("used_bytes")} requests={mark("requests")} />
      </div>}
    </div>
    {children}
    {series.length > 0 ? <AccountPlot key={`${from}:${to}`} days={days} series={series} lines={config.lines} />
      : <div className="muted small">{translate("Not measured")}</div>}
    {local.length > 0 && <small className="muted">{translate("Active on %1 of %2 tracked days · 30 min away starts a new visit", activeDays, local.length)}</small>}
    {traffic && <UsageSources history={traffic} />}
    {editing && <ChartSettings lines={config.lines} close={() => setEditing(false)} apply={lines => {
      setEditing(false);
      save({ ...config, lines });
    }} />}
  </section>;
}

// Both sides label the same grid. Keep the unit names and tick values in matching order and colors.
function AccountPlot({ days, series, lines }: { days: ChartDay[]; series: Series[]; lines: Preferences["lines"] }) {
  const color = (id: Series) => lines[id].color || `var(${tokens[id]})`;
  const [selection, setSelection] = useState<{ label: string; anchor: SVGGElement }>();
  const point = days.findIndex(day => day.label === selection?.label);
  const plot = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 360, height: 360 });
  useEffect(() => {
    if (!plot.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(plot.current);
    return () => observer.disconnect();
  }, []);
  const shown = days[point];
  const axisKey = (id: Series) => id === "onlineMs" ? "ms" : id;
  const scales = (["ms", "used_bytes", "sessions", "requests"] as const).flatMap(key => {
    const members = series.filter(id => axisKey(id) === key);
    if (!members.length) return [];
    const peak = days.reduce((max, day) => Math.max(max, ...members.map(id => day[id] ?? 0)), 0);
    return [{ key, members, ...activityAxis(key, peak) }];
  });
  const sides = [scales.filter(axis => axis.key === "ms" || axis.key === "used_bytes"),
    scales.filter(axis => axis.key === "sessions" || axis.key === "requests")];
  const padding = (axes: typeof scales) => Math.max(12, ...axes.map(axis =>
    Math.max(...axis.ticks.map(tick => String(tick).length)) * 7 + 10));
  const left = padding(sides[0]);
  const right = Math.max(left + 1, size.width - padding(sides[1]));
  const top = Math.max(...sides.map(axes => axes.length)) * 16 + 16;
  const bottom = size.height - 38;
  const height = bottom - top;
  const step = (right - left) / Math.max(1, days.length - 1);
  const x = (i: number) => days.length === 1 ? (left + right) / 2 : left + i * step;
  const row = (i: number) => bottom - height * i / divisions;
  const scaleMax = new Map(scales.flatMap(axis => axis.members.map(id => [id, axis.max] as const)));
  const y = (id: Series, value: number) => bottom - height * (value / scaleMax.get(id)!);
  const dateTicks = trafficChartTickIndices(days.length, Math.max(2, Math.floor((right - left) / 94)));
  return (
    <div className="account-trend" ref={plot}>
      <svg viewBox={`0 0 ${size.width} ${size.height}`} aria-label={translate("Metrics by day")} role="group"
        onPointerLeave={() => setSelection(undefined)} onBlur={() => setSelection(undefined)}
        onKeyDown={event => { if (event.key === "Escape") setSelection(undefined); }}>
        {Array.from({ length: divisions }, (_, i) => (
          <line key={i} x1={left} x2={right} y1={row(i + 1)} y2={row(i + 1)} className="proxy-traffic-chart-grid" />
        ))}
        <path d={`M${left} ${top}V${bottom}H${right}V${top}`} className="account-chart-axis" />
        {sides.map((axes, side) => axes.map((axis, index) => {
          const ink = axis.members.length === 1 ? color(axis.members[0]) : "var(--text)";
          const anchor = side ? "end" : "start";
          const offset = (index - (axes.length - 1) / 2) * 14;
          return <g key={axis.key}>
            <text x={side ? size.width - 3 : 3} y={12 + index * 15} textAnchor={anchor}
              className="account-chart-axis-title" style={{ fill: ink }}>{translate(axis.label)}</text>
            {axis.ticks.map((tick, i) => (
              <text key={i} x={side ? right + 7 : left - 7} y={row(i) + offset} dy=".32em"
                textAnchor={side ? "start" : "end"} className="account-chart-label" style={{ fill: ink }}>{tick}</text>
            ))}
          </g>;
        }))}
        {dateTicks.map(i => <g key={days[i].label}>
          <line x1={x(i)} x2={x(i)} y1={bottom} y2={bottom + 4} className="account-chart-axis" />
          <text x={x(i)} y={bottom + 23} textAnchor={days.length === 1 ? "middle" : i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"} className="account-chart-label">{formatHistoryDateLabel(days[i].label)}</text>
        </g>)}
        <text x={(left + right) / 2} y={size.height - 3} textAnchor="middle" className="account-chart-axis-title">{translate("Date")}</text>
        {series.map(id => {
          // Start a new segment after a missing measurement, never interpolate the gap.
          const path = days.map((day, i) => day[id] === undefined ? "" :
            (days[i - 1]?.[id] === undefined ? "M" : "L") + x(i) + " " + y(id, day[id])).join(" ");
          return <path key={id} data-series={id} d={path} fill="none" stroke={color(id)} strokeWidth={2.25}
            strokeLinecap="round" strokeLinejoin="round" strokeDasharray={strokes[lines[id].style] || undefined} />;
        })}
        {shown && <line x1={x(point)} x2={x(point)} y1={top} y2={bottom} className="account-day-guide" />}
        {days.map((day, i) => (
          <g key={day.label} tabIndex={i === 0 ? 0 : -1} role="img" aria-label={[day.label, ...series.map(id => `${translate(labels[id])}: ${valueText(id, day[id])}`)].join(", ")}
            onKeyDown={event => {
              const target = event.key === "Home" ? 0 : event.key === "End" ? days.length - 1
                : event.key === "ArrowLeft" ? i - 1 : event.key === "ArrowRight" ? i + 1 : undefined;
              if (target == null) return;
              event.preventDefault();
              event.currentTarget.ownerSVGElement?.querySelectorAll<SVGGElement>("g[tabindex]")[target]?.focus();
            }}
            onFocus={event => setSelection({ label: day.label, anchor: event.currentTarget })}
            onPointerEnter={event => setSelection({ label: day.label, anchor: event.currentTarget })}>
            {series.map(id => day[id] !== undefined && (point === i || step >= 10 || days[i-1]?.[id] === undefined || days[i+1]?.[id] === undefined) &&
              <circle key={id} cx={x(i)} cy={y(id, day[id])} r={(point === i ? 5 : 3) + (id === "onlineMs" || id === "used_bytes" ? 1.5 : 0)} fill={color(id)} />)}
            <rect x={Math.max(left, x(i) - step / 2)} y={top}
              width={Math.min(right, x(i) + step / 2) - Math.max(left, x(i) - step / 2)} height={bottom - top} fill="transparent"/>
          </g>
        ))}
      </svg>
      {selection && shown && <TooltipContent anchor={selection.anchor} interactive={false}>
        <strong>{formatHistoryDateLabel(shown.label)}</strong>
        {series.map(id => <div key={id} className="account-chart-hint">
          {swatch(color(id), lines[id].style)}{translate(labels[id])} · {valueText(id, shown[id])}
        </div>)}
      </TooltipContent>}
    </div>
  );
}
