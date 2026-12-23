import { expect, test, type Page } from "./fixtures";
import type { Emulator, Position } from "../src/term/Emulator";
import type { useConfig, applyConfig } from "../src/store/config";
import type { inspect } from "../src/inspect";

type TestWindow = Window & { __kw: { terminals: Map<string, Emulator>; config: typeof useConfig; applyConfig: typeof applyConfig; inspect: typeof inspect }; terminalInput: string[] };
const terminal = (page: Page) => page.evaluate(() => Object.values((window as unknown as TestWindow).__kw.inspect().terminals)[0]);
async function ready(page: Page) {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => {
    const kw = (window as unknown as TestWindow).__kw;
    return kw && Object.values(kw.inspect().panes).some((p) => p.serverId);
  })).toBe(true);
}
async function shell(page: Page) {
  await ready(page);
  await page.keyboard.press("Control+T");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("local:tape$");
}
const selection = (page: Page) => page.evaluate(() => [...(window as unknown as TestWindow).__kw.terminals.values()][0]!.getSelection());
async function selectCells(page: Page, start: Position, end: Position, { modifiers = ["Meta", "Alt"], releaseModifiers = false, clickCount = 1 }: { modifiers?: ("Meta" | "Alt" | "Shift")[]; releaseModifiers?: boolean; clickCount?: number } = {}) {
  const coords = await page.evaluate(({ start, end }) => {
    const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!;
    const rect = t.element!.querySelector("canvas")!.getBoundingClientRect(), m = t.renderer!.getMetrics();
    const point = (p: Position) => ({ x: rect.x + (p.col + 0.2) * m.width, y: rect.y + (p.row + 0.5) * m.height });
    return { start: point(start), end: point(end) };
  }, { start, end });
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.move(coords.start.x, coords.start.y);
  await page.mouse.down({ clickCount });
  if (releaseModifiers) for (const key of modifiers) await page.keyboard.up(key);
  await page.mouse.move(coords.end.x, coords.end.y, { steps: 5 });
  await page.mouse.up({ clickCount });
  if (!releaseModifiers) for (const key of modifiers) await page.keyboard.up(key);
}

test("terminal block selection copies columns in all drag directions, preserving Unicode and empty rows", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await shell(page);
  await page.evaluate(() => {
    const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!;
    t.clear();
    t.write("ab界é👩‍💻Z\r\nab12345Z\r\na\r\n\r\nabend");
  });
  const text = "界é👩‍💻\n12345\n\n\nend";
  for (const [firstRow, lastRow] of [[0, 4], [4, 0]]) {
    for (const [firstCol, lastCol] of [[2, 7], [7, 2]]) {
      await page.evaluate(() => navigator.clipboard.writeText("unchanged"));
      await selectCells(page, { row: firstRow!, col: firstCol! }, { row: lastRow!, col: lastCol! });
      expect(await selection(page)).toBe(text);
      await expect(page.locator(".kw-terminal-selection")).toHaveCount(5);
      expect(await page.evaluate(() => {
        const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!, m = t.renderer!.getMetrics();
        return [...t.element!.querySelectorAll<HTMLElement>(".kw-terminal-selection")].map((el) => ({
          col: Math.round(parseFloat(el.style.left) / m.width), width: Math.round(parseFloat(el.style.width) / m.width),
        }));
      })).toEqual(Array.from({ length: 5 }, () => ({ col: 2, width: 5 })));
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("unchanged");
      await page.keyboard.press("Meta+c");
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    }
  }
  expect(await page.evaluate(() => {
    const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!;
    const clipboardData = new DataTransfer();
    t.textarea!.dispatchEvent(new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }));
    return clipboardData.getData("text/plain");
  })).toBe(text);
  await selectCells(page, { row: 0, col: 2 }, { row: 0, col: 7 });
  expect(await selection(page)).toBe("界é👩‍💻");
  await selectCells(page, { row: 0, col: 2 }, { row: 4, col: 2 });
  expect(await selection(page)).toBe("");
  await expect(page.locator(".kw-terminal-selection")).toHaveCount(0);
  for (const modifiers of [[], ["Meta"], ["Alt"]] as ("Meta" | "Alt")[][]) {
    await selectCells(page, { row: 0, col: 2 }, { row: 1, col: 7 }, { modifiers });
    expect(await selection(page)).toBe("界é👩‍💻Z\nab12345");
  }
});

