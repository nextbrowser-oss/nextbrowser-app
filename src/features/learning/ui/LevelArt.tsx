import type { CSSProperties, ReactNode } from "react";
import type { LevelIllustration } from "../model/levels";

/** A browser window drawn at (x, y). */
function Window({ x, y, w, h, children, tone = "art-surface" }: { x: number; y: number; w: number; h: number; children?: ReactNode; tone?: string }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className={tone} width={w} height={h} rx={10} />
      <rect className="art-frame" width={w} height={h} rx={10} fill="none" />
      <rect className="art-muted" width={w} height={18} rx={10} />
      <rect className="art-muted" y={9} width={w} height={9} />
      <circle className="art-dot-red" cx={10} cy={9} r={3} />
      <circle className="art-dot-yellow" cx={19} cy={9} r={3} />
      <circle className="art-dot-green" cx={28} cy={9} r={3} />
      {children}
    </g>
  );
}

function Compass() {
  return (
    <>
      <rect className="art-panel" x={22} y={22} width={34} height={136} rx={12} />
      {[0, 1, 2, 3, 4].map((i) => (
        <rect key={i} className={i === 3 ? "art-tint" : "art-muted"} x={31} y={36 + i * 24} width={16} height={16} rx={5} />
      ))}
      <path className="art-path" d="M66 116 C 110 116, 120 70, 168 78" />
      <g className="art-spin-slow" style={{ transformOrigin: "214px 90px" }}>
        <circle className="art-soft" cx={214} cy={90} r={58} />
      </g>
      <circle className="art-surface" cx={214} cy={90} r={44} />
      <circle className="art-frame" cx={214} cy={90} r={44} fill="none" />
      {[0, 90, 180, 270].map((angle) => (
        <rect key={angle} className="art-muted" x={212} y={50} width={4} height={10} rx={2} transform={`rotate(${angle} 214 90)`} />
      ))}
      <g className="art-wobble" style={{ transformOrigin: "214px 90px" }}>
        <path className="art-tint" d="M214 56 L223 90 L214 90 Z" />
        <path className="art-tint-strong" d="M214 56 L205 90 L214 90 Z" />
        <path className="art-muted-strong" d="M214 124 L223 90 L214 90 Z" />
        <path className="art-muted" d="M214 124 L205 90 L214 90 Z" />
      </g>
      <circle className="art-ink" cx={214} cy={90} r={4} />
    </>
  );
}

function Profiles() {
  const windows = [
    { x: 30, y: 46, label: "US", tone: "art-tint" },
    { x: 118, y: 30, label: "DE", tone: "art-tint-strong" },
    { x: 206, y: 46, label: "JP", tone: "art-tint" },
  ];
  return (
    <>
      {windows.map((item, index) => (
        <g key={item.label} className="art-float" style={{ animationDelay: `${index * 0.4}s` }}>
          <Window x={item.x} y={item.y} w={84} h={104}>
            <circle className="art-soft" cx={42} cy={50} r={18} />
            <circle className={item.tone} cx={42} cy={45} r={7} />
            <path className={item.tone} d="M30 62 a12 10 0 0 1 24 0 Z" />
            <rect className="art-muted" x={18} y={76} width={48} height={6} rx={3} />
            <rect className="art-soft" x={26} y={88} width={32} height={10} rx={5} />
            <text className="art-label" x={42} y={96} textAnchor="middle">{item.label}</text>
          </Window>
        </g>
      ))}
      <path className="art-divider" d="M115 40 V 160 M203 40 V 160" />
    </>
  );
}

