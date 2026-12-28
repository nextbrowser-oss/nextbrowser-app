import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { translate } from "../shared/lib/i18n";

export type Hsl = { h: number; s: number; l: number };
export const byte = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v))).toString(16).padStart(2, "0");
const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function hsl(hex: string, fallback = 0): Hsl {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo;
  const l = (hi + lo) / 2;
  const h = !d ? fallback : 60 * ((hi === r ? (g - b) / d + 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) % 6);
  return { h, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l };
}

export function toHex({ h, s, l }: Hsl) {
  const a = s * Math.min(l, 1 - l);
  return "#" + [0, 8, 4].map(n => {
    const k = (n + h / 30) % 12;
    return byte(l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  }).join("").toUpperCase();
}

// Coordinates use the outer radius as one unit. Keep the drag on the control it started on.
const diamond = 0.74;
export function ColorWheel({ color, change }: { color: Hsl; change: (color: Hsl) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<"ring" | "diamond">();
  const { h, s, l } = color;
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const size = ctx.canvas.width;
    // Each horizontal slice has fixed lightness, with saturation 0 to 1 across its visible width.
    for (let y = 0; y < size; y++) {
      const light = 1 - (y + 0.5) / size;
      const inset = Math.abs(light - 0.5) * size;
      const row = ctx.createLinearGradient(inset, 0, size - inset, 0);
      row.addColorStop(0, toHex({ h, s: 0, l: light }));
      row.addColorStop(1, toHex({ h, s: 1, l: light }));
      ctx.fillStyle = row;
      ctx.fillRect(0, y, size, 1);
    }
  }, [h]);

  function move(e: PointerEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    const box = el.getBoundingClientRect();
    const x = 2 * (e.clientX - box.left) / box.width - 1;
    const y = 2 * (e.clientY - box.top) / box.height - 1;
    if (e.type === "pointerdown") {
      if (!e.isPrimary || e.button !== 0 || Math.hypot(x,y) > 1.04) return;
      drag.current = Math.hypot(x, y) >= 0.78 ? "ring" : "diamond";
      el.setPointerCapture(e.pointerId);
    } else if (!el.hasPointerCapture(e.pointerId)) return;
    if (drag.current === "ring") {
      change({ ...color, h: (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360 });
    } else {
      const width = diamond - Math.abs(y);
      change({ h, s: width > 0 ? clamp((1 + x / width) / 2) : s, l: clamp((1 - y / diamond) / 2) });
    }
  }
  const half = diamond * Math.min(l, 1 - l);
  return <div className="studio-wheel" onPointerDown={move} onPointerMove={move}>
    <canvas ref={canvas} width={320} height={320} style={{ width: `${diamond * 100}%` }} />
    <i className="studio-needle" style={{ transform: `rotate(${h}deg)` }} />
    <i className="studio-point" style={{ left: `${50 + 100 * (2*s - 1) * half}%`, top: `${50 + (50 - 100*l) * diamond}%`, background: toHex(color) }} />
  </div>;
}

export function Channels({ color, change }: { color: Hsl; change: (color: Hsl) => void }) {
  const labels = {h: translate("Hue"), s: translate("Saturation"), l: translate("Lightness")};
  return <>{(["h", "s", "l"] as const).map(key => {
    const unit = key === "h" ? 1 : 100;
    const max = key === "h" ? 359 : 100;
    return <label key={key} className="studio-channel">
      <span>{key.toUpperCase()}</span>
      <input type="number" min={0} max={max} aria-label={labels[key]} value={Math.round(color[key] * unit) % (max+1)}
        onFocus={e=>e.target.select()} onChange={e => {
          const v = e.target.valueAsNumber;
          if (Number.isFinite(v)) change({...color, [key]: Math.min(max, Math.max(0, v)) / unit});
        }}/>
      <span>{key === "h" ? "°" : "%"}</span>
    </label>;
  })}</>;
}
