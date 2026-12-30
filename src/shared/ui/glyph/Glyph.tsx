import { Activity, ArrowDown, ArrowRight, Blocks, BookOpen, ChevronDown, ChevronRight, CirclePlay, CircleQuestionMark, Clock3, Copy, Download, Folder, GitBranch, LayoutGrid, MessageSquare, Minus, Monitor, Network, PanelLeft, Play, Plug, Plus, Puzzle, RefreshCw, Search, SlidersHorizontal, Smartphone, Sparkles, Square, Unplug, UserRound, Users, Video, X } from "lucide-react";

const glyphs = { activity: Activity, "layout-grid": LayoutGrid, puzzle: Puzzle, "arrow-right": ArrowRight, plus: Plus, refresh: RefreshCw, search: Search, "arrow-down": ArrowDown, "chevron-down": ChevronDown, "chevron-right": ChevronRight, play: Play, blocks: Blocks, "book-open": BookOpen, branch: GitBranch, clock: Clock3, help: CircleQuestionMark, message: MessageSquare, "play-circle": CirclePlay, copy: Copy, download: Download, folder: Folder, minus: Minus, monitor: Monitor, network: Network, "panel-left": PanelLeft, phone: Smartphone, plug: Plug, sliders: SlidersHorizontal, sparkles: Sparkles, square: Square, unplug: Unplug, user: UserRound, users: Users, video: Video, x: X };
export type GlyphName = keyof typeof glyphs;

/** A small monoline set for navigation; action labels belong to the owning control. */
export function Glyph({ name, size = 20 }: { name: GlyphName; size?: number }) {
  const Symbol = glyphs[name];
  return <Symbol size={size} strokeWidth={1.5} style={{ strokeWidth: 1.5 }} aria-hidden="true" focusable="false" />;
}
