/**
 * Turns buffered log lines into terminal-writable strings: a colored pod/container
 * prefix, an optional timestamp, the text with the live filter's positive
 * terms highlighted. Pure, so it is unit-tested without a terminal.
 */
import type { LogLine, LogStream } from "../transport/types";
import type { TextRow } from "../term/Emulator";
import { grepRanges, matchGrep, parseGrep, type GrepTerm } from "../components/grep";

/** the 16-color ANSI palette indices a pod's color cycles through (see logs.palette). */
const POD_COLORS = [2, 4, 5, 6, 3, 1]; // green, blue, magenta, cyan, yellow, red

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
/** Inverse video for a match highlight (uses the theme's colors, not a fixed one). */
const MATCH = "\x1b[7m";

function fg(ansi: number): string {
  return ansi < 8 ? `\x1b[3${ansi}m` : `\x1b[9${ansi - 8}m`;
}

/** Keeps a line only if its parts (pod, container, text: see lineParts) match
 * the terms, so typing a pod or container narrows to it and `^` anchors to
 * any of them. */
export function lineMatches(parts: string[], terms: GrepTerm[]): boolean {
  return matchGrep(terms, parts);
}

/** Highlights the positive terms in text with inverse video (case-insensitive;
 * an anchored term where it's anchored in the text). */
export function highlight(text: string, terms: GrepTerm[]): string {
  const ranges = grepRanges([text], terms)[0]!;
  if (ranges.length === 0) return text;
  let out = "";
  let at = 0;
  for (const [s, e] of ranges) {
    out += text.slice(at, s) + MATCH + text.slice(s, e) + RESET;
    at = e;
  }
  return out + text.slice(at);
}

export interface RenderOptions {
  /** Prefix each line with its pod/container, colored per pod. */
  prefix: boolean;
  /** Show the RFC 3339 timestamp (dimmed). */
  timestamps: boolean;
  /** The live filter's parsed terms (positive highlighted, all applied). */
  terms: GrepTerm[];
  /** The stream set, to resolve a line's pod/container and color. */
  streams: LogStream[];
  /** The containers shown; undefined = all. */
  containers?: string[];
  /** Cut lines to this many terminal columns (no wrapping); undefined = wrap. */
  cut?: number;
  /** With cut: the first column shown (scrolled horizontally). */
  from?: number;
}

/** Whether a stream's lines show: its container is one picked (an unknown stream shows). */
export function streamShown(s: LogStream | undefined, containers: string[] | undefined): boolean {
  return !s || !containers || containers.includes(s.container);
}

// East Asian wide and fullwidth ranges: two terminal columns each
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const ZERO = /[\p{M}\u200b-\u200f\u2060]/u;
// CSI (colors, the highlight), OSC (ended by BEL or ST) or a two-byte escape
const ESCAPE = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[\s\S]?)/;

/** The columns a character takes in the terminal at column col (a tab goes to the next stop of 8). */
function charWidth(ch: string, col: number): number {
  if (ch === "\t") return 8 - (col % 8);
  const cp = ch.codePointAt(0)!;
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || ZERO.test(ch)) return 0;
  return WIDE.test(ch) ? 2 : 1;
}

/**
 * Cuts a rendered line (its escapes included) to the cols terminal columns
 * from column from on, with a dimmed "…" where it goes on past either edge;
 * width is the whole line's. Widths are estimated as a terminal does: wide
 * CJK and emoji take two, marks and escapes none. Escapes left of the view
 * are kept (the colors carry on); tabs there are spaces (the stops moved).
 */
export function cutLine(line: string, cols: number, from = 0): { text: string; width: number } {
  if (cols < 2) return { text: line, width: 0 };
  const start = from > 0 ? from + 1 : 0; // scrolled, a "…" takes the first column
  const end = from + cols;
  let out = "";
  let col = 0;
  let at = -1; // where the right "…" goes, once the text reaches end - 1
  let cut = false;
  for (let i = 0; i < line.length; ) {
    const cp = line.codePointAt(i)!;
    if (cp === 0x1b) {
      const esc = ESCAPE.exec(line.slice(i, i + 256))![0];
      if (!cut) out += esc;
      i += esc.length;
      continue;
    }
    const n = cp > 0xffff ? 2 : 1;
    const ch = cp >= 0x20 && cp < 0x7f ? "" : String.fromCodePoint(cp);
    const w = ch ? charWidth(ch, col) : 1;
    if (!cut) {
      if (col < start) {
        // a wide character across the left edge leaves its visible part blank
        if (col + w > start) out += " ".repeat(col + w - start);
      } else {
        if (at < 0 && col + w > end - 1) at = out.length;
        if (col + w > end) cut = true;
        else out += ch === "\t" && from > 0 ? " ".repeat(w) : line.slice(i, i + n);
      }
    }
    col += w;
    i += n;
  }
  const lead = from > 0 && col > from ? DIM + "…" + RESET : "";
  return { text: cut ? lead + out.slice(0, at) + RESET + DIM + "…" + RESET : lead + out, width: col };
}

