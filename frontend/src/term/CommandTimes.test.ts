import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { commandDuration, commandTime } from "./CommandTimes";
import { Emulator } from "./Emulator";
import { createGhostty } from "./ghostty";
import wasmDataURL from "./vendor/ghostty-vt.wasm?url&inline";

describe("command times", () => {
  let module: WebAssembly.Module;
  let term: Emulator;
  let native: number;
  beforeAll(async () => {
    module = await WebAssembly.compile(await (await fetch(wasmDataURL)).arrayBuffer());
  });
  const open = (scrollback = 1000, bytes?: number) => {
    const ghostty = createGhostty(module);
    term = new Emulator({ ghostty, fontFamily: "monospace", fontSize: 14, cursorBlink: false, scrollback, theme: {} });
    term.wasmTerm = ghostty.createTerminal(term.cols, term.rows, { scrollbackLimit: bytes ?? 10_000_000 });
    native = 0;
  };
  beforeEach(() => open());
  afterEach(() => { term.wasmTerm?.free(); });

  const lines = (n: number, text = "output") => Array.from({ length: n }, (_, i) => `${text} ${i}\r\n`).join("");
  /** Types a command at a prompt and runs it: the time is the number given. */
  const run = (time: number, command: string, output = "") => {
    term.write("$ " + command);
    term.commands.mark(time);
    term.write("\r\n" + output);
  };
  const resize = (cols: number, rows = term.rows) => {
    if (cols !== term.cols) term.commands.resizing();
    term.cols = cols; term.rows = rows;
    term.wasmTerm!.resize(cols, rows);
    term.commands.resized();
  };
  /** Every time with the text of its line, wrapped rows joined. */
  const shown = () => {
    native = term.wasmTerm!.getScrollbackLength();
    const hidden = native - term.historyLength;
    return term.commands.visible(0, native + term.rows).map(({ row, time }) => {
      let text = "", at = row - hidden, r;
      do { r = term.getRow(at++); text += r.text; } while (r.wrapped);
      return [time, text];
    });
  };

  it("stay with their lines as output scrolls them into the history", () => {
    run(1, "ls", lines(5));
    run(2, "seq", lines(60));
    run(3, "date", "today\r\n");
    expect(shown()).toEqual([[1, "$ ls"], [2, "$ seq"], [3, "$ date"]]);
  });

  it("are there while the command runs, also before its echo arrives", () => {
    term.write("$ ");
    term.commands.mark(1);
    expect(shown()).toEqual([[1, "$"]]);
    term.write("sleep 9");
    term.write("\r\n");
    expect(shown()).toEqual([[1, "$ sleep 9"]]);
  });

  it("follow resizing, narrower and wider, with wrapped commands and output", () => {
    const long = "echo " + "word ".repeat(30) + "end";
    run(1, "ls", lines(40, "x".repeat(100)));
    run(2, long, lines(3));
    run(3, "date", lines(30, "y".repeat(70)));
    term.write("$ dat"); // like the last command's start
    const all = [[1, "$ ls"], [2, "$ " + long], [3, "$ date"]];
    for (const cols of [40, 23, 61, 200, 80]) {
      resize(cols);
      expect(shown(), `${cols} columns`).toEqual(all);
    }
    // several steps of a drag before anything is drawn or written
    for (const cols of [70, 50, 30]) resize(cols);
    term.write("e\r\nmore\r\n");
    expect(shown()).toEqual(all);
    resize(30, 10);
    resize(30, 40);
    expect(shown()).toEqual(all);
  });

  it("follow a resize while the command still runs, and one under a full-screen program", () => {
    run(1, "ls", lines(40, "x".repeat(100)));
    term.write("$ make a rather long target");
    term.commands.mark(2);
    resize(20);
    term.write("\r\n\nbuilding\r\n"); // the parser leaves the cursor on the wrapped line's first row
    expect(shown()).toEqual([[1, "$ ls"], [2, "$ make a rather long target"]]);
    run(3, "vim file", "\x1b[?1049h\x1b[Hediting");
    expect(shown()).toEqual([]);
    term.commands.mark(4); // ⏎ in vim
    resize(90);
    term.write("\x1b[?1049l$ ");
    expect(shown()).toEqual([[1, "$ ls"], [2, "$ make a rather long target"], [3, "$ vim file"]]);
  });

  it("stay on their own lines after ⌃L, whose top row the parser takes for the row above going on", () => {
    run(1, "first", lines(10));
    run(2, "wide", "x".repeat(300) + "\r\n" + ("y".repeat(200) + "\r\n").repeat(20));
    term.write("$ ");
    while (!term.wasmTerm!.isRowWrapped(0)) term.write("\r\n$ ");
    term.write("\x1b[H\x1b[2J");
    run(3, "date", "today\r\n");
    expect(shown().at(-1)).toEqual([3, "$ date"]);
    term.write("$ ");
    resize(110);
    expect(shown().map(([time, text]) => [time, text])).toEqual(expect.arrayContaining([[1, "$ first"], [2, "$ wide"]]));
  });

  it("don't go to output that comes where a command was typed ahead", () => {
    run(1, "seq", lines(3));
    term.commands.mark(2); // the next one, not echoed
    term.write(lines(3) + "$ ");
    expect(shown()).toEqual([[1, "$ seq"]]);
  });

  it("never go to another run of the same command", () => {
    for (let i = 1; i <= 6; i++) run(i, "ls", `#${i}\r\n`);
    for (const cols of [30, 90, 45]) {
      resize(cols);
      const top = term.wasmTerm!.getScrollbackLength() - term.historyLength;
      const at = term.commands.visible(0, 1e6).map(({ row, time }) => [time, term.getRow(row - top + 1).text]);
      expect(at).toEqual([1, 2, 3, 4, 5, 6].map((i) => [i, "#" + i]));
    }
  });

  it("follow the parser pruning its history, however the output is cut into chunks", () => {
    for (const chunk of [1, 40, 700]) {
      term.wasmTerm!.free();
      open(100_000, 4_000_000);
      run(1, "first", lines(500));
      let pruned = 0, before = 0;
      for (let i = 2; i < 40; i++) {
        run(i, "job " + i);
        for (let n = 0; n < 700; n += chunk) {
          term.write(lines(chunk));
          const now = term.wasmTerm!.getScrollbackLength();
          if (now < before + chunk) pruned++;
          before = now;
        }
      }
      expect(pruned).toBeGreaterThan(3);
      const times = shown();
      // none lost: every command still in the history has its time
      const kept = Array.from({ length: term.length }, (_, i) => term.getRow(i).text).filter((t) => t.startsWith("$ job"));
      expect(kept.length).toBeGreaterThan(3);
      expect(times.map(([, text]) => text), `chunks of ${chunk}`).toEqual(kept);
      for (const [time, text] of times) expect(text).toBe("$ job " + time);
    }
  });

  it("go with their lines: ⌘K, a program clearing the screen or the history, the scrollback's end", () => {
    run(1, "ls", lines(50));
    term.write("$ ");
    term.clearHistory();
    expect(shown()).toEqual([]);

    run(2, "ls", lines(50));
    run(3, "date");
    run(4, "clear", "\x1b[H\x1b[2J\x1b[3J");
    expect(shown()).toEqual([]);
    run(5, "ls", lines(3));
    expect(shown()).toEqual([[5, "$ ls"]]);

    // ⌃L: only the screen
    run(6, "seq", lines(60));
    run(7, "date");
    term.write("\x1b[H\x1b[2J$ ");
    expect(shown()).toEqual([[5, "$ ls"], [6, "$ seq"]]);

    term.wasmTerm!.free();
    open(100);
    run(1, "ls", lines(300));
    run(2, "date");
    expect(term.commands.visible(term.wasmTerm!.getScrollbackLength() - 100, 1e6)).toHaveLength(1);
  });

  it("don't stay on a prompt redrawn on the cleared command's row", () => {
    term.write("$ clear");
    term.commands.mark(1);
    term.write("\x1b[H\x1b[2J$ ");
    expect(shown()).toEqual([]);
    term.write("ls");
    term.commands.mark(2);
    term.write("\r\n");
    expect(shown()).toEqual([[2, "$ ls"]]);
  });

  it("follow a prompt that shrinks as the command runs", () => {
    term.write("~/src/kubewing main\r\n> git status              14:03");
    term.write("\x1b[1;1H\x1b[2B\x1b[12G\x1b[2;13H");
    term.commands.mark(1);
    term.write("\x1b[1;1H\x1b[J> git status\r\nclean\r\nmore\r\n");
    expect(shown()).toEqual([[1, "> git status"]]);
  });

  it("follow what's typed: the first key at a prompt, ⏎ on a typed or an empty line, ⌃C", () => {
    let told: string[] = [];
    const input: string[] = [];
    term.onCommand((what) => told.push(what));
    term.onData((d) => input.push(d));
    const type = (...keys: string[]) => {
      told = [];
      for (const s of keys) (term as unknown as { type(s: string): void }).type(s);
      return told;
    };
    expect(type("\r")).toEqual(["empty"]); // only another prompt
    expect(type("l", "s", "\r")).toEqual(["typing", "run"]);
    expect(type("\x1b[A", "\r")).toEqual(["typing", "run"]); // from the shell's history
    expect(type("x", "\x03", "\r")).toEqual(["typing", "cancel", "empty"]);
    expect(type("\x0c", "\r")).toEqual(["empty"]); // ⌃L
    told = []; term.paste("ls\ndate\n");
    expect(told).toEqual(["typing", "run"]);
    expect(input).toContain("ls\rdate\r");
    term.write("\x1b[?2004h");
    told = []; term.paste("ls\ndate");
    expect(told).toEqual(["typing"]); // pasted, not run yet
    expect(type("\r")).toEqual(["run"]);
    term.write("\x1b[?1049h");
    expect(type("i", "\r")).toEqual([]);
  });

  const results = () => term.commands.visible(0, 1e6).map(({ time, duration, code }) => [time, duration, code]);

  it("have a duration and exit code once the shell says the command ended, also after a resize", () => {
    term.write("$ make");
    term.commands.mark(1000);
    term.write("\r\n");
    term.commands.started(1010, "7");
    term.write(lines(40, "x".repeat(90)));
    resize(50);
    expect(results()).toEqual([[1000, undefined, undefined]]);
    term.commands.ended(4010, "7", 2);
    expect(results()).toEqual([[1000, 3000, 2]]);
    run(5000, "ls"); // no word from the shell
    term.commands.ended(5001, "7", 0); // bash at every prompt: nothing was started
    expect(results()).toEqual([[1000, 3000, 2], [5000, undefined, undefined]]);
  });

  /** Types a line after its prompt, as keys arrive: where it starts is known. */
  const enter = (time: number, prompt: string, line: string) => {
    term.write(prompt);
    term.commands.typing();
    if (line) term.write(line); // ghostty-web 0.4 throws on an empty write
    term.commands.mark(time);
    term.write("\r\n");
  };
  /** Each time with its row's text up to where the line to it starts. */
  const at = () => {
    const hidden = term.wasmTerm!.getScrollbackLength() - term.historyLength;
    return term.commands.visible(0, 1e6).map(({ row, time, end }) => {
      const r = term.getRow(row - hidden);
      return [time, r.text.split("").filter((_, i) => r.columns[i]! < end).join("")];
    });
  };

  it("say where the row's text ends, and where its prompt's right side is", () => {
    enter(1, "界 $ ", "ls  -l");
    term.write("$ \x1b[60G14:03 main\x1b[3G"); term.commands.typing();
    term.write("date"); term.commands.mark(2); term.write("\r\n");
    enter(3, "$ ", "w".repeat(100));
    expect(term.commands.visible(0, 100).map(({ row, end, right }) => [row, end, right])).toEqual([[0, 11, undefined], [1, 6, 59], [2, 80, undefined]]);
  });

  it("don't go to a prompt where nothing was entered: an arrow key, or all deleted again", () => {
    enter(1, "~ info\r\n❯ ", "ls");
    enter(2, "~ info\r\n❯ ", "");
    enter(3, "~ info\r\n❯ ", "x\b \b");
    term.write("❯ \x1b[60Gright\x1b[3G"); term.commands.typing(); term.commands.mark(4); term.write("\r\n");
    term.write("❯ "); term.commands.typing(); term.commands.mark(5); term.write("date\r\n"); // echoed late
    expect(at()).toEqual([[1, "❯ ls"], [5, "❯ date"]]);
  });

  it("time lines bash runs one by one, for one ⏎, as one", () => {
    enter(2, "$ ", "sleep 1\r\nsleep 2");
    term.commands.started(2, "7"); term.commands.started(1002, "7"); term.commands.ended(3002, "7", 0);
    expect(results()).toEqual([[2, 3000, 0]]);
  });

  it("are one for a command entered at continuation prompts, with the time it was run", () => {
    const loop = ["for i in 1 2; do", "echo $i", "done"], first = "$ for i in 1 2; do";
    const type = (time: number) => {
      enter(time, "$ ", loop[0]!);
      enter(time + 1, "for> ", loop[1]!);
      term.write("for> "); term.commands.mark(time + 2, true); term.write("\r\n"); // an empty line
      enter(time + 3, "for> ", loop[2]!);
    };
    enter(1, "$ ", "ls");
    term.commands.started(1); term.commands.ended(2);
    type(10);
    expect(at().slice(1)).toHaveLength(3); // until the shell says it starts
    term.commands.started(13);
    term.write("1\r\n2\r\n");
    term.commands.ended(15, undefined, 1);
    expect(at()).toEqual([[1, "$ ls"], [13, first]]);
    expect(results().at(-1)).toEqual([13, 2, 1]);
    enter(20, "$ ", "date");
    term.commands.started(20); term.commands.ended(21);
    for (const cols of [12, 100]) { resize(cols); expect(at()).toEqual([[1, "$ ls"], [13, first.slice(0, cols)], [20, "$ date"]]); }
  });

  it("are one also where only the continuation prompt tells, but not for the next commands", () => {
    enter(1, "# ", "cd /");
    enter(2, "# ", "echo a \\");
    enter(3, "> ", "b");
    term.write("a b\r\n");
    enter(4, "# ", "true");
    enter(5, "# ", "date");
    expect(at()).toEqual([[1, "# cd /"], [3, "# echo a \\"], [4, "# true"], [5, "# date"]]);
  });

  it("don't take lines given up with ⌃C, or commands in between, for the next command's", () => {
    enter(1, "$ ", "for i in 1; do");
    term.write("for> ^C\r\n");
    term.commands.cancelled();
    enter(2, "$ ", "date");
    term.commands.started(2); term.commands.ended(3);
    enter(4, "$ ", "true");
    term.commands.started(4); term.commands.ended(4);
    enter(5, "$ ", "true");
    term.commands.started(5);
    expect(at()).toEqual([[1, "$ for i in 1; do"], [2, "$ date"], [4, "$ true"], [5, "$ true"]]);
  });

  it("start on the first line of a command pasted or recalled as several", () => {
    enter(1, "$ ", "ls");
    term.write("x\r\n");
    enter(2, "$ ", "echo a\r\necho b\r\n" + "echo c ".repeat(20).trim());
    term.commands.started(2);
    term.write(lines(50));
    const all = [[1, "$ ls"], [2, "$ echo a"]];
    expect(at()).toEqual(all);
    resize(33);
    expect(at()).toEqual(all);
    // typed ahead at the wrong place, or moved since: only the cursor's line
    term.write("$ "); term.commands.typing();
    term.write("\x1b[H\x1b[2J$ echo"); term.commands.mark(3); term.write("\r\n");
    expect(at().at(-1)).toEqual([3, "$ echo"]);
  });

  it("keep a shell inside a shell apart", () => {
    const command = (time: number, name: string) => { term.write("$ " + name); term.commands.mark(time); term.write("\r\n"); };
    command(10, "ssh host");
    term.commands.started(10, "outer");
    command(20, "make");
    term.commands.started(20, "inner");
    term.commands.ended(25, "inner", 1);
    command(30, "sleep"); // the connection breaks: no word of its end
    term.commands.started(30, "inner");
    term.commands.ended(90, "outer", 255);
    command(100, "date");
    term.commands.started(100, "outer");
    term.commands.ended(101, "outer", 0);
    expect(results()).toEqual([[10, 80, 255], [20, 5, 1], [30, undefined, undefined], [100, 1, 0]]);
  });

  it("give no result to what was entered into a running program or typed ahead", () => {
    const command = (time: number, name: string) => { term.write(name); term.commands.mark(time); term.write("\r\n"); };
    command(10, "$ psql");
    term.commands.started(10);
    command(20, "db=> select 1");
    term.commands.ended(30, undefined, 0);
    term.commands.started(31); // one whose ⏎ wasn't seen
    term.commands.ended(40, undefined, 5);
    expect(results()).toEqual([[10, 20, 0], [20, undefined, undefined]]);
  });

  it("format durations", () => {
    expect([0, 40, 1234, 59_940, 59_960, 185_000, 3_599_600, 7_620_000, 100_000_000].map(commandDuration)).toEqual(["0.0s", "0.0s", "1.2s", "59.9s", "1m 00s", "3m 05s", "1h 00m", "2h 07m", "27h 46m"]);
  });

  it("show the date only when it's not today's", () => {
    const now = new Date(2026, 11, 23, 15, 0, 0).getTime();
    expect(commandTime(new Date(2026, 11, 23, 9, 5, 7).getTime(), now)).toBe("09:05:07");
    expect(commandTime(new Date(2026, 11, 22, 23, 59, 59).getTime(), now)).toBe("2026-12-22 23:59:59");
  });
});
