const lines = {
  explorer: "M3 5h7l2 3h9v12H3z M7 10v6h4 M7 13h4",
  folder: "M3 6h7l2 2h9v11H3z",
  file: "M5 3h9l5 5v13H5z M14 3v5h5 M8 13h7 M8 16h5",
  code: "M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 5l-4 14",
  image: "M3 4h18v16H3z M3 17l5-5 4 4 4-6 5 7 M8 8h.1",
  search: "M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  undo: "M8 4L3 9l5 5 M4 9h10a6 6 0 0 1 0 12",
  redo: "M16 4l5 5-5 5 M20 9H10a6 6 0 0 0 0 12",
  plusFolder: "M3 6h7l2 2h9v12H3z M12 11v6 M9 14h6",
  plusFile: "M5 3h9l5 5v13H5z M14 3v5h5 M12 11v6 M9 14h6",
  import: "M3 7h6l2 2h9 M3 7v13h18v-6 M16 2v9 M12 7l4 4 4-4",
  collapse: "M7 3l5 5 5-5 M7 21l5-5 5 5 M5 12h14",
  down: "M6 9l6 6 6-6", right: "M9 6l6 6-6 6", close: "M6 6l12 12 M18 6L6 18",
  rename: "M4 20l5-1L20 8l-4-4L5 15z M13 7l4 4",
  trash: "M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7",
  move: "M3 7h6l2 2h9v3 M3 7v12h8 M13 16h8 M18 13l3 3-3 3",
  tree: "M5 3v14h5 M5 8h5 M13 5h7v6h-7z M13 14h7v6h-7z",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 11v6 M12 7h.01"
};
export function Icon({ name, size = 18 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={lines[name]} /></svg>;
}
export function fileIcon(name) {
  if (/\.(png|jpe?g|webp|svg|gif|ico|avif)$/i.test(name)) return "image";
  if (/\.(jsx?|tsx?|json|css|html?|py|mjs|sh|go|rs|ya?ml)$/i.test(name)) return "code";
  return "file";
}
