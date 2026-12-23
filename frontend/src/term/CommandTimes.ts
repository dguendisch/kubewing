import { readRow, type Emulator } from "./Emulator";

interface Mark {
  /** When ⏎ was pressed (ms since the epoch); the last one for a command of several lines. */
  time: number;
  /** The first row of the command's line, counted from the parser's oldest history row. */
  row: number;
  /** That row's text, to recognize it again; until settled, only up to the cursor. */
  text: string;
  /** The cursor has left the line, so its text is final (echo arrived, prompt redrawn). */
  settled: boolean;
  /** Lines (soft wraps joined) from the mark before this one: unlike rows, resizing doesn't change it. */
  gap: number;
  /** The prompt before the command, if seen as the first key was typed. */
  prompt?: string;
  /** The prompt's right side. */
  right?: string;
  /** How long it ran (ms) and its exit code, if the shell says so. */
  duration?: number;
  code?: number;
}

/** Marks compared (or tried) to tell how far the history moved, and how far off the estimate it's looked for. */
const VOTES = 5, REACH = 1000;
/** Lines a mark may be off after a resize. */
const NEAR = 4;
/** Shells inside shells followed at most. */
const DEPTH = 20;

/**
 * When the commands in a shell were run, and the rows they're on now. ⏎ marks
 * the cursor's line; rows then move without the parser saying so: it prunes its
 * oldest history pages, a program clears the screen or the history, a resize
 * wraps lines anew. Each mark keeps its row's text, so a move is noticed and
 * followed; a mark whose line isn't found again goes: no time beats a wrong one.
 */
export class CommandTimes {
  private marks: Mark[] = [];
  /** History rows of the normal screen after the last write or resize (a full-screen program hides them). */
  private history = 0;
  /** The width changed: rows are to be found again, once needed. */
  private stale = false;
  /** Lines from the newest mark to the cursor's before that; unknown if a full-screen program was on. */
  private distance?: number;
  private changed = false;
  /** Texts of marks a resize lost: their lines may still be there, to be mistaken for another run of the command. */
  private lost = new Set<string>();
  /**
   * The newest marks on lines right below each other, until the shell says a
   * command starts or ended: once one starts, they're its lines, entered at
   * continuation prompts. end: lines from the last mark to the last ⏎ (an empty one has no mark).
   */
  private fresh?: { marks: Mark[]; end: number };
  /** The prompt's row as the first key was typed there, with what's before and right of it. */
  private draft?: { row: number; prompt: string; right?: string };
  /** Commands started and not ended, a shell's inside another (ssh, exec) after its own; without a mark, the ⏎ wasn't seen. */
  private running: { started: number; aid?: string; mark?: Mark }[] = [];
  constructor(private terminal: Emulator) {}

  get size() { return this.marks.length; }
  private get term() { return this.terminal.wasmTerm!; }
  private get cursor() { return this.history + this.term.getCursor().y; }
  private wrapped(row: number) { return this.term.isRowWrapped(row - this.history); }
  /** Text reaches the row's last column (or leaves one for a wide character): else a wrap flag there is a leftover of overwritten text. */
  private full(row: number) { return !!this.term.getLine(row - this.history)?.slice(-2).some((c) => c.codepoint); }
  private text(row: number) { return readRow(this.term, row).text; }
  private inRange(row: number) { return row >= 0 && row < this.history + this.terminal.rows; }
  private holds(m: Mark, shift = 0) { return this.inRange(m.row - shift) && this.text(m.row - shift) === m.text; }
  /** Lines starting after row from, up to and including row to. */
  private lines(from: number, to: number) {
    let n = 0;
    for (let row = to; row > from; row--) if (!this.wrapped(row)) n++;
    return n;
  }
  private keep(ok: (m: Mark) => boolean) {
    let gap = 0;
    this.marks = this.marks.filter((m) => {
      m.gap += gap;
      const good = ok(m);
      gap = good ? 0 : m.gap;
      return good;
    });
  }

  /** The first key typed at a prompt: a command of several lines (pasted, or from the shell's history) starts here. */
  typing() {
    this.draft = undefined;
    if (this.term.isAlternateScreen()) return;
    this.before();
    const row = this.lineStart(), prompt = this.beforeCursor(row);
    if (prompt) this.draft = { row, prompt, right: this.rightPrompt() };
  }