test("terminal block selection keeps wrapped scrollback rows separate with copy on select", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await shell(page);
  await page.evaluate(() => {
    const kw = (window as unknown as TestWindow).__kw, c = kw.config.getState().config!;
    kw.applyConfig({ ...c, config: { ...c.config, terminal: { scrollback: 10000, ...c.config.terminal, copyOnSelect: true } } });
    const t = [...kw.terminals.values()][0]!;
    t.clear();
    t.write("aa11111" + "x".repeat(t.cols - 7) + "bb22222" + "y".repeat(t.cols - 7) + "cc33333\r\n" + "filler\r\n".repeat(t.rows + 10));
    t.scrollToTop();
  });
  await selectCells(page, { row: 0, col: 2 }, { row: 2, col: 7 });
  expect(await selection(page)).toBe("11111\n22222\n33333");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("11111\n22222\n33333");
});

test("terminal block selection overrides mouse reporting and keeps its mode after modifiers are released", async ({ page }) => {
  await shell(page);
  await page.evaluate(() => {
    const w = window as unknown as TestWindow, t = [...w.__kw.terminals.values()][0]!;
    t.clear();
    t.write("aa111zz\r\nbb222zz\r\ncc333zz\x1b[?1003h\x1b[?1006h");
    w.terminalInput = [];
    t.onData((data) => w.terminalInput.push(data));
  });
  for (const clickCount of [1, 2, 3]) {
    await selectCells(page, { row: 0, col: 2 }, { row: 2, col: 5 }, { releaseModifiers: true, clickCount });
    expect(await selection(page)).toBe("111\n222\n333");
    expect(await page.evaluate(() => (window as unknown as TestWindow).terminalInput)).toEqual([]);
  }
  await selectCells(page, { row: 0, col: 2 }, { row: 2, col: 5 }, { modifiers: ["Shift"] });
  expect(await selection(page)).toBe("111zz\nbb222zz\ncc333");
  expect(await page.evaluate(() => (window as unknown as TestWindow).terminalInput)).toEqual([]);
  await page.locator("[data-terminal] canvas").click({ position: { x: 10, y: 5 } });
  const input = await page.evaluate(() => (window as unknown as TestWindow).terminalInput);
  expect(input.some((s) => /^\x1b\[<0;\d+;1M$/.test(s))).toBe(true);
  expect(input.some((s) => /^\x1b\[<0;\d+;1m$/.test(s))).toBe(true);
});

test("terminal leaves Cmd+Q to the native Quit menu without sending shell input", async ({ page }) => {
  await shell(page);
  await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  const result = await page.evaluate(() => {
    const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!;
    const input: string[] = [];
    const sub = t.onData((data) => input.push(data));
    // Synthetic events exercise cancellation without quitting the test browser.
    const quit = new KeyboardEvent("keydown", { key: "q", code: "KeyQ", metaKey: true, bubbles: true, cancelable: true });
    t.textarea!.dispatchEvent(quit);
    const quitInput = [...input];
    for (const ctrlKey of [false, true]) {
      t.textarea!.dispatchEvent(new KeyboardEvent("keydown", { key: "q", code: "KeyQ", ctrlKey, bubbles: true, cancelable: true }));
    }
    sub.dispose();
    return { prevented: quit.defaultPrevented, quitInput, input };
  });
  expect(result).toEqual({ prevented: false, quitInput: [], input: ["q", "\x11"] });
});

test("terminal sends Option+arrows and Option+Backspace as Esc b/f/DEL word keys", async ({ page }) => {
  await shell(page);
  await page.evaluate(() => {
    const w = window as unknown as TestWindow, t = [...w.__kw.terminals.values()][0]!;
    w.terminalInput = [];
    t.onData((data) => w.terminalInput.push(data));
  });
  for (const key of ["Alt+ArrowLeft", "Alt+ArrowRight", "Alt+Backspace"]) await page.keyboard.press(key);
  await expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).terminalInput)).toEqual(["\x1bb", "\x1bf", "\x1b\x7f"]);
});