/**
 * A rendered line as find and copy see it, uncut: its text without escapes,
 * and the terminal column each UTF-16 unit starts at (then the line's end),
 * widths as cutLine counts them.
 */
export function lineRow(line: string): TextRow {
  let text = "";
  const columns: number[] = [];
  let col = 0;
  for (let i = 0; i < line.length; ) {
    const cp = line.codePointAt(i)!;
    if (cp === 0x1b) {
      i += ESCAPE.exec(line.slice(i, i + 256))![0].length;
      continue;
    }
    const n = cp > 0xffff ? 2 : 1;
    const w = cp >= 0x20 && cp < 0x7f ? 1 : charWidth(String.fromCodePoint(cp), col);
    text += line.slice(i, i + n);
    for (let k = 0; k < n; k++) columns.push(col);
    col += w;
    i += n;
  }
  columns.push(col);
  return { text, columns, wrapped: false };
}

/** Widest the prefix column gets; longer labels are cut in the middle. */
export const MAX_PREFIX_WIDTH = 40;

/** What the live filter matches of a line: its pod, container (unless the
 * same as the pod) and text, or the stream id for an unknown stream. */
export function lineParts(s: LogStream | undefined, stream: string, text: string): string[] {
  if (!s) return [stream, text];
  return s.pod === s.container ? [s.pod, text] : [s.pod, s.container, text];
}

/**
 * The prefix per stream: only what tells the streams apart. One pod: its
 * containers; one container name: the pods; one of each: no prefix at all.
 * width fits the longest (at most MAX_PREFIX_WIDTH), 0 = no prefix column.
 */
export function streamLabels(streams: LogStream[]): { labels: Map<string, string>; width: number } {
  const pods = new Set(streams.map((s) => `${s.namespace}/${s.pod}`));
  const containers = new Set(streams.map((s) => s.container));
  const labels = new Map<string, string>();
  let width = 0;
  for (const s of streams) {
    const label =
      pods.size <= 1 && containers.size <= 1 ? "" : pods.size <= 1 ? s.container : containers.size <= 1 || s.pod === s.container ? s.pod : `${s.pod}/${s.container}`;
    labels.set(s.id, label);
    width = Math.max(width, label.length);
  }
  return { labels, width: Math.min(width, MAX_PREFIX_WIDTH) };
}

/**
 * Fits a label to width: padded, or cut in the middle with "…" when longer.
 * The end keeps the larger part: names of one pod's or workload's streams
 * share their start and differ at the end (etcd-main-0 … etcd-main-backup-restore).
 */
export function fitLabel(label: string, width: number): string {
  if (label.length <= width) return label.padEnd(width);
  const head = Math.floor((width - 1) / 3);
  return label.slice(0, head) + "…" + label.slice(label.length - (width - 1 - head));
}

/**
 * Renders the matching lines to terminal CRLF-terminated strings. A marker line
 * (no timestamp, bracketed "— … —") is shown dimmed and never filtered out,
 * so "stream ended" / "reconnecting" stay visible. With cut, measure gets
 * each rendered line uncut and its whole width.
 */
export function renderLines(lines: LogLine[], o: RenderOptions, measure?: (line: string, width: number) => void): string[] {
  const byId = new Map(o.streams.map((s) => [s.id, s]));
  // the prefix tells apart only the streams shown
  const { labels, width } = streamLabels(o.containers ? o.streams.filter((s) => streamShown(s, o.containers)) : o.streams);
  const out: string[] = [];
  for (const l of lines) {
    const s = byId.get(l.stream);
    if (!streamShown(s, o.containers)) continue;
    const marker = l.text.startsWith("—");
    // the filter matches the full pod and container, also where the prefix leaves them out
    if (!marker && !lineMatches(lineParts(s, l.stream, l.text), o.terms)) continue;
    let line = "";
    if (o.prefix && !marker && width > 0) {
      const color = s ? POD_COLORS[s.color % POD_COLORS.length]! : 7;
      line += fg(color) + fitLabel(s ? (labels.get(s.id) ?? "") : l.stream, width) + RESET + " ";
    }
    if (o.timestamps && l.ts) line += DIM + l.ts + RESET + " ";
    line += marker ? DIM + l.text + RESET : highlight(l.text, o.terms);
    if (o.cut) {
      const c = cutLine(line, o.cut, o.from);
      measure?.(line, c.width);
      line = c.text;
    }
    out.push(line + "\r\n");
  }
  return out;
}

/** Convenience: parse a filter string into terms (empty string = no terms). */
export function filterTerms(filter: string): GrepTerm[] {
  return filter.trim() ? parseGrep(filter) : [];
}