function Chat() {
  return (
    <>
      <rect className="art-panel" x={24} y={22} width={150} height={136} rx={14} />
      <g className="art-pop" style={{ animationDelay: "0s" }}>
        <rect className="art-tint" x={70} y={36} width={92} height={26} rx={12} />
        <rect className="art-on-tint" x={80} y={46} width={60} height={6} rx={3} />
      </g>
      <g className="art-pop" style={{ animationDelay: "0.6s" }}>
        <rect className="art-muted" x={36} y={72} width={104} height={34} rx={12} />
        <rect className="art-muted-strong" x={46} y={82} width={76} height={5} rx={2.5} />
        <rect className="art-muted-strong" x={46} y={92} width={52} height={5} rx={2.5} />
      </g>
      <rect className="art-surface" x={36} y={120} width={126} height={26} rx={12} />
      <rect className="art-frame" x={36} y={120} width={126} height={26} rx={12} fill="none" />
      <rect className="art-caret" x={46} y={128} width={2} height={10} rx={1} />
      <circle className="art-tint" cx={150} cy={133} r={8} />
      <Window x={190} y={40} w={108} h={104}>
        <rect className="art-soft" x={12} y={30} width={84} height={20} rx={5} />
        <rect className="art-muted" x={12} y={58} width={38} height={30} rx={5} />
        <rect className="art-muted" x={58} y={58} width={38} height={30} rx={5} />
        <g className="art-cursor">
          <path className="art-ink" d="M70 64 l0 18 l5 -5 l4 9 l4 -2 l-4 -8 l7 0 Z" />
        </g>
      </Window>
      <path className="art-path" d="M174 90 H 188" />
    </>
  );
}

function Proxy() {
  return (
    <>
      <circle className="art-soft" cx={196} cy={90} r={66} />
      <circle className="art-surface" cx={196} cy={90} r={54} />
      <circle className="art-frame" cx={196} cy={90} r={54} fill="none" />
      <ellipse className="art-grid" cx={196} cy={90} rx={22} ry={54} />
      <ellipse className="art-grid" cx={196} cy={90} rx={44} ry={54} />
      <path className="art-grid" d="M142 90 H250 M150 62 H242 M150 118 H242" />
      {[{ x: 176, y: 62 }, { x: 222, y: 80 }, { x: 196, y: 120 }].map((pin, index) => (
        <g key={index} className="art-pin" style={{ animationDelay: `${index * 0.5}s` }}>
          <path className="art-tint" d={`M${pin.x} ${pin.y + 12} c-8 -10 -10 -14 -10 -18 a10 10 0 0 1 20 0 c0 4 -2 8 -10 18 Z`} />
          <circle className="art-on-tint-fill" cx={pin.x} cy={pin.y - 6} r={3.5} />
        </g>
      ))}
      <rect className="art-panel" x={24} y={96} width={70} height={46} rx={8} />
      <rect className="art-muted" x={18} y={142} width={82} height={8} rx={4} />
      <rect className="art-soft" x={32} y={104} width={54} height={30} rx={4} />
      <path className="art-path" d="M94 112 C 130 112, 140 72, 170 66" />
    </>
  );
}

function Skills() {
  const cards = [
    { x: 46, rotate: -10 },
    { x: 118, rotate: 0 },
    { x: 190, rotate: 10 },
  ];
  return (
    <>
      {cards.map((card, index) => (
        <g key={index} transform={`rotate(${card.rotate} ${card.x + 42} 150)`}>
          <g className="art-float" style={{ animationDelay: `${index * 0.35}s` }}>
            <rect className={index === 1 ? "art-surface" : "art-panel"} x={card.x} y={36} width={84} height={108} rx={12} />
            <rect className="art-frame" x={card.x} y={36} width={84} height={108} rx={12} fill="none" />
            <rect className={index === 1 ? "art-tint" : "art-soft"} x={card.x + 12} y={48} width={22} height={22} rx={6} />
            <rect className="art-muted-strong" x={card.x + 12} y={80} width={56} height={6} rx={3} />
            <rect className="art-muted" x={card.x + 12} y={92} width={44} height={5} rx={2.5} />
            <rect className={index === 1 ? "art-tint" : "art-muted"} x={card.x + 12} y={118} width={60} height={14} rx={7} />
          </g>
        </g>
      ))}
      {[{ x: 268, y: 40, s: 1 }, { x: 40, y: 34, s: 0.7 }, { x: 282, y: 120, s: 0.6 }].map((star, index) => (
        <path key={index} className="art-twinkle art-tint" style={{ animationDelay: `${index * 0.5}s`, transformOrigin: `${star.x}px ${star.y}px` }}
          d={`M${star.x} ${star.y - 10 * star.s} L${star.x + 3 * star.s} ${star.y - 3 * star.s} L${star.x + 10 * star.s} ${star.y} L${star.x + 3 * star.s} ${star.y + 3 * star.s} L${star.x} ${star.y + 10 * star.s} L${star.x - 3 * star.s} ${star.y + 3 * star.s} L${star.x - 10 * star.s} ${star.y} L${star.x - 3 * star.s} ${star.y - 3 * star.s} Z`} />
      ))}
    </>
  );
}