test("Ghostty accepts text input, bracketed clipboard paste, application arrows and SGR mouse reports", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await shell(page);
  await page.keyboard.insertText("echo 界 é");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("echo 界 é\necho 界 é");
  await page.evaluate(() => {
    const w = window as unknown as TestWindow, t = [...w.__kw.terminals.values()][0]!;
    w.terminalInput = [];
    t.onData((data) => w.terminalInput.push(data));
    t.write("\x1b[?2004h\x1b[?1h\x1b[?1000h\x1b[?1006h");
  });
  await page.evaluate(() => navigator.clipboard.writeText("one\ntwo"));
  await page.keyboard.press("Meta+V");
  await expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).terminalInput)).toContain("\x1b[200~one\rtwo\x1b[201~");
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).terminalInput)).toContain("\x1bOA");
  await page.locator("[data-terminal] canvas").click({ position: { x: 10, y: 5 }, button: "right" });
  await expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).terminalInput.some((s) => /^\x1b\[<2;\d+;1M$/.test(s)))).toBe(true);
  expect(await page.evaluate(() => (window as unknown as TestWindow).terminalInput.some((s) => /^\x1b\[<2;\d+;1m$/.test(s)))).toBe(true);
  await page.evaluate(() => [...(window as unknown as TestWindow).__kw.terminals.values()][0]!.write("\x1b[?1000l\x1b[?1006l\x1b[?1049h\x1b[?1007h"));
  await page.mouse.wheel(0, 60);
  await expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).terminalInput)).toContain("\x1bOB\x1bOB\x1bOB");
});

for (const via of ["keyboard", "paste event", "right-click"] as const) {
  test(`terminal paste filters embedded control characters via ${via} (f004)`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await shell(page);
    await page.evaluate(() => {
      const w = window as unknown as TestWindow, kw = w.__kw, c = kw.config.getState().config!;
      kw.applyConfig({ ...c, config: { ...c.config, terminal: { scrollback: 1000, ...c.config.terminal, pasteOnRightClick: true } } });
    });
    await page.evaluate(() => {
      const w = window as unknown as TestWindow, t = [...w.__kw.terminals.values()][0]!;
      w.terminalInput = [];
      t.onData((data) => w.terminalInput.push(data));
      t.write("\x1b[?2004h");
    });
    const payload = ":\x1b[201~\rprintf f004\r\x1b[200~\x03\x08\x7f\x9b";
    if (via === "paste event") {
      await page.locator("[data-terminal] textarea").evaluate((el, text) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      }, payload);
    } else {
      await page.evaluate((text) => navigator.clipboard.writeText(text), payload);
      if (via === "keyboard") await page.keyboard.press("Meta+V");
      else await page.locator("[data-terminal] canvas").click({ button: "right" });
    }
    await expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).terminalInput))
      .toEqual(["\x1b[200~:[201~\rprintf f004\r[200~\x1b[201~"]);
  });
}

test("Ghostty reloads theme and scrollback on an open shell and keeps keyboard focus", async ({ page }, info) => {
  await shell(page);
  await page.keyboard.type("seq 1200");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("1200");
  await page.evaluate(() => {
    const kw = (window as unknown as TestWindow).__kw, c = kw.config.getState().config!;
    kw.applyConfig({ ...c, theme: { ...c.theme, bg: "#102030", fg: "#e0d0c0" }, config: { ...c.config, terminal: { ...c.config.terminal, scrollback: 1000 } } });
  });
  await expect.poll(async () => (await terminal(page))?.scrollback).toBe(1000);
  const t = (await terminal(page))!;
  expect(t.lines).toBe(1000 + t.rows);
  expect(t.first).not.toContain("local terminal");
  expect(t.screen).toContain("1200");
  await expect(page.locator(".kw-terminal")).toHaveCSS("background-color", "rgb(16, 32, 48)");
  expect(await page.evaluate(() => [...(window as unknown as TestWindow).__kw.terminals.values()][0]!.wasmTerm!.getColors())).toMatchObject({ background: { r: 16, g: 32, b: 48 } });
  await page.keyboard.type("echo after reload");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("echo after reload\necho after reload");
  await page.keyboard.press("Shift+PageUp");
  await expect.poll(async () => (await terminal(page))!.viewportY).toBeLessThan(1000);
  await page.keyboard.press("Shift+End");
  await expect.poll(async () => (await terminal(page))!.viewportY).toBe(1000);
  await page.screenshot({ path: info.outputPath("ghostty-terminal.png") });
});

