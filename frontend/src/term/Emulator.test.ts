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