  /** ⌃C: the lines entered so far aren't part of the next command. */
  cancelled() { this.fresh = this.draft = undefined; }

  /** ⏎ at the cursor's line; empty: nothing was typed. Full-screen programs have no command lines. */
  mark(time: number, empty = false) {
    const draft = this.draft;
    this.draft = undefined;
    if (this.term.isAlternateScreen()) return void (this.fresh = undefined);
    this.before();
    const line = this.lineStart(), fresh = this.fresh;
    if (empty) {
      const last = fresh?.marks.at(-1);
      if (last && this.marks.at(-1) === last && this.lines(last.row, line) === fresh!.end + 1) fresh!.end++;
      return;
    }
    if (this.marks.at(-1)?.settled === false) this.marks.pop(); // its line never ended: cleared, or typed ahead
    const hidden = this.history - this.terminal.historyLength;
    this.keep((m) => m.row >= hidden);
    const last = this.marks.at(-1);
    // the row may have moved or been rewritten since: then it's only the cursor's line
    const from = draft && draft.row <= line && draft.row > (last?.row ?? -1) && this.text(draft.row).startsWith(draft.prompt) ? draft : undefined;
    const row = from?.row ?? line, text = this.beforeCursor(row);
    this.fresh = undefined;
    if (!text) return; // no prompt: typed ahead while a command runs, whose output comes here
    const m: Mark = { time, row, text, settled: false, gap: this.gap(row), prompt: from?.prompt, right: from ? from.right : this.rightPrompt() };
    const end = this.lines(row, line);
    this.marks.push(m);
    this.changed = true;
    const goesOn = !!last && fresh?.marks.at(-1) === last && m.gap === fresh.end + 1;
    this.fresh = { marks: goesOn ? [...fresh.marks, m] : [m], end };
    // a shell that doesn't say when a command starts: its continuation prompt tells, of the line above only
    if (goesOn && text.startsWith(">") && !last.text.startsWith(">")) {
      this.fresh.marks = [last, m];
      this.join();
      this.fresh = { marks: [last], end: m.gap + end };
    }
  }

  /** The fresh marks as one, on the command's first line. */
  private join(): Mark | undefined {
    const [first, ...rest] = this.fresh?.marks ?? [];
    if (!first || !rest.length) return first;
    const at = this.marks.indexOf(first);
    if (at < 0 || rest.some((m, i) => this.marks[at + 1 + i] !== m)) return rest.at(-1);
    first.time = rest.at(-1)!.time;
    this.marks.length = at + 1;
    this.changed = true;
    return first;
  }

  /** The shell starts the command (OSC 133 C). */
  started(time: number, aid?: string) {
    const same = aid === undefined ? -1 : this.running.findIndex((r) => r.aid === aid);
    if (same >= 0) {
      // bash runs lines pasted together one by one, without a prompt between: one command, for one ⏎
      this.running.length = same + 1;
      if (!this.fresh) return;
      this.running.length = same; // the last one ended without a word (exec into another program)
    }
    if (this.running.length === DEPTH) this.running.shift();
    this.running.push({ started: time, aid, mark: this.join() });
    this.fresh = this.draft = undefined;
  }

  /** The shell's command ended (OSC 133 D). bash says so at every prompt: without a start it means nothing. */
  ended(time: number, aid?: string, code?: number) {
    this.fresh = this.draft = undefined; // typed ahead: the start of it can't be told from another's
    const at = this.running.findLastIndex((r) => r.aid === aid);
    if (at < 0) return;
    const { started, mark } = this.running[at]!;
    this.running.length = at; // with those of a shell inside it that was cut off
    if (mark) Object.assign(mark, { duration: time - started, code });
  }