test("⌘K clears the shell's scrollback and the screen above the prompt, also once the terminal mounts again", async ({ page }) => {
  await shell(page);
  await page.keyboard.type("seq 200");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("200\nlocal:tape$");
  await page.keyboard.type("ls");
  await page.keyboard.press("Meta+K");
  await expect.poll(async () => (await terminal(page))?.screen).toBe("local:tape$ ls");
  let t = (await terminal(page))!;
  expect(t.lines).toBe(t.rows);
  await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  // a changed scrollback mounts a new emulator, which replays the transcript
  await page.evaluate(() => {
    const kw = (window as unknown as TestWindow).__kw, c = kw.config.getState().config!;
    kw.applyConfig({ ...c, config: { ...c.config, terminal: { ...c.config.terminal, scrollback: 1000 } } });
  });
  await expect.poll(async () => (await terminal(page))?.scrollback).toBe(1000);
  t = (await terminal(page))!;
  expect(t.screen).toBe("local:tape$ ls");
  expect(t.lines).toBe(t.rows);
});

test("⌘⇧E shows when commands were run, on their lines after scrolling, resizing and a remount", async ({ page }, info) => {
  await shell(page);
  // each time shown, with the text of the row it's on
  const times = () => page.evaluate(() => {
    const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!, height = t.renderer!.getMetrics().height;
    return [...t.element!.querySelectorAll<HTMLElement>(".kw-terminal-times > div")].map((el) => [el.textContent!.replace(/\d+\.\ds {2}\d\d:\d\d:\d\d$/, "time"), t.getRow(t.viewportY + Math.round(parseFloat(el.style.top) / height)).text]);
  });
  await page.keyboard.press("Meta+Shift+E");
  await expect.poll(async () => (await times()).map(([text]) => text)).toEqual(["no commands run yet"]);
  await page.keyboard.press("Meta+Shift+E");
  await expect.poll(times).toEqual([]);
  await page.keyboard.press("Enter"); // only another prompt
  await expect.poll(async () => (await terminal(page))?.screen).toMatch(/local:tape\$\nlocal:tape\$$/);
  for (const [command, output] of [["echo one", "echo one"], ["seq 200", "200"], ["echo two", "echo two"]]) {
    await page.keyboard.type(command!);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await terminal(page))?.screen).toMatch(new RegExp(`\n${output}\nlocal:tape\\$$`));
  }
  expect(await times()).toEqual([]);
  // recorded before it's turned on
  await page.keyboard.press("Meta+Shift+E");
  const two = [["time", "local:tape$ echo two"]];
  await expect.poll(times).toEqual(two);
  await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  await page.screenshot({ path: info.outputPath("command-times.png") });
  const top = [["time", "local:tape$ echo one"], ["time", "local:tape$ seq 200"]];
  const scroll = (to: "scrollToTop" | "scrollToBottom") => page.evaluate((to) => [...(window as unknown as TestWindow).__kw.terminals.values()][0]![to](), to);
  await scroll("scrollToTop");
  await expect.poll(times).toEqual(top);
  await page.setViewportSize({ width: 700, height: 600 });
  await scroll("scrollToTop");
  await expect.poll(times).toEqual(top);
  await scroll("scrollToBottom");
  await expect.poll(times).toEqual(two);
  // a changed scrollback mounts a new emulator, which replays the transcript
  await page.evaluate(() => {
    const kw = (window as unknown as TestWindow).__kw, c = kw.config.getState().config!;
    kw.applyConfig({ ...c, config: { ...c.config, terminal: { ...c.config.terminal, scrollback: 1000 } } });
  });
  await expect.poll(async () => (await terminal(page))?.scrollback).toBe(1000);
  await expect.poll(times).toEqual(two);
  // a failed command says its exit code
  await page.keyboard.type("fail 3");
  await page.keyboard.press("Enter");
  await expect.poll(times).toEqual([...two, ["exit 3  time", "local:tape$ fail 3"]]);
  await expect(page.locator(".kw-terminal-times span")).toHaveText("exit 3");
  // a line leads from the end of each command to its time
  const leads = () => page.evaluate(() => {
    const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!, m = t.renderer!.getMetrics();
    return [...t.element!.querySelectorAll<HTMLElement>(".kw-terminal-times > i")].map((el) => {
      const label = el.nextElementSibling!.getBoundingClientRect(), box = el.getBoundingClientRect();
      const row = t.viewportY + Math.floor(parseFloat(el.style.top) / m.height);
      return { text: t.getRow(row).text, gap: Math.round(parseFloat(el.style.left) / m.width) - t.getRow(row).text.length, reaches: box.right > label.left && box.left < label.left, middle: box.top > label.top && box.top < label.bottom };
    });
  });
  expect(await leads()).toEqual(["local:tape$ echo two", "local:tape$ fail 3"].map((text) => ({ text, gap: 1, reaches: true, middle: true })));
  await page.screenshot({ path: info.outputPath("command-failed.png") });
  // a command of several lines is one, on its first
  await page.keyboard.type("echo several \\");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await terminal(page))?.screen).toMatch(/\n>$/);
  await page.keyboard.type("lines");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await times()).slice(1)).toEqual([["exit 3  time", "local:tape$ fail 3"], ["time", "local:tape$ echo several \\"]]);
  expect((await leads()).map(({ text }) => text)).toEqual(["local:tape$ echo two", "local:tape$ fail 3", "local:tape$ echo several \\"]);
  await page.screenshot({ path: info.outputPath("command-lines.png") });
  await page.keyboard.press("Meta+K");
  await expect.poll(async () => (await times()).map(([text]) => text)).toEqual(["no commands run yet"]);
});

