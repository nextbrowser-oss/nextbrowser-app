import { translate } from "../shared/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Settings, Activity } from "lucide-react";
import { activityChanged, recentActivity } from "../lib/accountActivity";
import { formatHistoryDateLabel, trafficChartTickIndices } from "../lib/trafficChart";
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

type Metric = "ms" | "sessions";

function activityAxis(metric: Metric, peak: number) {
  let unit = 1, label = "Number of visits";
  if (metric === "ms") {
    if (peak >= 3_600_000) { unit = 3_600_000; label = "Time (hours)"; }
    else if (peak > 0 && peak < 60_000) { unit = 1000; label = "Time (seconds)"; }
    else { unit = 60_000; label = "Time (minutes)"; }
  }
  const targetStep = Math.max(1, peak / unit / 3);
  const magnitude = 10 ** Math.floor(Math.log10(targetStep));
  const step = ([1, 2, 5, 10].find(n => n * magnitude >= targetStep) ?? 10) * magnitude;
  const intervals = Math.max(1, Math.ceil(peak / (step * unit)));
  const ticks = Array.from({ length: intervals + 1 }, (_, i) => i * step);
  return { label, ticks, max: intervals * step * unit };
}

const periods = [7, 14, 30, 90]; // The activity worker retains 90 local days.
const metrics = ["onlineMs", "ms", "sessions"] as const;
type Series = typeof metrics[number];
const labels = { onlineMs: "Time online", ms: "Active window", sessions: "Visits" };
const tokens = { onlineMs: "--success", ms: "--accent", sessions: "--warn" };
const strokes = ["", "8 5", "1 5", "8 4 1 4"];
const styles = ["Solid line", "Dashed line", "Dotted line", "Dash-dot line"];
type Line = { enabled: boolean; color: string; style: number };
type Preferences = { period: number; lines: Record<Series, Line> };
const preferenceKey = (owner: string) => "nextbrowser.activityChart." + owner;
function preferences(owner: string): Preferences {
  let saved: Partial<Preferences> | null = null;
  try { saved = JSON.parse(settingsStorage.getItem(preferenceKey(owner)) ?? "null"); } catch { /* Use theme defaults. */ }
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
  return { period: periods.find(n => n === saved?.period) ?? 14, lines };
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
  return value === undefined ? translate("Not measured") : id === "sessions" ? String(value) : duration(value);
}