  /** The first row of the cursor's line. */
  private lineStart() {
    let row = this.cursor;
    // within the screen: after ⌃L its top row still counts as the continuation of the row above
    while (row > this.history && this.wrapped(row) && this.full(row - 1)) row--;
    return row;
  }
  /** The text of the cursor's line up to the cursor, or of its first row if it's further down. */
  private beforeCursor(row: number) {
    const { text, columns } = readRow(this.term, row);
    if (this.cursor > row) return text;
    const x = this.term.getCursor().x, end = columns.findIndex((c) => c >= x);
    return (end < 0 ? text : text.slice(0, end)).trimEnd();
  }
  /** Text after the cursor, apart from the command. */
  private rightPrompt() {
    const { text, columns } = readRow(this.term, this.cursor), x = this.term.getCursor().x, at = columns.findIndex((c) => c >= x);
    return at < 0 ? undefined : /^ {2,}(\S.*)$/.exec(text.slice(at).trimEnd())?.[1];
  }
  /** A row's text without the prompt's right side. */
  private line(text: string, { right }: Mark) { return (right && text.endsWith(right) ? text.slice(0, -right.length) : text).trimEnd(); }
  private gap(row: number, before = this.marks.at(-1)) { return before ? this.lines(before.row, row) : 0; }

  /** ⌘K: every command above the prompt is gone. */
  clear() { this.marks = []; this.fresh = this.draft = undefined; this.lost.clear(); this.stale = false; this.measure(); }

  /** Before output: rows not found again since a resize are needed as they were then. */
  before() { if (this.stale && !this.term.isAlternateScreen()) this.locate(); }

  /** After output: follow what moved, drop what was erased. */
  after(data: string | Uint8Array) {
    if (this.term.isAlternateScreen()) return;
    const was = this.history;
    this.measure();
    if (!this.marks.length) return;
    this.changed = true;
    if (this.stale) this.locate(); // resized under a full-screen program that has ended now
    const newest = this.marks.findLast((m) => m.settled);
    if (newest && !this.holds(newest)) this.follow(was, data);
    this.settle();
  }
  private measure() { if (!this.term.isAlternateScreen()) this.history = this.term.getScrollbackLength(); }

  private follow(was: number, data: string | Uint8Array) {
    let newlines = 0;
    for (let i = 0; i < data.length; i++) if (data[i] === 10 || data[i] === "\n") newlines++;
    // what's missing of the rows this output should have added: exact unless lines wrapped
    const missing = was - this.history + newlines;
    if (missing > this.terminal.rows) {
      const settled = this.marks.filter((m) => m.settled), votes = settled.slice(-VOTES).reverse();
      const fits = (shift: number) => shift > 0 && this.inRange(votes[0]!.row - shift) && votes.every((m) => m.row < shift || this.holds(m, shift));
      for (let i = 0; i <= REACH; i++) {
        const shift = fits(missing + i) ? missing + i : fits(missing - i) ? missing - i : 0;
        if (!shift) continue;
        for (const m of this.marks) m.row -= shift;
        return this.keep((m) => m.row >= 0);
      }
      return this.keep((m) => !m.settled);
    }
    // the screen was rewritten, or a short history cleared; rows further up are as they were
    const from = Math.min(was, this.history);
    this.keep((m) => !m.settled || m.row < from || this.holds(m));
  }

  /** The newest command's line is final once the cursor is below it. */
  private settle() {
    const m = this.marks.at(-1);
    if (!m || m.settled || this.cursor === m.row) return;
    if (this.cursor > m.row) {
      // a prompt that shrinks as the command runs moves its line up, and changes what's before the command
      const tail = m.text.slice(-4);
      for (let row = m.row; row >= Math.max(0, m.row - 3); row--) {
        const text = this.text(row);
        if (!text.startsWith(m.text) && !text.endsWith(tail)) continue;
        if (m.prompt !== undefined && this.line(text, m) === m.prompt) break; // nothing on it: an arrow key, or all deleted again
        return void Object.assign(m, { row, text, settled: true, gap: this.gap(row, this.marks.at(-2)) });
      }
    }
    this.marks.pop(); // or the screen was cleared
  }

  /** Before the width changes. */
  resizing() {
    this.draft = undefined;
    if (!this.marks.length || this.stale) return;
    this.stale = true;
    this.distance = this.term.isAlternateScreen() ? undefined : this.lines(this.marks.at(-1)!.row - 1, this.cursor);
  }
  resized() { this.measure(); this.changed = true; }

