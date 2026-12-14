import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ghostty, GhosttyTerminal } from "ghostty-web";
import { Emulator, readRow, scrollbackBytes, type Highlight, type TextRow } from "./Emulator";
import { Search, searchRows } from "./Search";
import { createGhostty } from "./ghostty";
import wasmDataURL from "./vendor/ghostty-vt.wasm?url&inline";

const row = (text: string): TextRow => ({ text, columns: Array.from({ length: text.length + 1 }, (_, i) => i), wrapped: false });

describe("terminal find", () => {
  it("treats metacharacters literally unless regex is on, and applies case and word options", () => {
    const lines = [row("a.b A.B aXb"), row("foo foobar café cafétéria")];
    expect(searchRows(lines, "a.b", {})).toHaveLength(2);
    expect(searchRows(lines, "a.b", { caseSensitive: true })).toHaveLength(1);
    expect(searchRows(lines, "a.b", { regex: true })).toHaveLength(3);
    expect(searchRows(lines, "foo", { wholeWord: true })).toHaveLength(1);
    expect(searchRows(lines, "café", { wholeWord: true })).toHaveLength(1);
    expect(searchRows(lines, "[", { regex: true })).toEqual([]);
    expect(searchRows(lines, "^", { regex: true })).toEqual([]);
  });

  it("treats backslashes literally unless regex is on", () => {
    const lines = [row('{"msg":"a \\"error\\" at C:\\temp"} a5')];
    expect(searchRows(lines, '\\"error', {})).toHaveLength(1);
    expect(searchRows(lines, "C:\\temp", {})).toHaveLength(1);
    expect(searchRows(lines, "a\\d", {})).toEqual([]);
    expect(searchRows(lines, "a\\d", { regex: true })).toHaveLength(1);
    expect(searchRows(lines, "temp\\", {})).toEqual([]);
  });

  it("finds across soft wraps, keeps hard line boundaries and bounds highlight work", () => {
    const lines = [{ ...row("hello"), wrapped: true }, row("world"), row("hello"), row("world")];
    expect(searchRows(lines, "lowo", {})).toEqual([{ start: { row: 0, col: 3 }, end: { row: 1, col: 2 } }]);
    expect(searchRows([row("x".repeat(10000))], "x", {})).toHaveLength(2000);
  });
});