export function AccountActivity({ owner }: { owner: string }) {
  const [config, setConfig] = useState(() => preferences(owner));
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(() => recentActivity(owner, 90));
  useEffect(() => {
    const update = () => setHistory(recentActivity(owner, 90));
    update();
    window.addEventListener(activityChanged, update);
    return () => window.removeEventListener(activityChanged, update);
  }, [owner]);
  const days = history.slice(-config.period);
  const series = metrics.filter(id => config.lines[id].enabled);
  const color = (id: Series) => config.lines[id].color || `var(${tokens[id]})`;
  const activeDays = days.filter(day => day.ms > 0 || day.sessions > 0).length;
  const title = translate("Metrics by day");
  function save(next: Preferences) {
    setConfig(next);
    setEditing(false);
    setSelection(undefined);
    settingsStorage.setItem(preferenceKey(owner), JSON.stringify(next));
  }
  const [selection, setSelection] = useState<{ label: string; anchor: SVGGElement }>();
  const point = days.findIndex(day => day.label === selection?.label);
  const plot = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 360, height: 136 });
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
  const time = series.filter(id => id !== "sessions");
  const timeAxis = activityAxis("ms", Math.max(0, ...time.flatMap(id => days.map(day => day[id] ?? 0))));
  const visitsAxis = activityAxis("sessions", Math.max(0, ...days.map(day => day.sessions)));
  const axes = [...(time.length ? [timeAxis] : []), ...(series.includes("sessions") ? [visitsAxis] : [])];
  const left = Math.max(26, String(axes[0].ticks.at(-1)).length * 7 + 8);
  const top = 28, bottom = size.height - 36;
  const right = Math.max(left + 1, size.width - (axes[1] ? Math.max(26, String(axes[1].ticks.at(-1)).length * 7 + 8) : 10));
  const step = (right - left) / Math.max(1, days.length - 1);
  const x = (i: number) => days.length === 1 ? (left + right) / 2 : left + i * step;
  const y = (id: Series, value: number) => bottom - (bottom - top) * value / (id === "sessions" ? visitsAxis : timeAxis).max;
  const dateTicks = trafficChartTickIndices(days.length, Math.max(2, Math.floor((right - left) / 94)));
  return <section className="account-activity-card claw-card" aria-label={title}>
    <header>
      <Tooltip content={translate("Online includes background time while signed in and unlocked. Active window includes the embedded Live browser.")}>
        <h2 tabIndex={0}><Activity size={16} />{title}</h2>
      </Tooltip>
      <div className="activity-options">
        {periods.map(period => <button type="button" key={period} aria-pressed={config.period === period}
          onClick={() => save({ ...config, period })}>{translate("%1 days", period)}</button>)}
      </div>
      <IconButton label={translate("Chart settings")} appearance="plain" aria-haspopup="dialog" onClick={() => setEditing(true)}><Settings size={17} /></IconButton>
    </header>
    <div className="account-time-legend">
      {series.map(id => {
        const measured = days.filter(day => day[id] !== undefined);
        const total = measured.length ? measured.reduce((sum, day) => sum + (day[id] ?? 0), 0) : undefined;
        return <span key={id} className={id === "ms" ? "account-series-focus" : undefined}>{swatch(color(id), config.lines[id].style)}{translate(labels[id])} <b>{valueText(id, total)}</b>
          {measured.length > 0 && measured[0] !== days[0] && <small>{translate("Since %1", formatHistoryDateLabel(measured[0].label))}</small>}
        </span>;
      })}
    </div>
    <div className="account-trend" ref={plot}>
      <svg viewBox={`0 0 ${size.width} ${size.height}`} aria-label={title} role="group"
        onPointerLeave={() => setSelection(undefined)} onBlur={() => setSelection(undefined)}
        onKeyDown={event => { if (event.key === "Escape") setSelection(undefined); }}>
        {axes.map((axis, side) => {
          const edge = side ? right : left;
          return <g key={axis.label}>
            <text x={side ? size.width - 3 : 3} y={14} textAnchor={side ? "end" : "start"} className="account-chart-axis-title"
              style={axis === visitsAxis ? { fill: color("sessions") } : undefined}>{translate(axis.label)}</text>
            {axis.ticks.map((tick, i) => {
              const row = bottom - (bottom - top) * i / (axis.ticks.length - 1);
              return <g key={tick}>
                {!side && i > 0 && <line x1={left} x2={right} y1={row} y2={row} className="proxy-traffic-chart-grid" />}
                <text x={edge + (side ? 6 : -6)} y={row} dy=".32em" textAnchor={side ? "start" : "end"} className="account-chart-label">{tick}</text>
              </g>;
            })}
            <path d={`M${edge} ${top}V${bottom}H${right}`} className="account-chart-axis" />
          </g>;
        })}
        {dateTicks.map(i => <g key={days[i].label}>
          <line x1={x(i)} x2={x(i)} y1={bottom} y2={bottom + 4} className="account-chart-axis" />
          <text x={x(i)} y={bottom + 16} textAnchor={days.length === 1 ? "middle" : i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"} className="account-chart-label">{formatHistoryDateLabel(days[i].label)}</text>
        </g>)}
        <text x={(left + right) / 2} y={size.height - 3} textAnchor="middle" className="account-chart-axis-title">{translate("Date")}</text>
        {series.map(id => {
          // Start a new segment after a missing measurement, never interpolate the gap.
          const path = days.map((day, i) => day[id] === undefined ? "" :
            (days[i - 1]?.[id] === undefined ? "M" : "L") + x(i) + " " + y(id, day[id])).join(" ");
          return <path key={id} data-series={id} d={path} fill="none" stroke={color(id)} strokeWidth={2.25}
            strokeLinecap="round" strokeLinejoin="round" strokeDasharray={strokes[config.lines[id].style] || undefined} />;
        })}
        {shown && <line x1={x(point)} x2={x(point)} y1={top} y2={bottom} className="account-day-guide" />}
        {days.map((day, i) => (
          <g key={day.label} tabIndex={0} role="img" aria-label={[day.label, ...series.map(id => `${translate(labels[id])}: ${valueText(id, day[id])}`)].join(", ")}
            onFocus={event => setSelection({ label: day.label, anchor: event.currentTarget })}
            onPointerEnter={event => setSelection({ label: day.label, anchor: event.currentTarget })}>
            {series.map((id, n) => day[id] !== undefined && <circle key={id} cx={x(i)} cy={y(id, day[id])}
              r={(point === i ? 5 : Math.min(3, step / 3)) + (series.length - n - 1)} fill={color(id)} />)}
            <rect x={Math.max(left, x(i) - step / 2)} y={top}
              width={Math.min(right, x(i) + step / 2) - Math.max(left, x(i) - step / 2)} height={bottom - top} fill="transparent"/>
          </g>
        ))}
      </svg>
      {selection && shown && <TooltipContent anchor={selection.anchor} interactive={false}>
        <strong>{formatHistoryDateLabel(shown.label)}</strong>
        {series.map(id => <div key={id}>{translate(labels[id])} · {valueText(id, shown[id])}</div>)}
      </TooltipContent>}
    </div>
    <small className="muted">{translate("Active on %1 of %2 tracked days · 30 min away starts a new visit", activeDays, days.length)}</small>
    {editing && <ChartSettings lines={config.lines} close={() => setEditing(false)} apply={lines => save({ ...config, lines })} />}
  </section>;
}