function Automation() {
  const steps = [74, 130, 186, 242];
  return (
    <>
      <circle className="art-soft art-pulse" cx={40} cy={90} r={22} style={{ transformOrigin: "40px 90px" }} />
      <circle className="art-dot-red" cx={40} cy={90} r={11} />
      <path className="art-path" d="M62 90 H 262" />
      {steps.map((x, index) => (
        <g key={x} className="art-pop" style={{ animationDelay: `${index * 0.35}s` }}>
          <rect className="art-surface" x={x - 20} y={70} width={40} height={40} rx={10} />
          <rect className="art-frame" x={x - 20} y={70} width={40} height={40} rx={10} fill="none" />
          <rect className={index === steps.length - 1 ? "art-tint" : "art-muted-strong"} x={x - 10} y={84} width={20} height={12} rx={3} />
        </g>
      ))}
      <path className="art-loop" d="M262 118 C 262 158, 60 158, 60 118" />
      <path className="art-tint" d="M54 122 L60 110 L66 122 Z" />
      <rect className="art-soft" x={124} y={30} width={72} height={22} rx={11} />
      <path className="art-tint" d="M150 35 L162 41 L150 47 Z" />
    </>
  );
}

function Schedule() {
  return (
    <>
      <circle className="art-soft" cx={92} cy={90} r={62} />
      <circle className="art-surface" cx={92} cy={90} r={48} />
      <circle className="art-frame" cx={92} cy={90} r={48} fill="none" />
      {Array.from({ length: 12 }, (_, index) => (
        <rect key={index} className="art-muted-strong" x={91} y={46} width={2} height={index % 3 === 0 ? 8 : 4} rx={1} transform={`rotate(${index * 30} 92 90)`} />
      ))}
      <rect className="art-ink" x={90} y={62} width={4} height={30} rx={2} />
      <g className="art-spin" style={{ transformOrigin: "92px 90px" }}>
        <rect className="art-tint" x={91} y={52} width={2} height={40} rx={1} />
      </g>
      <circle className="art-ink" cx={92} cy={90} r={4} />
      <rect className="art-surface" x={176} y={36} width={120} height={112} rx={12} />
      <rect className="art-frame" x={176} y={36} width={120} height={112} rx={12} fill="none" />
      <rect className="art-tint" x={176} y={36} width={120} height={22} rx={12} />
      <rect className="art-tint" x={176} y={48} width={120} height={10} />
      {Array.from({ length: 15 }, (_, index) => {
        const col = index % 5;
        const row = Math.floor(index / 5);
        const checked = [0, 2, 4, 5, 7, 9, 10, 12, 14].includes(index);
        return (
          <g key={index} className={checked ? "art-pop" : undefined} style={checked ? { animationDelay: `${index * 0.08}s` } : undefined}>
            <rect className={checked ? "art-soft" : "art-muted"} x={186 + col * 21} y={68 + row * 25} width={16} height={18} rx={4} />
            {checked && <path className="art-check" d={`M${190 + col * 21} ${77 + row * 25} l3 3 l6 -7`} />}
          </g>
        );
      })}
    </>
  );
}

const SCENES: Record<LevelIllustration, () => ReactNode> = {
  compass: Compass,
  profiles: Profiles,
  chat: Chat,
  proxy: Proxy,
  skills: Skills,
  automation: Automation,
  schedule: Schedule,
};

/** The picture that explains a level at a glance. Decorative: the text says the same. */
export function LevelArt({ illustration, tint, className = "" }: { illustration: LevelIllustration; tint: string; className?: string }) {
  const Scene = SCENES[illustration];
  return (
    <svg className={`level-art ${className}`.trim()} viewBox="0 0 320 180" role="presentation" aria-hidden="true"
      style={{ "--art-tint": tint } as CSSProperties}>
      <rect className="art-backdrop" width={320} height={180} rx={18} />
      <Scene />
    </svg>
  );
}