describe("bundled Ghostty parser", () => {
  let module: WebAssembly.Module;
  let ghostty: Ghostty;
  beforeAll(async () => {
    module = await WebAssembly.compile(await (await fetch(wasmDataURL)).arrayBuffer());
  });
  beforeEach(() => { ghostty = createGhostty(module); });
  const rows = (term: GhosttyTerminal) => Array.from({ length: (term.isAlternateScreen() ? 0 : term.getScrollbackLength()) + term.rows }, (_, i) => readRow(term, i));

  it("finds a soft-wrapped line on screen, across the history boundary and in scrollback after reflow", () => {
    const term = ghostty.createTerminal(12, 4, { scrollbackLimit: scrollbackBytes(100, 12) });
    try {
      term.write("abcdefghijklmno\r\nRIGHT\r\nEDGE");
      const check = () => {
        expect(searchRows(rows(term), "^abcdefghijklmno$", { regex: true })).toHaveLength(1);
        expect(searchRows(rows(term), "klmn", {})).toHaveLength(1);
        expect(searchRows(rows(term), "noRIGHT", {})).toEqual([]);
        expect(searchRows(rows(term), "RIGHTEDGE", {})).toEqual([]);
      };
      check();
      term.write("\r\n");
      expect(term.getScrollbackLength()).toBe(1);
      check();
      term.write("\r\n".repeat(10));
      check();
      for (const cols of [7, 24, 9, 12]) {
        term.resize(cols, 4);
        check();
      }
    } finally { term.free(); }
  });

  it("preserves spaces at wraps and skips wide-character spacers without joining hard breaks", () => {
    const term = ghostty.createTerminal(6, 4, { scrollbackLimit: scrollbackBytes(100, 6) });
    try {
      term.write("hello world\r\nabcde界 é👩‍💻x\r\n123456\r\nabcdef\r\n");
      for (const cols of [6, 9, 20, 6]) {
        term.resize(cols, 4);
        expect(searchRows(rows(term), "^hello world$", { regex: true })).toHaveLength(1);
        expect(searchRows(rows(term), "^abcde界 é👩‍💻x$", { regex: true })).toHaveLength(1);
        expect(searchRows(rows(term), "123456abcdef", {})).toEqual([]);
      }
    } finally { term.free(); }
  });

  it("keeps wrap flags aligned through history eviction, alternate screens and clearing", () => {
    const term = ghostty.createTerminal(8, 4, { scrollbackLimit: 100 });
    try {
      term.write(Array.from({ length: 8000 }, (_, i) => "entry" + String(i).padStart(4, "0") + "-tail\r\n").join(""));
      expect(term.getScrollbackLength()).toBeGreaterThan(0);
      expect(searchRows(rows(term), "entry0000-tail", {})).toEqual([]);
      expect(searchRows(rows(term), "entry7999-tail", {})).toHaveLength(1);
      expect(searchRows(rows(term), "tailentry", {})).toEqual([]);
      expect(term.isRowWrapped(-term.getScrollbackLength() - 1)).toBe(false);
      expect(term.isRowWrapped(term.rows)).toBe(false);
      term.write("\x1b[?1049h\x1b[Halternate-line");
      expect(searchRows(rows(term), "^alternate-line$", { regex: true })).toHaveLength(1);
      expect(searchRows(rows(term), "entry7999-tail", {})).toEqual([]);
      term.write("\x1b[?1049l");
      expect(searchRows(rows(term), "entry7999-tail", {})).toHaveLength(1);
      term.write("\x1b[3J\x1b[2J\x1b[Hfresh-line");
      expect(term.getScrollbackLength()).toBe(0);
      expect(searchRows(rows(term), "entry7999-tail", {})).toEqual([]);
      expect(searchRows(rows(term), "^fresh-line$", { regex: true })).toHaveLength(1);
    } finally { term.free(); }
  });

  it("finds a long Unicode log line retained across several screen rows", () => {
    const text = "wrapped log message " + "with spaces 界 é ".repeat(30) + "connection-refused";
    for (const cols of [80, 120, 160, 177, 180]) {
      const term = createGhostty(module).createTerminal(cols, 20, { scrollbackLimit: scrollbackBytes(1000, cols) });
      try {
        term.write(text + "\r\nhard boundary\r\n" + "filler\r\n".repeat(200));
        expect(searchRows(rows(term), text, {}), "columns: " + cols).toHaveLength(1);
      } finally { term.free(); }
    }
  });

  it("converts the configured line retention to the parser's byte budget", () => {
    const term = ghostty.createTerminal(180, 10, { scrollbackLimit: scrollbackBytes(2000, 180) });
    try {
      term.write(Array.from({ length: 1200 }, (_, i) => "line " + i + "\r\n").join(""));
      expect(term.getScrollbackLength()).toBeGreaterThan(1100);
      expect(readRow(term, 0).text).toBe("line 0");
    } finally { term.free(); }
  });

  it("keeps split UTF-8, graphemes, wide cells and spaces for search and copy", () => {
    const term = ghostty.createTerminal(30, 4);
    try {
      const bytes = new TextEncoder().encode("a 界 é 👩‍💻 end");
      for (const byte of bytes) term.write(new Uint8Array([byte]));
      const line = readRow(term, 0);
      expect(line.text).toBe("a 界 é 👩‍💻 end");
      expect(searchRows([line], "界 é", {})).toEqual([{ start: { row: 0, col: 2 }, end: { row: 0, col: 6 } }]);
      term.write("\r\n".repeat(5));
      expect(readRow(term, 0).text).toBe(line.text);
    } finally { term.free(); }
  });

  it("handles alternate screens, bracketed paste, mouse modes, responses and clearing history", () => {
    const term = ghostty.createTerminal(20, 3, { scrollbackLimit: 100 });
    try {
      term.write("normal\r\n1\r\n2\r\n3\r\n");
      expect(term.getScrollbackLength()).toBeGreaterThan(0);
      term.write("\x1b[?1049h\x1b[H\x1b[?2004h\x1b[?1000h\x1b[?1006hALT");
      expect(term.isAlternateScreen()).toBe(true);
      expect(readRow(term, 0).text).toBe("ALT");
      expect(term.hasBracketedPaste()).toBe(true);
      expect(term.hasMouseTracking()).toBe(true);
      term.write("\x1b[6n");
      expect(term.readResponse()).toBe("\x1b[1;4R");
      term.write("\x1b[?1049l");
      expect(readRow(term, 0).text).toBe("normal");
      term.write("\x1b[3J\x1b[2J\x1b[H");
      expect(term.getScrollbackLength()).toBe(0);
      expect(readRow(term, 0).text).toBe("");
    } finally { term.free(); }
  });

  describe("rescanning an emulator's history", () => {
    let term: Emulator;
    let search: Search;
    let shown: Highlight[];
    beforeEach(() => {
      term = new Emulator({ ghostty, fontFamily: "monospace", fontSize: 14, cursorBlink: false, scrollback: 100, theme: {} });
      term.wasmTerm = ghostty.createTerminal(term.cols, term.rows);
      vi.spyOn(term, "setHighlights").mockImplementation((m) => { shown = m.map(({ start, end }) => ({ start, end })); });
      search = new Search(term);
    });
    afterEach(() => { search.dispose(); term.wasmTerm?.free(); });
    const lines = (from: number, n: number, word = "entry") => Array.from({ length: n }, (_, i) => `${word} ${from + i}\r\n`).join("");
    const fresh = (query: string) => searchRows(Array.from({ length: term.length }, (_, i) => term.getRow(i)), query, {});
    const find = (query: string) => { search.findNext(query, { incremental: true }); return shown; };

    it("reads only new and screen rows again, and finds what a full scan finds", () => {
      term.write(lines(0, 300));
      expect(find("entry 2")).toEqual(fresh("entry 2"));
      term.write(lines(300, 5));
      const reads = vi.spyOn(term, "getRow");
      expect(find("entry 2")).toEqual(fresh("entry 2"));
      // the new rows, the screen and the spot checks, not the 100 rows of history
      expect(reads.mock.calls.length - term.length).toBeLessThan(60);
    });

    it("notices the history rewritten behind its counters: ⌘K and a program's ED 3", () => {
      term.write(lines(0, 300));
      find("entry");
      term.clearHistory();
      term.write(lines(0, 200, "other"));
      expect(find("other 1")).toEqual(fresh("other 1"));
      term.write("\x1b[3J" + lines(0, 200, "third"));
      expect(find("third 1")).toEqual(fresh("third 1"));
      expect(find("other")).toEqual([]);
    });

    it("follows the parser pruning its own history", () => {
      term.wasmTerm!.free();
      term.wasmTerm = ghostty.createTerminal(term.cols, term.rows, { scrollbackLimit: 100 });
      for (let i = 0; i < 40; i++) {
        term.write(lines(i * 37, 37));
        expect(find("entry 1")).toEqual(fresh("entry 1"));
      }
    });
  });
});
