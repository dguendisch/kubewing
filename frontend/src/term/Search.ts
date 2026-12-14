import { EventEmitter } from "ghostty-web";
import type { Emulator, Highlight, TextRow } from "./Emulator";

export interface SearchOptions { caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean; incremental?: boolean }
const LIMIT = 2000;

/** Match UTF-16 text, then map it back to terminal cells (wide and composed characters included). */
export function searchRows(rows: Iterable<TextRow>, query: string, opts: SearchOptions): Highlight[] {
  if (!query) return [];
  let re: RegExp;
  try {
    const source = opts.regex ? query : query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
    re = new RegExp(opts.wholeWord ? "(?<![\\p{L}\\p{N}_])(?:" + source + ")(?![\\p{L}\\p{N}_])" : source, opts.caseSensitive ? "gu" : "giu");
  } catch { return []; }
  const found: Highlight[] = [];
  // the rows of the logical line so far, with where each starts in its text
  let text = "", parts: { row: number; start: number; columns: ArrayLike<number> }[] = [], row = 0;
  const cell = (offset: number) => {
    let k = parts.length - 1;
    while (k > 0 && parts[k]!.start > offset) k--;
    return { row: parts[k]!.row, col: parts[k]!.columns[offset - parts[k]!.start] ?? 0 };
  };
  for (const line of rows) {
    parts.push({ row, start: text.length, columns: line.columns });
    text += line.text;
    if (!line.wrapped) {
      for (const match of text.matchAll(re)) {
        if (!match[0]) continue;
        found.push({ start: cell(match.index), end: cell(match.index + match[0].length) });
        if (found.length === LIMIT) return found;
      }
      text = ""; parts = [];
    }
    row++;
  }
  return found;
}

const identity: number[] = [];
/** Most rows map character i to column i: they share one array instead of their own. */
function compact(row: TextRow): TextRow {
  const n = row.text.length + 1;
  for (let i = 0; i < n; i++) if (row.columns[i] !== i) return { ...row, columns: row.columns.slice(0, n) };
  while (identity.length < n) identity.push(identity.length);
  return { ...row, columns: identity };
}

/**
 * The history's rows as find reads them. Reading a row from the parser is the
 * expensive part of a scan, and a row in the history only changes by reflow or
 * clearing (the emulator's epoch); rows trimmed off the top (dropped) shift the rest.
 */
class Rows {
  private history: TextRow[] = [];
  private epoch = -1;
  private dropped = 0;
  constructor(private terminal: Emulator) {}
  read(): TextRow[] {
    const t = this.terminal;
    if (t.view) {
      this.forget();
      return Array.from({ length: t.length }, (_, i) => t.textRow(i));
    }
    const length = t.historyLength, shift = t.dropped - this.dropped;
    let kept = t.epoch === this.epoch && shift >= 0 && length >= this.history.length - shift ? this.history.length - shift : 0;
    // the parser prunes its own history and programs clear it (ED 3) without our counters seeing it: spot-check
    for (let k = 0; k <= 16 && kept; k++) {
      const i = Math.floor(k * (kept - 1) / 16), was = this.history[i + shift]!, is = t.getRow(i);
      if (was.text !== is.text || was.wrapped !== is.wrapped) kept = 0;
    }
    const history = this.history.slice(shift, shift + kept);
    for (let i = kept; i < length; i++) history.push(compact(t.getRow(i)));
    this.history = history; this.epoch = t.epoch; this.dropped = t.dropped;
    const rows = history.slice();
    for (let i = length; i < t.length; i++) rows.push(t.getRow(i));
    return rows;
  }
  forget() { this.history = []; this.epoch = -1; }
}

/** Search is independent of mouse selection, so finding never changes the clipboard. */
export class Search {
  private query = "";
  private opts: SearchOptions = {};
  private matches: Highlight[] = [];
  private index = -1;
  private timer?: ReturnType<typeof setTimeout>;
  /** How long the last scan took (ms): rescans on output wait ten times that, so a big history doesn't hog the main thread. */
  private cost = 0;
  private results = new EventEmitter<{ resultIndex: number; resultCount: number }>();
  readonly onDidChangeResults = this.results.event;
  private sub;
  private rows: Rows;
  constructor(private terminal: Emulator) {
    this.rows = new Rows(terminal);
    this.sub = terminal.onChange(() => {
      if (!this.query || this.timer) return;
      this.timer = setTimeout(() => { this.timer = undefined; this.scan(false); }, Math.min(2000, Math.max(100, 10 * this.cost)));
    });
  }
  private scan(reveal: boolean) {
    const t = this.terminal;
    const old = this.matches[this.index];
    const started = performance.now();
    this.matches = searchRows(this.rows.read(), this.query, this.opts);
    this.cost = performance.now() - started;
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
  dispose() { this.clearDecorations(); this.rows.forget(); this.sub.dispose(); this.results.dispose(); }
}
