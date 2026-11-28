import { expect, test, type Page } from "@playwright/test";
import type { Emulator } from "../src/term/Emulator";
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
    // Refit synchronously so the assertions include the completed native reflow.
    await page.evaluate(() => [...(window as unknown as TestWindow).__kw.terminals.values()][0]!.fit());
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
