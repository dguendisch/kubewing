import { EventEmitter } from "ghostty-web";
import type { Emulator, Highlight, TextRow } from "./Emulator";

export interface SearchOptions { caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean; incremental?: boolean }
const LIMIT = 2000;

/** Match UTF-16 text, then map it back to terminal cells (wide and composed characters included). */
export function searchRows(rows: Iterable<TextRow>, query: string, opts: SearchOptions): Highlight[] {
  if (!query) return [];
  let re: RegExp;
  try {
    const source = opts.regex ? query : query.replace(/[|\{}()[\]^$+*?.]/g, "\\$&");
    re = new RegExp(opts.wholeWord ? "(?<![\\p{L}\\p{N}_])(?:" + source + ")(?![\\p{L}\\p{N}_])" : source, opts.caseSensitive ? "gu" : "giu");
  } catch { return []; }
  const found: Highlight[] = [];
  let text = "", positions: { row: number; col: number }[] = [], row = 0;
  for (const line of rows) {
    text += line.text;
    positions.push(...line.columns.slice(0, line.text.length).map((col) => ({ row, col })));
    if (!line.wrapped) {
      positions.push({ row, col: line.columns[line.text.length] ?? 0 });
      for (const match of text.matchAll(re)) {
        if (!match[0]) continue;
        found.push({ start: positions[match.index]!, end: positions[match.index + match[0].length]! });
        if (found.length === LIMIT) return found;
      }
      text = ""; positions = [];
    }
    row++;
  }
  return found;
}

/** Search is independent of mouse selection, so finding never changes the clipboard. */
export class Search {
  private query = "";
  private opts: SearchOptions = {};
  private matches: Highlight[] = [];
  private index = -1;
  private timer?: ReturnType<typeof setTimeout>;
  private results = new EventEmitter<{ resultIndex: number; resultCount: number }>();
  readonly onDidChangeResults = this.results.event;
  private sub;
  constructor(private terminal: Emulator) {
    this.sub = terminal.onChange(() => {
      if (!this.query || this.timer) return;
      this.timer = setTimeout(() => { this.timer = undefined; this.scan(false); }, 100);
    });
  }
  private scan(reveal: boolean) {
    const t = this.terminal;
    const old = this.matches[this.index];
    this.matches = searchRows((function* () { for (let i = 0; i < t.length; i++) yield t.textRow(i); })(), this.query, this.opts);
    this.index = old ? this.matches.findIndex((m) => m.start.row === old.start.row && m.start.col === old.start.col) : -1;
    if (this.index < 0 && this.matches.length) {
      this.index = this.matches.findIndex((m) => m.start.row >= t.viewportY);
      if (this.index < 0) this.index = 0;
    }
    this.show(reveal);
  }
  private show(reveal: boolean) {
    const active = this.matches[this.index];
    if (reveal && active) {
      const t = this.terminal;
      if (active.start.row < t.viewportY || active.end.row >= t.viewportY + t.rows) t.scrollToLine(active.start.row);
      t.view?.reveal(active.start.col, active.end.col);
    }
    this.terminal.setHighlights(this.matches.map((m, i) => ({ ...m, active: i === this.index })));
    this.results.fire({ resultIndex: this.matches.length === LIMIT ? -1 : this.index, resultCount: this.matches.length });
  }
  private find(query: string, opts: SearchOptions, direction: number) {
    if (query !== this.query || opts.caseSensitive !== this.opts.caseSensitive || opts.wholeWord !== this.opts.wholeWord || opts.regex !== this.opts.regex || opts.incremental) {
      this.query = query; this.opts = opts;
      this.scan(true);
    } else if (this.matches.length) {
      this.index = (this.index + direction + this.matches.length) % this.matches.length;
      this.show(true);
    }
    return this.matches.length > 0;
  }
  findNext(query: string, opts: SearchOptions) { return this.find(query, opts, 1); }
  findPrevious(query: string, opts: SearchOptions) { return this.find(query, opts, -1); }
  clearDecorations() {
    clearTimeout(this.timer); this.timer = undefined;
    this.query = ""; this.matches = []; this.index = -1;
    this.terminal.setHighlights([]);
  }
  dispose() { this.clearDecorations(); this.sub.dispose(); this.results.dispose(); }
}