test("⌘⇧E: a command recalled with ↑ or edited with ⌥← starts there, also with application cursor keys", async ({ page }) => {
  await shell(page);
  for (const [mode, key] of [["\x1b[?1h", "ArrowUp"], ["\x1b[?1l", "ArrowUp"], ["\x1b[?1l", "Alt+ArrowLeft"]]) {
    await page.evaluate((mode) => {
      const w = window as unknown as TestWindow, t = [...w.__kw.terminals.values()][0]!;
      t.write(mode);
      w.terminalInput = [];
      t.onCommand((what) => w.terminalInput.push(what));
    }, mode!);
    await page.keyboard.press(key!);
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => [...new Set((window as unknown as TestWindow).terminalInput)]), key).toEqual(["typing", "run"]);
    await page.keyboard.press(key!);
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => (window as unknown as TestWindow).terminalInput.at(-1)), key).toBe("run");
  }
});

test("⌘A selects the shell's scrollback and screen; with copy on select it's copied too", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await shell(page);
  await page.keyboard.type("seq 100");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("100\nlocal:tape$");
  await page.evaluate(() => navigator.clipboard.writeText("untouched"));
  await page.keyboard.press("Meta+A");
  await expect.poll(() => selection(page)).toMatch(/^local terminal: [^]*local:tape\$ seq 100\n1\n2\n[^]*\n100\nlocal:tape\$$/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("untouched");
  await page.evaluate(() => {
    const kw = (window as unknown as TestWindow).__kw, c = kw.config.getState().config!;
    kw.applyConfig({ ...c, config: { ...c.config, terminal: { scrollback: 10000, ...c.config.terminal, copyOnSelect: true } } });
  });
  await page.keyboard.press("Meta+A");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await selection(page));
  await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
});

