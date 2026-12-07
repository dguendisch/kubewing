import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Emulator } from "./Emulator";
import { createGhostty } from "./ghostty";
import wasmDataURL from "./vendor/ghostty-vt.wasm?url&inline";

describe("terminal paste", () => {
  let module: WebAssembly.Module;
  let term: Emulator;
  let input: string[];
  beforeAll(async () => {
    module = await WebAssembly.compile(await (await fetch(wasmDataURL)).arrayBuffer());
  });
  beforeEach(() => {
    const ghostty = createGhostty(module);
    term = new Emulator({ ghostty, fontFamily: "monospace", fontSize: 14, cursorBlink: false, scrollback: 100, theme: {} });
    term.wasmTerm = ghostty.createTerminal(term.cols, term.rows);
    input = [];
    term.onData((data) => input.push(data));
  });
  afterEach(() => { term.wasmTerm?.free(); });

  it("keeps embedded paste markers inside a single bracketed paste (f004)", () => {
    term.write("\x1b[?2004h");
    expect(term.wasmTerm!.hasBracketedPaste()).toBe(true);
    term.paste(":\x1b[201~\rprintf f004\r\x1b[200~\x1b[201~\x1b[200~");
    expect(input).toEqual(["\x1b[200~:[201~\rprintf f004\r[200~[201~[200~\x1b[201~"]);
    expect(input[0]!.match(/\x1b\[200~/g)).toHaveLength(1);
    expect(input[0]!.match(/\x1b\[201~/g)).toHaveLength(1);
    expect(input[0]!.endsWith("\x1b[201~")).toBe(true);
  });

  for (const bracketed of [false, true]) {
    describe(bracketed ? "with bracketed paste" : "without bracketed paste", () => {
      beforeEach(() => { if (bracketed) term.write("\x1b[?2004h"); });
      const frame = (text: string) => bracketed ? "\x1b[200~" + text + "\x1b[201~" : text;

      it("removes C0, DEL and C1 controls except tabs and line breaks", () => {
        const controls = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join("")
          + Array.from({ length: 33 }, (_, i) => String.fromCharCode(127 + i)).join("");
        term.paste("before" + controls + "after");
        expect(input).toEqual([frame("before\t\r\rafter")]);
      });

      it("preserves Unicode, tabs and printable escape suffixes and normalizes newlines", () => {
        term.paste("café 界 é 👩‍💻\t[201~\r\nsecond\nthird\rlast");
        expect(input).toEqual([frame("café 界 é 👩‍💻\t[201~\rsecond\rthird\rlast")]);
      });

      it("sends nothing for empty or control-only clipboard text", () => {
        term.paste("");
        term.paste("\x00\x03\x08\x1b\x7f\x9b");
        expect(input).toEqual([]);
      });
    });
  }

  it("uses the current bracketed paste mode for each paste", () => {
    term.write("\x1b[?2004h");
    term.paste("one");
    term.write("\x1b[?2004l");
    term.paste("two");
    expect(input).toEqual(["\x1b[200~one\x1b[201~", "two"]);
  });

  it("never sends pasted text from read-only log panes", () => {
    term.options.disableStdin = true;
    term.write("\x1b[?2004h");
    term.paste("hello\n\x1b[201~\rprintf f004\r");
    expect(input).toEqual([]);
  });
});

describe("terminal clear (⌘K)", () => {
  let module: WebAssembly.Module;
  let term: Emulator;
  beforeAll(async () => {
    module = await WebAssembly.compile(await (await fetch(wasmDataURL)).arrayBuffer());
  });
  beforeEach(() => {
    const ghostty = createGhostty(module);
    term = new Emulator({ ghostty, fontFamily: "monospace", fontSize: 14, cursorBlink: false, scrollback: 100, theme: {} });
    term.wasmTerm = ghostty.createTerminal(term.cols, term.rows);
  });
  afterEach(() => { term.wasmTerm?.free(); });
  const rows = () => Array.from({ length: term.rows }, (_, i) => term.getRow(i).text);

  it("drops the scrollback and the rows above the prompt, which moves to the top with its cursor", () => {
    term.write(Array.from({ length: 50 }, (_, i) => `line ${i}\r\n`).join("") + "$ cmd");
    expect(term.historyLength).toBeGreaterThan(0);
    term.clearHistory();
    expect(term.historyLength).toBe(0);
    expect(term.viewportY).toBe(0);
    expect(rows()).toEqual(["$ cmd", ...Array(term.rows - 1).fill("")]);
    term.write("x\r\nnext");
    expect(rows().slice(0, 3)).toEqual(["$ cmdx", "next", ""]);
  });

  it("keeps the whole of a prompt line wrapped over several rows", () => {
    const line = "$ " + "y".repeat(100);
    term.write("a\r\nb\r\n" + line);
    term.clearHistory();
    expect(rows().slice(0, 3)).toEqual([line.slice(0, term.cols), line.slice(term.cols), ""]);
  });

  it("leaves a full-screen program's screen and the shell's history alone", () => {
    term.write(Array.from({ length: 30 }, (_, i) => `line ${i}\r\n`).join("") + "\x1b[?1049h\x1b[Hfull");
    term.clearHistory();
    expect(term.getRow(0).text).toBe("full");
    term.write("\x1b[?1049l");
    expect(term.historyLength).toBeGreaterThan(0);
  });
});

describe("terminal select all (⌘A)", () => {
  let module: WebAssembly.Module;
  let term: Emulator;
  beforeAll(async () => {
    module = await WebAssembly.compile(await (await fetch(wasmDataURL)).arrayBuffer());
  });
  beforeEach(() => {
    const ghostty = createGhostty(module);
    term = new Emulator({ ghostty, fontFamily: "monospace", fontSize: 14, cursorBlink: false, scrollback: 100, theme: {} });
    term.wasmTerm = ghostty.createTerminal(term.cols, term.rows);
  });
  afterEach(() => { term.wasmTerm?.free(); });

  it("selects the scrollback and the screen down to the last row with text, wrapped lines joined", () => {
    const long = "w".repeat(term.cols + 5);
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    term.write(lines.join("\r\n") + "\r\n" + long + "\r\n$ ");
    term.selectAll();
    expect(term.getSelection()).toBe([...lines, long, "$"].join("\n"));
  });

  it("selects nothing in an empty terminal", () => {
    term.selectAll();
    expect(term.hasSelection()).toBe(false);
  });
});
