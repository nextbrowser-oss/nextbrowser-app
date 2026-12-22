import { useState } from "react";
import { Check, Pipette, History, Palette, X } from "lucide-react";
import { invoke } from "../electronBridge";
import { translate } from "../shared/lib/i18n";
import { Popover, Tooltip } from "../shared/ui";
import { contrastingInk } from "../lib/appearance";
import { colorRows, formatColor, parseColorEntry, rowSize, type Format } from "../lib/colorEntry";
import { settingsStorage } from "../lib/settingsStorage";
import { byte, Channels, ColorWheel, hsl, toHex } from "./ColorWheel";
import "./colorStudio.css";

// Selected RGB swatches, not interface tokens. Preserve the catalogue order.
const books = {
  Material: "F44336 E91E63 9C27B0 673AB7 3F51B5 2196F3 03A9F4 00BCD4 009688 4CAF50 8BC34A CDDC39 FFEB3B FFC107 FF9800 FF5722",
  Nord: "2E3440 3B4252 434C5E 4C566A D8DEE9 E5E9F0 ECEFF4 8FBCBB 88C0D0 81A1C1 5E81AC BF616A D08770 EBCB8B A3BE8C B48EAD",
  Tailwind: "0F172A 334155 64748B 94A3B8 CBD5E1 E2E8F0 F1F5F9 F8FAFC F43F5E F97316 EAB308 10B981 06B6D4 3B82F6 8B5CF6 D946EF",
};
const historyKey = "nextbrowser.appearance.recentColors";
const limit = 2 * rowSize;
function recentColors(): string[] {
  try {
    const data: unknown = JSON.parse(settingsStorage.getItem(historyKey) || "[]");
    if (Array.isArray(data)) {
      const valid = data.filter((c): c is string => typeof c === "string" && /^#[0-9a-f]{8}$/i.test(c));
      return [...new Set(valid.map(c => c.toLowerCase()))].slice(0, limit);
    }
  } catch { /* Malformed history should not prevent editing. */ }
  return [];
}
function remember(color: string) {
  const recent = [color, ...recentColors().filter(c => c !== color)].slice(0, limit);
  try { settingsStorage.setItem(historyKey, JSON.stringify(recent)); } catch { /* Optional history. */ }
}
const alphaOf = (color: string, fallback: number) => color.length === 9 ? Math.round(parseInt(color.slice(7),16)*100/255) : fallback;
function swatches() {
  // Read the resolved active theme when opening, including the default theme and unsaved overrides.
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const glass = read("--glass-inverse-solid") + byte(parseFloat(read("--glass-opacity")) / 100);
  return colorRows(recentColors(), [
    read("--accent"), read("--chat-bg"), read("--chat-outgoing"), read("--chat-incoming"),
    glass, read("--bg-elevated"), read("--text"), read("--muted"), read("--success"),
  ]);
}

function SwatchRow({ colors, current, history, choose }: { colors: string[]; current: string; history?: boolean; choose: (hex: string) => void }) {
  if (!colors.length) return null;
  const title = history ? translate("Recent colors") : translate("Used colors");
  const Icon = history ? History : Palette;
  return <div className={history ? "studio-history" : "studio-suggested"} role="group" aria-label={title}>
    <Tooltip content={title}><span><Icon size={14}/></span></Tooltip>
    {colors.map(c => <Tooltip key={c} content={c.toUpperCase()}>
      <button type="button" className="studio-grid" aria-label={c.toUpperCase()} aria-pressed={current === c} onClick={() => choose(c)}>
        <span style={{background:c}}/>{current === c && <Check size={13} strokeWidth={3}/>}
      </button>
    </Tooltip>)}
  </div>;
}

type Props = { label: string; value: string; opacity?: number; onChange: (hex: string) => void };
export function ColorStudio(props: Props) {
  const [open, setOpen] = useState(false);
  const alpha = alphaOf(props.value, props.opacity ?? 100);
  return <Popover className="color-studio" label={props.label} side="right" open={open} onOpenChange={setOpen}
    trigger={button => <button {...button} className="studio-trigger studio-grid" aria-label={props.label}>
      <span style={{ background: props.value.slice(0,7), opacity: alpha/100 }} />
    </button>}>
    <Editor {...props} close={() => setOpen(false)} />
  </Popover>;
}

function Editor({value, opacity, onChange, close}: Props & {close:()=>void}) {
  const [{ recent, suggested }] = useState(swatches);
  const [format, setFormat] = useState<Format>("HEX");
  const [color, setColor] = useState(() => hsl(value));
  const [alpha, setAlpha] = useState(alphaOf(value, opacity ?? 100));
  const [book, setBook] = useState<keyof typeof books>("Material");
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const hex = toHex(color);
  const rgba = (hex + byte(alpha/100)).toLowerCase();
  const invalid = draft !== undefined && !parseColorEntry(draft, format);
  function changeColor(next: typeof color) {
    setDraft(undefined);
    setColor(next);
  }
  function chooseSwatch(next: string) {
    changeColor(hsl(next, color.h));
    setAlpha(alphaOf(next, 100));
  }
  const select = (next: string) => changeColor(hsl(next, color.h));
  function apply() {
    if (invalid || busy) return;
    onChange(opacity !== undefined || alpha !== 100 ? rgba : rgba.slice(0,7));
    remember(rgba);
    close();
  }
  async function sample() {
    setBusy(true); setError(false);
    try {
      const Picker = (window as Window & {EyeDropper?: new () => {open():Promise<{sRGBHex:string}>}}).EyeDropper;
      const next = window.nextbrowser?.platform === "win32" ? await invoke<string|null>("pick_screen_color") :
        Picker ? (await new Picker().open()).sRGBHex : await invoke<string|null>("pick_screen_color");
      if (next) select(next);
    } catch (e) { if (!(e instanceof DOMException && e.name === "AbortError")) setError(true); }
    finally { setBusy(false); }
  }
  return <div className="studio-content" onKeyDown={e => { if (e.key === "Tab") e.stopPropagation(); }}>
    <div className="studio-top">
      <ColorWheel color={color} change={changeColor} />
      <div className="studio-controls">
        <div className="studio-tools">
          <Tooltip content={translate("Pick from screen")}>
            <button type="button" className="studio-drop" disabled={busy} aria-label={translate("Pick from screen")} onClick={sample}><Pipette size={16}/></button>
          </Tooltip>
          <Tooltip content={translate("Cancel")}><button type="button" aria-label={translate("Cancel")} onClick={close}><X size={15}/></button></Tooltip>
        </div>
        <div className="studio-pair studio-grid">
          <Tooltip content={translate("Original color")}><button type="button" aria-label={translate("Original color")} onClick={()=>{select(value); setAlpha(alphaOf(value, opacity ?? 100));}}
            style={{background:value.slice(0,7), opacity:alphaOf(value,opacity ?? 100)/100}} /></Tooltip>
          <span style={{background:hex,opacity:alpha/100}} />
        </div>
        <Channels color={color} change={changeColor} />
      </div>
    </div>
    {(busy || error) && <small role="status">{busy ? translate("Click anywhere on screen · Esc to cancel") : translate("Screen picker unavailable")}</small>}
    <label className="studio-alpha">
      <span className="studio-grid"><input type="range" aria-label={translate("Transparency")} min={0} max={100} value={100-alpha}
        style={{background:`linear-gradient(to right, ${hex}, transparent)`}} onChange={e=>setAlpha(100-e.target.valueAsNumber)}/></span>
      <output>{100-alpha}%</output>
    </label>
    <SwatchRow current={rgba} colors={suggested} choose={chooseSwatch}/>
    <SwatchRow current={rgba} colors={recent} history choose={chooseSwatch}/>
    <div className="studio-entry">
      {(["HEX", "RGB"] as const).map(mode => <button type="button" key={mode} aria-pressed={mode === format}
        onClick={() => { setFormat(mode); setDraft(undefined); }}>{mode}</button>)}
      <input type="text" aria-label={format} aria-invalid={invalid} spellCheck={false} autoComplete="off" maxLength={32}
        placeholder={format === "HEX" ? "#RRGGBB" : "R, G, B"} value={draft ?? formatColor(hex,format)}
        onFocus={e => e.target.select()} onBlur={() => { if (!invalid) setDraft(undefined); }}
        onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); apply(); } }}
        onChange={e => {
          const text = e.target.value;
          const next = parseColorEntry(text, format);
          setDraft(text);
          if (next) setColor(hsl(next, color.h));
        }}/>
    </div>
    <div className="studio-books">{(Object.keys(books) as (keyof typeof books)[]).map(key=>
      <button type="button" key={key} aria-pressed={book===key} onClick={()=>setBook(key)}>{key}</button>)}</div>
    <div className="studio-swatches">{books[book].split(" ").map(code=>{
      const c="#"+code;
      return <Tooltip key={c} content={c}><button type="button" aria-label={c} style={{background:c,color:contrastingInk(c)}} onClick={()=>select(c)}>
        {c === hex && <Check size={14}/>}
      </button></Tooltip>;
    })}</div>
    <button className="studio-apply" type="button" disabled={busy || invalid} onClick={apply}><Check size={14}/>{translate("Apply")}</button>
  </div>;
}
