export type Format = "HEX" | "RGB";
export const rowSize = 8;

export function parseColorEntry(text: string, format: Format): string | undefined {
  const value = text.trim();
  if (format === "HEX") {
    const code = value.replace(/^#/, "").toUpperCase();
    if (/^[A-F0-9]{6}$/.test(code)) return "#" + code;
    if (/^[A-F0-9]{3}$/.test(code)) return "#" + [...code].map(c => c + c).join("");
    return;
  }
  const raw = value.match(/^rgb\((.*)\)$/i)?.[1].trim() ?? value;
  const parts = raw.includes(",") ? raw.split(/\s*,\s*/) : raw.split(/\s+/);
  if (parts.length !== 3 || !parts.every(c => /^\d{1,3}$/.test(c) && Number(c) <= 255)) return;
  return "#" + parts.map(c => Number(c).toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function formatColor(hex: string, format: Format) {
  if (format === "HEX") return hex;
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(", ");
}

// Compare RGBA, not just RGB: two glass tints can differ only by opacity.
export function colorRows(history: string[], inUse: string[]) {
  const recent = history.slice(0, rowSize);
  const suggested = new Set<string>();
  for (const value of [...history.slice(rowSize), ...inUse]) {
    if (!/^#[a-f0-9]{6}(?:[a-f0-9]{2})?$/i.test(value)) continue;
    const rgba = value.toLowerCase() + (value.length === 7 ? "ff" : "");
    if (!recent.includes(rgba)) suggested.add(rgba);
    if (suggested.size === rowSize) break;
  }
  return { recent, suggested: [...suggested] };
}