  /**
   * Up from the cursor's line, which a resize keeps, to each mark's by the
   * lines between them. The count can be a few off (wrap flags left over from
   * overwritten text go with the resize): then the one line near it that has
   * the mark's text is it, unless the same command was run more than once.
   */
  private locate() {
    this.stale = false;
    const cursor = this.cursor, rows: number[] = []; // where the lines start, from the cursor's up
    let next = cursor;
    const line = (n: number) => {
      while (rows.length <= n && next >= 0) { if (!this.wrapped(next)) rows.push(next); next--; }
      return rows[n];
    };
    const same = (m: Mark, n: number) => {
      const row = n < 0 ? undefined : line(n);
      if (row === undefined || !m.text) return false;
      const text = this.text(row);
      return !!text && (text.startsWith(m.text) || (m.text.startsWith(text) && this.wrapped(row + 1)));
    };
    const found: Mark[] = [];
    const times = new Map<string, number>();
    for (const m of this.marks) times.set(m.text, (times.get(m.text) ?? 0) + 1);
    const once = (m: Mark) => times.get(m.text) === 1 && !this.lost.has(m.text);
    // sure: the count was right at the mark before
    let last = -1, sure = true, at = this.distance === undefined ? undefined : this.distance - 1;
    for (const [i, m] of this.marks.reverse().entries()) {
      if (at === undefined) {
        // resized under a full-screen program: the first line with the newest's text, or if that's gone, one of the next
        if (i < VOTES && (!i || once(m))) for (let n = 0; line(n) !== undefined; n++) if (same(m, n)) { at = n; break; }
        if (at === undefined) continue;
      } else if (!sure || !same(m, at)) {
        const near = !once(m) ? [] : Array.from({ length: 2 * NEAR + 1 }, (_, k) => at! - NEAR + k).filter((n) => n > last && same(m, n));
        sure = near.length === 1;
        if (!sure) { at += m.gap; continue; }
        at = near[0]!;
      }
      const row = line(at)!, text = this.text(row), newer = found.at(-1), gap = m.gap;
      if (newer) newer.gap = at - last;
      found.push(Object.assign(m, { row, text: m.settled || text.length < m.text.length ? text : m.text }));
      last = at;
      at += gap;
    }
    if (this.lost.size > 1000) this.lost.clear();
    const kept = new Set(found.map((m) => m.time));
    for (const m of this.marks) if (!kept.has(m.time)) this.lost.add(m.text);
    this.marks = found.reverse();
  }

  /**
   * The commands on the rows from..to (counted as in Mark.row), each checked to
   * be still there; end: the column after the row's text, right: the one its prompt's right side is at.
   */
  visible(from: number, to: number): (Pick<Mark, "row" | "time" | "duration" | "code"> & { end: number; right?: number })[] {
    if (this.term.isAlternateScreen()) return [];
    this.before();
    const shown = (m: Mark) => m.row >= from && m.row <= to;
    if (this.changed) this.keep((m) => !m.settled || !shown(m) || this.holds(m));
    this.changed = false;
    return this.marks.filter((m) => shown(m) && (m.settled || this.text(m.row).startsWith(m.text))).map((m) => {
      const { text, columns } = readRow(this.term, m.row), all = text.trimEnd(), line = this.line(all, m);
      const { row, time, duration, code } = m;
      return { row, time, duration, code, end: columns[line.length]!, right: line === all ? undefined : columns[all.length - m.right!.length] };
    });
  }
}

/** 0.4s, 12.3s, 3m 05s, 2h 07m. */
export function commandDuration(ms: number): string {
  const tenths = Math.round(Math.max(0, ms) / 100);
  if (tenths < 600) return (tenths / 10).toFixed(1) + "s";
  const s = Math.round(tenths / 10);
  return s < 3600 ? `${Math.floor(s / 60)}m ${two(s % 60)}s` : `${Math.floor(s / 3600)}h ${two(Math.floor((s % 3600) / 60))}m`;
}

const two = (n: number) => String(n).padStart(2, "0");
/** 14:03:27 today, else with its date: 2026-12-22 14:03:27. */
export function commandTime(time: number, now = Date.now()): string {
  const d = new Date(time);
  const clock = [d.getHours(), d.getMinutes(), d.getSeconds()].map(two).join(":");
  return d.toDateString() === new Date(now).toDateString() ? clock : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock}`;
}
