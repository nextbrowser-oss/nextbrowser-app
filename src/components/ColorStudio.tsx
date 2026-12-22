import { useState, type PointerEvent } from "react";
import { Check, Pipette } from "lucide-react";
import { invoke } from "../electronBridge";
import { translate } from "../shared/lib/i18n";
import { Button, Dialog, Tooltip } from "../shared/ui";
import { contrastingInk } from "../lib/appearance";
import "./colorStudio.css";

// Selected RGB swatches, not interface tokens. Preserve the catalogue order.
const books = {
  Material: "F44336 E91E63 9C27B0 673AB7 3F51B5 2196F3 03A9F4 00BCD4 009688 4CAF50 8BC34A CDDC39 FFEB3B FFC107 FF9800 FF5722",
  Nord: "2E3440 3B4252 434C5E 4C566A D8DEE9 E5E9F0 ECEFF4 8FBCBB 88C0D0 81A1C1 5E81AC BF616A D08770 EBCB8B A3BE8C B48EAD",
  Tailwind: "0F172A 334155 64748B 94A3B8 CBD5E1 E2E8F0 F1F5F9 F8FAFC F43F5E F97316 EAB308 10B981 06B6D4 3B82F6 8B5CF6 D946EF",
};
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const byte = (v: number) => Math.round(255 * clamp(v)).toString(16).padStart(2, "0");
function hsv(hex: string, fallback = 0) {
  const [r,g,b] = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255);
  const v = Math.max(r,g,b), d = v - Math.min(r,g,b);
  const h = !d ? fallback : 60 * ((v === r ? (g-b)/d + 6 : v === g ? (b-r)/d + 2 : (r-g)/d + 4) % 6);
  return { h, s: v ? d/v : 0, v };
}
function rgb({h,s,v}: ReturnType<typeof hsv>) {
  return "#" + [5,3,1].map(n => {
    const k = (n + h/60) % 6;
    return byte(v - v*s*Math.max(0, Math.min(k,4-k,1)));
  }).join("").toUpperCase();
}
const alphaOf = (color: string, fallback: number) => color.length === 9 ? Math.round(parseInt(color.slice(7),16)*100/255) : fallback;
type Props = { label: string; value: string; opacity?: number; onChange: (hex: string) => void };
export function ColorStudio(props: Props) {
  const [open,setOpen] = useState(false);
  const alpha = alphaOf(props.value,props.opacity ?? 100);
  return <><button className="studio-trigger studio-grid" type="button" aria-haspopup="dialog" aria-label={props.label}
    onClick={() => setOpen(true)}><span style={{background:props.value.slice(0,7), opacity:alpha/100}} /></button>
    {open && <Editor {...props} close={() => setOpen(false)} />}</>;
}
function Editor({label,value,opacity,onChange,close}: Props & {close:()=>void}) {
  const [color,setColor] = useState(() => hsv(value));
  const [alpha,setAlpha] = useState(alphaOf(value,opacity ?? 100));
  const [book,setBook] = useState<keyof typeof books>("Material");
  const [draft,setDraft] = useState<string>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(false);
  const hex = rgb(color);
  const select = (next:string) => { setColor(hsv(next,color.h)); setDraft(undefined); };
  function move(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    setColor({...color,s:clamp((e.clientX-box.left)/box.width),v:clamp(1-(e.clientY-box.top)/box.height)});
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
  return <Dialog title={label} className="color-studio" dismissible={!busy} onClose={close}>
    <div className="studio-map" style={{backgroundColor:`hsl(${color.h} 100% 50%)`}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);move(e);}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)) move(e);}}>
      <i style={{left:`${100*color.s}%`,top:`${100*(1-color.v)}%`,background:hex}} />
    </div>
    <div className="studio-row">
      <Tooltip content={translate("Pick from screen")}><button type="button" className="studio-drop" disabled={busy} aria-label={translate("Pick from screen")} onClick={sample}><Pipette size={17}/></button></Tooltip>
      <input type="range" className="studio-hue" aria-label={translate("Hue")} min={0} max={359} value={Math.round(color.h)} onChange={e=>setColor({...color,h:e.target.valueAsNumber})}/>
      <span className="studio-grid studio-chip"><span style={{background:hex,opacity:alpha/100}}/></span>
    </div>
    {(busy || error) && <small role="status">{busy ? translate("Click anywhere on screen · Esc to cancel") : translate("Screen picker unavailable")}</small>}
    <div className="studio-row"><input aria-label="HEX" className="studio-hex" spellCheck={false} maxLength={7} value={draft ?? hex}
      onBlur={()=>setDraft(undefined)} onChange={e=>{const text=e.target.value;setDraft(text);if(/^#?[a-f0-9]{6}$/i.test(text)) select("#"+text.slice(-6));}}/>
      <span>{translate("Transparency")}</span><output>{100-alpha}%</output></div>
    <div className="studio-grid studio-alpha"><input type="range" aria-label={translate("Transparency")} min={0} max={100} value={100-alpha}
      style={{background:`linear-gradient(to right, ${hex}, transparent)`}} onChange={e=>setAlpha(100-e.target.valueAsNumber)}/></div>
    <div className="studio-books">{(Object.keys(books) as (keyof typeof books)[]).map(key=><button type="button" key={key} aria-pressed={book===key} onClick={()=>setBook(key)}>{key}</button>)}</div>
    <div className="studio-swatches">{books[book].split(" ").map(code=>{const c="#"+code;return <Tooltip key={c} content={c}><button type="button" aria-label={c} style={{background:c,color:contrastingInk(c)}} onClick={()=>select(c)}>{c===hex && <Check size={15}/>}</button></Tooltip>;})}</div>
    <div className="studio-actions"><Button onClick={close}>{translate("Cancel")}</Button><Button disabled={busy} onClick={()=>{
      onChange((hex+(opacity !== undefined || alpha!==100 ? byte(alpha/100) : "")).toLowerCase());close();
    }}>{translate("Apply")}</Button></div>
  </Dialog>;
}
