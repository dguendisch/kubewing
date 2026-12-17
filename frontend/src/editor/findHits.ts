import { grepRanges, parseGrep } from "../components/grep";

/** A hit of the full-YAML search in a text: line (0-based) and the columns [start, end) (0-based, UTF-16). */
export interface FindHit {
  line: number;
  start: number;
  end: number;
}

/** Fields the search doesn't look into (as internal/view/find.go): noise that matches nearly everything. */
const excluded = /^\s*(?:- )*(?:managedFields|kubectl\.kubernetes\.io\/last-applied-configuration|"kubectl\.kubernetes\.io\/last-applied-configuration"):/;

const indentOf = (line: string) => line.length - line.trimStart().length;

/**
 * A YAML line's cells, as the search matches an object's fields: its key and
 * its value (quotes off), a list item's value, or a block scalar's line.
 */
function cellsOf(line: string): { at: number; text: string }[] {
  const m = /^(\s*(?:- )*)(?:("[^"]*"|'[^']*'|[^\s"'][^:]*?):(?: |$))?(.*)$/.exec(line)!;
  const out: { at: number; text: string }[] = [];
  let at = m[1]!.length;
  if (m[2] !== undefined) {
    const k = unquote(m[2], at);
    out.push(k);
    at += m[2].length + 1;
    if (line[at] === " ") at++;
  }
  const rest = m[3]!;
  if (rest) out.push(unquote(rest, at));
  return out;
}

function unquote(s: string, at: number) {
  return s.length >= 2 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0] ? { at: at + 1, text: s.slice(1, -1) } : { at, text: s };
}

/**
 * Where a full-YAML search (grep syntax: its positive terms) hits in an
 * object's YAML, line by line; managedFields and the last-applied
 * configuration are skipped, as the search doesn't match them.
 */
export function findHits(text: string, query: string): FindHit[] {
  const terms = parseGrep(query).filter((t) => !t.not);
  if (!terms.length) return [];
  const hits: FindHit[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (excluded.test(line)) {
      // and the block below it
      const indent = indentOf(line);
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === "" || indentOf(lines[i + 1]!) > indent)) i++;
      continue;
    }
    const cells = cellsOf(line);
    grepRanges(cells.map((c) => c.text), terms).forEach((ranges, c) => {
      for (const [s, e] of ranges) hits.push({ line: i, start: cells[c]!.at + s, end: cells[c]!.at + e });
    });
  }
  return hits;
}

/** The hit after (or before) a position, wrapping around; undefined without hits. */
export function nextHit(hits: FindHit[], line: number, col: number, dir: 1 | -1): FindHit | undefined {
  if (!hits.length) return undefined;
  if (dir > 0) return hits.find((h) => h.line > line || (h.line === line && h.start > col)) ?? hits[0];
  return hits.findLast((h) => h.line < line || (h.line === line && h.start < col)) ?? hits[hits.length - 1];
}