test("Ghostty finds and copies wrapped scrollback after scrolling and resizing", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await shell(page);
  const text = await page.evaluate(() => {
    const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!;
    const text = "x".repeat(t.cols - "connection-".length) + "connection-refused with spaces";
    t.clear();
    t.write(text + "\r\nHARD BREAK\r\n" + "filler\r\n".repeat(t.rows + 10));
    return text;
  });
  const find = page.getByRole("search", { name: "find in terminal" });
  for (const width of [1400, 1000, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    // The dock lays the pane out again a frame later: wait until a refit changes nothing across two frames.
    await expect.poll(() => page.evaluate(async () => {
      const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!;
      t.fit();
      const cols = t.cols;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      t.fit();
      return t.cols === cols;
    })).toBe(true);
    await page.evaluate(() => navigator.clipboard.writeText("untouched by find"));
    await page.keyboard.press("Meta+f");
    await find.getByRole("textbox", { name: "find" }).fill("connection-refused with spaces");
    await expect(find.getByLabel("matches")).toHaveText("1 of 1");
    await expect(page.locator(".kw-terminal-match.active").first()).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("untouched by find");
    await find.getByRole("textbox", { name: "find" }).fill("spacesHARD");
    await expect(find.getByLabel("matches")).toHaveText("no results");
    await page.keyboard.press("Escape");
    const coords = await page.evaluate((length) => {
      const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!;
      t.scrollToTop();
      const rect = t.element!.querySelector("canvas")!.getBoundingClientRect(), m = t.renderer!.getMetrics();
      return {
        x: rect.x + 1, y: rect.y + m.height / 2,
        endX: rect.x + ((length - 1) % t.cols + 1) * m.width + 1,
        endY: rect.y + (Math.floor((length - 1) / t.cols) + 0.5) * m.height,
      };
    }, text.length);
    await page.mouse.move(coords.x, coords.y);
    await page.mouse.down();
    await page.mouse.move(coords.endX, coords.endY, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.press("Meta+c");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  }
});

test("terminal caret settings apply on open and reload without losing output, selection or focus", async ({ page }) => {
  await ready(page);
  const setCursor = (cursorStyle?: "block" | "bar" | "underline", cursorBlink?: boolean) => page.evaluate(({ cursorStyle, cursorBlink }) => {
    const kw = (window as unknown as TestWindow).__kw, c = kw.config.getState().config!;
    kw.applyConfig({ ...c, config: { ...c.config, terminal: { scrollback: 10000, ...c.config.terminal, cursorStyle, cursorBlink } } });
  }, { cursorStyle, cursorBlink });
  const cursor = () => page.evaluate(() => {
    const { cursorStyle, cursorBlink } = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!.options;
    return { cursorStyle, cursorBlink };
  });
  await setCursor("bar", false);
  await page.keyboard.press("Control+T");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("local:tape$");
  expect(await cursor()).toEqual({ cursorStyle: "bar", cursorBlink: false });
  const canvas = await page.locator("[data-terminal] canvas").elementHandle();
  const y = await page.evaluate(() => {
    const t = [...(window as unknown as TestWindow).__kw.terminals.values()][0]!;
    t.clear();
    t.write("keep caret selection\r\nprompt> ");
    return t.renderer!.getMetrics().height / 2;
  });
  await page.locator("[data-terminal] canvas").dblclick({ position: { x: 5, y } });
  const selection = () => page.evaluate(() => [...(window as unknown as TestWindow).__kw.terminals.values()][0]!.getSelection());
  expect(await selection()).toBe("keep");
  for (const style of ["block", "bar", "underline"] as const) {
    for (const blink of [true, false]) {
      await setCursor(style, blink);
      await expect.poll(cursor).toEqual({ cursorStyle: style, cursorBlink: blink });
      expect(await canvas!.evaluate((el) => el.isConnected)).toBe(true);
      expect((await terminal(page))!.screen).toContain("keep caret selection");
      expect(await selection()).toBe("keep");
      await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    }
  }
  await setCursor();
  await expect.poll(cursor).toEqual({ cursorStyle: "block", cursorBlink: true });
  await page.keyboard.type("echo after caret change");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("echo after caret change\necho after caret change");
});

test("closing a terminal during WASM loading leaves no late emulator or focus change", async ({ page }) => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/ghostty-vt.wasm", async (route) => { await wait; await route.continue(); });
  try {
    await ready(page);
    await page.keyboard.press("Control+T");
    await expect(page.getByRole("status").filter({ hasText: "Loading terminal" })).toBeVisible();
    await page.keyboard.press("Control+Shift+D");
    await expect(page.locator("[data-terminal]")).toHaveCount(0);
  } finally { release(); }
  await page.keyboard.press("Control+T");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("local:tape$");
  expect(await page.evaluate(() => (window as unknown as TestWindow).__kw.terminals.size)).toBe(1);
  await page.keyboard.type("echo ready");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await terminal(page))?.screen).toContain("echo ready\necho ready");
});
