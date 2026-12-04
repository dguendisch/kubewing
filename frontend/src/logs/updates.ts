import type { LogLine, LogStream } from "../transport/types";
import { filterTerms, renderLines } from "./render";

interface Options {
  filter: string;
  timestamps: boolean;
  prefix: boolean;
  containers?: string[];
  cut?: number;
  from?: number;
}

/**
 * One terminal's position in the log buffer. Ordinary appends inspect only
 * the old boundaries and format the new suffix; trimming, clearing or a
 * handoff changes those boundaries and rebuilds the retained lines.
 */
export class LogUpdates {
  private previous?: { lines: LogLine[]; length: number; first?: LogLine; last?: LogLine; format: string };
  /** The widest line rendered since the last rebuild, in columns (with cut only). */
  private widest = 0;
  /** With cut: the lines rendered since the last rebuild, uncut, one per terminal row. */
  private rows: string[] = [];

  next(buffer: { lines: LogLine[]; streams: LogStream[] }, options: Options): { reset: boolean; text: string; widest: number; rows: string[] } {
    const { lines, streams } = buffer;
    // State-only stream updates don't change any text. Names, colors and the
    // stream set do: prefixes may get wider and filters match pod/container.
    const format = JSON.stringify([
      options.filter, options.timestamps, options.prefix, options.containers ?? null, options.cut ?? null, options.from ?? 0,
      streams.map((s) => [s.id, s.namespace, s.pod, s.container, s.color]),
    ]);
    const p = this.previous;
    const append = p && p.format === format && p.lines === lines && p.length <= lines.length
      && (p.length === 0 || (p.first === lines[0] && p.last === lines[p.length - 1]));
    const added = append ? lines.slice(p.length) : lines;
    if (!append) {
      this.widest = 0;
      this.rows = [];
    }
    const measure = (line: string, w: number) => {
      this.rows.push(line);
      this.widest = Math.max(this.widest, w);
    };
    const text = added.length ? renderLines(added, { ...options, terms: filterTerms(options.filter), streams }, measure).join("") : "";
    // Advance past filtered-out lines too. The caller serializes writes, so
    // batches arriving during a write are picked up together on the next call.
    this.previous = { lines, length: lines.length, first: lines[0], last: lines.at(-1), format };
    return { reset: !append, text, widest: this.widest, rows: this.rows };
  }
}
