import { CanvasRenderer, CellFlags, EventEmitter, FitAddon, InputHandler, type Ghostty, type GhosttyTerminal, type IRenderable, type ITheme } from "ghostty-web";
import { CommandTimes, commandDuration, commandTime } from "./CommandTimes";

export interface Position { row: number; col: number }
export interface Highlight { start: Position; end: Position; active?: boolean }
/** The first key at a prompt; ⏎ on a typed or an empty line; ⌃C. */
export type CommandInput = "typing" | "run" | "empty" | "cancel";
interface Selection extends Highlight { block: boolean }
export interface TextRow { text: string; columns: number[]; wrapped: boolean }
export interface EmulatorOptions {
  ghostty: Ghostty;
  fontFamily: string;
  fontSize: number;
  cursorStyle?: "block" | "bar" | "underline";
  cursorBlink: boolean;
  scrollback: number;
  theme: ITheme;
  disableStdin?: boolean;
}

/** Ghostty Web's block cursor is an opaque box, so the glyph under it would vanish; redraw it in the accent color. */
function drawGlyphUnderCursor(renderer: CanvasRenderer) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const self = renderer as any, base = self.renderCursor as (x: number, y: number) => void;
  self.renderCursor = (x: number, y: number) => {
    const cell = self.cursorStyle === "block" ? self.currentBuffer?.getLine(y)?.[x] : undefined;
    if (!cell) return base.call(self, x, y);
    const { ctx, metrics, theme } = self as { ctx: CanvasRenderingContext2D; metrics: { width: number; height: number; baseline: number }; theme: ITheme };
    const left = x * metrics.width, top = y * metrics.height;
    ctx.fillStyle = theme.cursor ?? theme.foreground ?? "";
    ctx.fillRect(left, top, metrics.width * Math.max(1, cell.width), metrics.height);
    if (cell.flags & CellFlags.INVISIBLE || (!cell.codepoint && !cell.grapheme_len)) return;
    const text = cell.grapheme_len > 0 && self.currentBuffer.getGraphemeString ? self.currentBuffer.getGraphemeString(y, x) : String.fromCodePoint(cell.codepoint);
    ctx.font = `${cell.flags & CellFlags.ITALIC ? "italic " : ""}${cell.flags & CellFlags.BOLD ? "bold " : ""}${self.fontSize}px ${self.fontFamily}`;
    ctx.fillStyle = theme.cursorAccent ?? theme.background ?? "";
    ctx.fillText(text, left, top + metrics.baseline);
  };
}

const compare = (a: Position, b: Position) => a.row - b.row || a.col - b.col;
const colorNumber = (s: string | undefined) => parseInt((s ?? "").slice(1), 16) || 0;
const palette = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;

// 0.4 labels this as lines, but passes it to Ghostty's byte budget. Include
// page/style overhead and room to widen a pane. The exposed history is capped
// separately in lines. WASM allocates pages as needed, not this budget upfront.
export const scrollbackBytes = (lines: number, cols: number) => Math.min(0xffff_ffff, lines * (Math.max(512, cols) * 16 + 1024));

/** Read cells through the public WASM API: the compatibility buffer drops grapheme tails and spaces. */
export function readRow(term: GhosttyTerminal, row: number): TextRow {
  const history = term.isAlternateScreen() ? 0 : term.getScrollbackLength();
  const cells = row < history ? term.getScrollbackLine(row) : term.getLine(row - history);
  // isRowWrapped means "continues the previous row", despite 0.4's TS docs.
  // Our WASM patch also accepts negative screen offsets for retained history.
  const wrapped = term.isRowWrapped(row + 1 - history);
  let text = "";
  const columns: number[] = [];
  for (let col = 0; col < (cells?.length ?? 0); col++) {
    const cell = cells![col]!;
    if (cell.width === 0) continue;
    const chars = cell.grapheme_len
      ? row < history ? term.getScrollbackGraphemeString(row, col) : term.getGraphemeString(row - history, col)
      : cell.codepoint ? String.fromCodePoint(cell.codepoint) : " ";
    for (let i = 0; i < chars.length; i++) columns.push(col);
    text += chars;
  }
  columns.push(term.cols);
  return { text: wrapped ? text : text.trimEnd(), columns, wrapped };
}

/**
 * Ghostty Web's public VT, canvas, input and fit components. We own the browser
 * selection/clipboard and viewport: its 0.4 Terminal wrapper unconditionally
 * copies mouse selections, follows every write, and cannot apply a live theme.
 */
export class Emulator {
  cols = 80;
  rows = 24;
  element?: HTMLDivElement;
  textarea?: HTMLTextAreaElement;
  renderer?: CanvasRenderer;
  wasmTerm?: GhosttyTerminal;
  /** First visible row, counted from the oldest retained row. */
  viewportY = 0;
  /** Rows trimmed off the history's top so far, and rewrites (reflow, clearing) renumbering it: find caches history rows by both. */
  dropped = 0;
  epoch = 0;
  private canvas?: HTMLCanvasElement;
  private overlay?: HTMLDivElement;
  private scrollbar?: HTMLDivElement;
  private thumb?: HTMLDivElement;
  private inputHandler?: InputHandler;
  private fitAddon = new FitAddon();
  private abort = new AbortController();
  private frame = 0;
  private force = true;
  private disposed = false;
  private anchor?: Position;
  private end?: Position;
  private blockSelection = false;
  private blockModifiers = false;
  private dragging = false;
  private dragY = 0;
  private lastDragScroll = 0;
  private highlights: Highlight[] = [];
  private overlayKey = "";
  private times?: HTMLDivElement;
  private timesKey = "";
  private timesShown = false;
  /** Something was typed since the last ⏎ or ⌃C: without, ⏎ only brings another prompt. */
  private typed = false;
  /** When commands were run (⏎), by the rows they're on. */
  readonly commands = new CommandTimes(this);
  /** Horizontal wheel/trackpad scrolling, in columns; unset, it's ignored. */
  onScrollX?: (columns: number) => void;
  /**
   * Rows wider than the terminal (log lines not wrapped, cut to a window from
   * column from): find and copy read each row's whole text, matches are drawn
   * shifted by from, and reveal brings columns into view. Unset, rows are the cells.
   */
  view?: { from: number; row(row: number): TextRow | undefined; reveal(start: number, end: number): void };
  private wheelX = 0;
  private data = new EventEmitter<string>();
  private resized = new EventEmitter<{ cols: number; rows: number }>();
  private changed = new EventEmitter<void>();
  private command = new EventEmitter<CommandInput>();
  readonly onData = this.data.event;
  readonly onResize = this.resized.event;
  readonly onChange = this.changed.event;
  /** What's typed as a command, before it's sent: the cursor is still where it goes. Not in full-screen programs. */
  readonly onCommand = this.command.event;

  constructor(readonly options: EmulatorOptions) {}

  private get nativeHistory() { return this.wasmTerm?.isAlternateScreen() ? 0 : this.wasmTerm?.getScrollbackLength() ?? 0; }
  get historyLength() { return Math.min(this.options.scrollback, this.nativeHistory); }
  get length() { return this.historyLength + this.rows; }
  get atBottom() { return this.viewportY >= this.historyLength; }
  getRow(row: number) { return readRow(this.wasmTerm!, row + this.nativeHistory - this.historyLength); }
  /** A row as find and copy see it: its whole line with a view, else its cells. */
  textRow(row: number): TextRow {
    if (!this.view) return this.getRow(row);
    return this.view.row(row) ?? { text: "", columns: [0], wrapped: false };
  }
  text(start = 0, end = this.length) {
    return Array.from({ length: end - start }, (_, i) => this.getRow(start + i).text).join("\n").trimEnd();
  }

  open(host: HTMLElement) {
    try { this.mount(host); }
    catch (error) { this.dispose(); throw error; }
  }

  private mount(host: HTMLElement) {
    const o = this.options;
    this.wasmTerm = o.ghostty.createTerminal(this.cols, this.rows, {
      scrollbackLimit: scrollbackBytes(o.scrollback, this.cols), fgColor: colorNumber(o.theme.foreground), bgColor: colorNumber(o.theme.background),
      cursorColor: colorNumber(o.theme.cursor), palette: palette.map((key) => colorNumber(o.theme[key])),
    });
    if (o.disableStdin) this.wasmTerm.write("\x1b[?25l");
    this.element = document.createElement("div");
    this.element.className = "kw-terminal";
    host.append(this.element);
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("aria-hidden", "true");
    this.overlay = document.createElement("div");
    this.overlay.className = "kw-terminal-highlights";
    this.overlay.setAttribute("aria-hidden", "true");
    this.times = document.createElement("div");
    this.times.className = "kw-terminal-times";
    this.times.setAttribute("aria-hidden", "true");
    this.scrollbar = document.createElement("div");
    this.scrollbar.className = "kw-terminal-scrollbar";
    this.thumb = document.createElement("div");
    this.scrollbar.append(this.thumb);
    this.textarea = document.createElement("textarea");
    this.textarea.className = "kw-terminal-input";
    this.textarea.setAttribute("aria-label", o.disableStdin ? "Log output" : "Terminal input");
    this.textarea.setAttribute("autocapitalize", "off");
    this.textarea.setAttribute("autocomplete", "off");
    this.textarea.spellcheck = false;
    this.element.append(this.canvas, this.overlay, this.times, this.scrollbar, this.textarea);
    this.renderer = new CanvasRenderer(this.canvas, o);
    drawGlyphUnderCursor(this.renderer);
    this.renderer.resize(this.cols, this.rows);
    this.fitAddon.activate(this);
    const signal = this.abort.signal;
    this.textarea.addEventListener("paste", (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.paste(e.clipboardData?.getData("text/plain") ?? "");
    }, { signal });
    this.textarea.addEventListener("copy", (e) => {
      if (!this.hasSelection()) return;
      e.preventDefault();
      e.clipboardData?.setData("text/plain", this.getSelection());
    }, { signal });
    let composed = false;
    this.textarea.addEventListener("compositionend", () => {
      composed = true;
      queueMicrotask(() => { composed = false; if (this.textarea) this.textarea.value = ""; });
    }, { signal });
    this.textarea.addEventListener("input", (event) => {
      const e = event as InputEvent;
      if (e.isComposing) return;
      // InputHandler handles keydown and IME; beforeinput/insertText (mobile,
      // accessibility tools) reaches the textarea without a keydown.
      if (!composed && e.inputType !== "insertCompositionText" && e.data) this.type(e.data);
      this.textarea!.value = "";
    }, { signal });
    this.textarea.addEventListener("focus", () => { if (this.wasmTerm?.hasFocusEvents()) this.send("\x1b[I"); }, { signal });
    this.textarea.addEventListener("blur", () => { if (this.wasmTerm?.hasFocusEvents()) this.send("\x1b[O"); }, { signal });
    // Leave ⌘Q uncancelled for the native Quit menu. Ghostty's custom key
    // handler always prevents default, so bypass its listener entirely.
    this.textarea.addEventListener("keydown", (e) => {
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.code === "KeyQ") e.stopImmediatePropagation();
    }, { signal });
    this.inputHandler = new InputHandler(o.ghostty, this.textarea, (s) => {
      this.clearSelection();
      this.scrollToBottom();
      this.type(s);
    }, () => {}, undefined, undefined, (mode) => this.wasmTerm!.getMode(mode));
    const updateMouseCursor = (e: MouseEvent | KeyboardEvent) => this.updateMouseCursor(e);
    // Capture modifier changes even when the terminal consumes the key, without
    // requiring a mouse move to preview block selection.
    window.addEventListener("keydown", updateMouseCursor, { capture: true, signal });
    window.addEventListener("keyup", updateMouseCursor, { capture: true, signal });
    window.addEventListener("blur", () => {
      this.blockModifiers = this.dragging = false;
      this.mouseButton = undefined;
      this.updateMouseCursor();
    }, { signal });
    this.canvas.addEventListener("mouseenter", updateMouseCursor, { signal });
    this.canvas.addEventListener("mousedown", (e) => { this.mouseDown(e); this.updateMouseCursor(e); }, { signal });
    window.addEventListener("mousemove", (e) => { this.mouseMove(e); this.updateMouseCursor(e); }, { signal });
    window.addEventListener("mouseup", (e) => {
      if (this.hasMouseTracking() && !e.shiftKey && this.mouseButton !== undefined) this.reportMouse(e, "up");
      this.mouseButton = undefined;
      this.dragging = false;
      this.updateMouseCursor(e);
    }, { signal });
    this.canvas.addEventListener("contextmenu", (e) => { if (this.hasMouseTracking() && !e.shiftKey) e.preventDefault(); }, { signal });
    this.element.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (this.onScrollX && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        // trackpads send pixels: whole columns, the rest carried to the next event
        this.wheelX += e.deltaMode === 0 ? e.deltaX / this.renderer!.getMetrics().width : e.deltaX;
        const n = Math.trunc(this.wheelX);
        this.wheelX -= n;
        if (n) this.onScrollX(n);
        return;
      }
      if (this.hasMouseTracking() && !e.shiftKey) this.reportMouse(e, "wheel");
      else if (this.wasmTerm!.isAlternateScreen() && this.wasmTerm!.getMode(1007) && !e.shiftKey) {
        const prefix = this.wasmTerm!.getMode(1) ? "\x1bO" : "\x1b[";
        this.send((prefix + (e.deltaY < 0 ? "A" : "B")).repeat(3));
      }
      else this.scrollLines(Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / (e.deltaMode === 0 ? this.renderer!.getMetrics().height : 1))));
    }, { passive: false, signal });
    this.scrollbar.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.scrollbar!.setPointerCapture(e.pointerId);
      const rect = this.scrollbar!.getBoundingClientRect();
      const thumb = this.thumb!.getBoundingClientRect();
      const offset = e.target === this.thumb ? e.clientY - thumb.top : thumb.height / 2;
      const move = (event: PointerEvent) => this.scrollToLine(Math.round((event.clientY - rect.top - offset) / Math.max(1, rect.height - thumb.height) * this.historyLength));
      move(e);
      this.scrollbar!.addEventListener("pointermove", move, { signal });
      this.scrollbar!.addEventListener("lostpointercapture", () => this.scrollbar?.removeEventListener("pointermove", move), { once: true, signal });
    }, { signal });
    // CanvasRenderer requests graphemes by visible row even when scrolled.
    const renderable: IRenderable = {
      getLine: (row) => this.wasmTerm!.getLine(row),
      getCursor: () => this.wasmTerm!.getCursor(),
      getDimensions: () => ({ cols: this.cols, rows: this.rows }),
      isRowDirty: (row) => this.wasmTerm!.isRowDirty(row),
      needsFullRedraw: () => this.wasmTerm!.needsFullRedraw(),
      clearDirty: () => this.wasmTerm!.clearDirty(),
      getGraphemeString: (row, col) => {
        const absolute = this.nativeHistory - this.historyLength + this.viewportY + row;
        return absolute < this.nativeHistory ? this.wasmTerm!.getScrollbackGraphemeString(absolute, col) : this.wasmTerm!.getGraphemeString(absolute - this.nativeHistory, col);
      },
    };
    const render = () => {
      if (this.disposed) return;
      if (this.dragging && Date.now() - this.lastDragScroll > 50) {
        const rect = this.canvas!.getBoundingClientRect();
        const direction = this.dragY < rect.top ? -1 : this.dragY > rect.bottom ? 1 : 0;
        if (direction) {
          this.scrollLines(direction * 3);
          this.end = { row: this.viewportY + (direction < 0 ? 0 : this.rows - 1), col: this.end!.col };
          this.lastDragScroll = Date.now();
        }
      }
      this.renderer!.render(renderable, this.force, this.historyLength - this.viewportY, this, 0);
      this.force = false;
      this.drawHighlights();
      this.drawTimes();
      this.scrollbar!.hidden = this.historyLength === 0;
      const height = this.scrollbar!.clientHeight;
      const thumbHeight = Math.min(height, Math.max(20, height * this.rows / this.length));
      this.thumb!.style.height = thumbHeight + "px";
      this.thumb!.style.top = (height - thumbHeight) * this.viewportY / Math.max(1, this.historyLength) + "px";
      this.frame = requestAnimationFrame(render);
    };
    render();
  }

  attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean) {
    this.inputHandler!.setCustomKeyEventHandler((e) => {
      // Ghostty's handler returns true for a consumed key.
      if (handler(e)) return true;
      if (this.options.disableStdin) return !(e.metaKey && e.code === "KeyC");
      if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === "PageUp" || e.key === "PageDown") { this.scrollPages(e.key === "PageUp" ? -1 : 1); return true; }
        if (e.key === "Home" || e.key === "End") { this.scrollToLine(e.key === "Home" ? 0 : this.historyLength); return true; }
      }
      const cursor = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F" }[e.key];
      if (cursor && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && this.wasmTerm!.getMode(1)) {
        this.type("\x1bO" + cursor);
        return true;
      }
      // macOS word keys as Ghostty and iTerm send them: shells bind Esc b/f/DEL without an inputrc, unlike ESC[1;3D.
      const word = { ArrowLeft: "\x1bb", ArrowRight: "\x1bf", Backspace: "\x1b\x7f" }[e.key];
      if (word && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        this.type(word);
        return true;
      }
      return false;
    });
  }
  private send(s: string) { if (!this.options.disableStdin && !this.disposed) this.data.fire(s); }
  /** Keys and text from the user (not the terminal's own responses or mouse reports). */
  private type(s: string) {
    const tell = (what: CommandInput) => { if (!this.options.disableStdin && !this.disposed && !this.wasmTerm!.isAlternateScreen()) this.command.fire(what); };
    // a lone ⏎ (or ⌃J), or text pasted with line breaks into a shell without bracketed paste
    const lone = s === "\r" || s === "\n", runs = lone || (/[\r\n]/.test(s) && !s.startsWith("\x1b"));
    if (s === "\x03") tell("cancel"); // the line is given up
    else if (lone) tell(this.typed ? "run" : "empty");
    else if (s !== "\x0c") { // ⌃L only draws the prompt anew
      if (!this.typed) tell("typing");
      this.typed = true;
      if (runs) tell("run");
    }
    if (runs || s === "\x03") this.typed = false;
    this.send(s);
  }
  paste(s: string) {
    if (!s || this.disposed) return;
    // Clipboard text must not end bracketed paste or inject control keys. Drop
    // C0/C1 and DEL except tabs and line breaks before adding our own framing.
    s = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "").replace(/\r?\n/g, "\r");
    if (!s) return;
    this.type(this.wasmTerm!.hasBracketedPaste() ? "\x1b[200~" + s + "\x1b[201~" : s);
  }
  hasMouseTracking() { return !this.options.disableStdin && !!this.wasmTerm?.hasMouseTracking(); }
  write(data: string | Uint8Array, callback?: () => void) {
    if (this.disposed) return;
    const bottom = this.atBottom;
    const offset = this.nativeHistory - this.historyLength;
    this.commands.before();
    this.wasmTerm!.write(data);
    this.commands.after(data);
    while (this.wasmTerm!.hasResponse()) {
      const response = this.wasmTerm!.readResponse();
      if (response) this.send(response); else break;
    }
    const trimmed = Math.max(0, this.nativeHistory - this.historyLength - offset);
    this.dropped += trimmed;
    if (bottom || this.wasmTerm!.isAlternateScreen()) this.viewportY = this.historyLength;
    else this.viewportY = Math.max(0, Math.min(this.viewportY - trimmed, this.historyLength));
    if (trimmed && this.anchor && this.end) {
      this.anchor = { ...this.anchor, row: this.anchor.row - trimmed };
      this.end = { ...this.end, row: this.end.row - trimmed };
      if (this.anchor.row < 0 || this.end.row < 0) this.clearSelection();
    }
    this.changed.fire();
    // Preserve serialized/coalesced log writes; cancelled callbacks cannot touch freed WASM.
    if (callback) queueMicrotask(() => { if (!this.disposed) callback(); });
  }
  clear() {
    this.clearSelection();
    this.wasmTerm!.write("\x1b[3J\x1b[2J\x1b[H");
    this.commands.clear();
    this.viewportY = 0;
    this.force = true;
    this.epoch++;
  }
  /**
   * ⌘K, as Ghostty's clear_screen without shell integration: the scrollback and
   * the rows above the cursor's line go, that line (the prompt, wrapped or not)
   * moves to the top. A full-screen program (alternate screen) keeps its screen.
   */
  clearHistory() {
    if (this.disposed || this.wasmTerm!.isAlternateScreen()) return;
    let top = this.wasmTerm!.getCursor().y;
    while (top > 0 && this.wasmTerm!.isRowWrapped(top)) top--;
    this.clearSelection();
    // SU moves the rows up under a cursor that stays put, CUU follows with it; 3J drops what SU pushed too
    this.wasmTerm!.write((top ? `\x1b[${top}S\x1b[${top}A` : "") + "\x1b[3J");
    this.commands.clear();
    this.viewportY = 0;
    this.force = true;
    this.epoch++;
    this.changed.fire();
  }
  fit() {
    const size = this.fitAddon.proposeDimensions();
    if (size) this.resize(size.cols, size.rows);
  }
  resize(cols: number, rows: number) {
    if (cols === this.cols && rows === this.rows) return;
    const bottom = this.atBottom;
    if (cols !== this.cols) this.commands.resizing();
    this.cols = cols; this.rows = rows;
    this.wasmTerm!.resize(cols, rows);
    this.commands.resized();
    this.renderer!.resize(cols, rows);
    this.viewportY = bottom ? this.historyLength : Math.min(this.viewportY, this.historyLength);
    this.force = true;
    this.epoch++;
    this.clearSelection();
    this.resized.fire({ cols, rows });
    this.changed.fire();
  }
  setFont(family: string, size: number) {
    this.options.fontFamily = family; this.options.fontSize = size;
    this.renderer!.setFontFamily(family);
    this.renderer!.setFontSize(size);
    this.renderer!.resize(this.cols, this.rows);
    this.force = true;
    this.fit();
  }
  setCursor(style: NonNullable<EmulatorOptions["cursorStyle"]>, blink: boolean) {
    this.options.cursorStyle = style; this.options.cursorBlink = blink;
    this.renderer!.setCursorStyle(style);
    this.renderer!.setCursorBlink(blink);
    this.force = true;
  }
  focus() { this.textarea?.focus({ preventScroll: true }); }
  blur() { this.textarea?.blur(); }
  scrollToLine(row: number) { this.viewportY = Math.max(0, Math.min(this.historyLength, row)); }
  scrollToTop() { this.scrollToLine(0); }
  scrollToBottom() { this.scrollToLine(this.historyLength); }
  scrollLines(n: number) { this.scrollToLine(this.viewportY + n); }
  scrollPages(n: number) { this.scrollLines(n * (this.rows - 1)); }
  getScrollbackLine(row: number) { return this.wasmTerm!.getScrollbackLine(row + this.nativeHistory - this.historyLength); }
  getScrollbackLength() { return this.historyLength; }
  private selection(): Selection | undefined {
    if (!this.anchor || !this.end || compare(this.anchor, this.end) === 0) return;
    if (this.blockSelection) {
      if (this.anchor.col === this.end.col) return;
      return {
        start: { row: Math.min(this.anchor.row, this.end.row), col: Math.min(this.anchor.col, this.end.col) },
        end: { row: Math.max(this.anchor.row, this.end.row), col: Math.max(this.anchor.col, this.end.col) },
        block: true,
      };
    }
    return compare(this.anchor, this.end) < 0
      ? { start: this.anchor, end: this.end, block: false }
      : { start: this.end, end: this.anchor, block: false };
  }
  hasSelection() { return !!this.selection(); }
  /** From the oldest retained row to the last one with text (not the empty rows below the prompt). */
  selectAll() {
    let last = this.length - 1;
    while (last >= 0 && !this.textRow(last).text) last--;
    if (last < 0) return this.clearSelection();
    this.blockSelection = this.dragging = false;
    this.anchor = { row: 0, col: 0 };
    this.end = { row: last, col: this.cols };
  }
  clearSelection() {
    this.anchor = this.end = undefined;
    this.blockSelection = this.dragging = false;
    this.updateMouseCursor();
  }
  getSelection(): string {
    const s = this.selection();
    if (!s) return "";
    let result = "";
    for (let row = s.start.row; row <= s.end.row; row++) {
      const line = this.textRow(row);
      let start = s.block || row === s.start.row ? s.start.col : 0, end = s.block || row === s.end.row ? s.end.col : this.cols;
      if (this.view) {
        // a selection to an edge of the view takes the line on past that edge
        start = start <= 0 ? 0 : start + this.view.from;
        end = end >= this.cols ? Infinity : end + this.view.from;
      }
      result += line.text.split("").filter((_, i) => line.columns[i]! >= start && line.columns[i]! < end).join("");
      if (row < s.end.row && (s.block || !line.wrapped)) result += "\n";
    }
    return result;
  }
  setHighlights(matches: Highlight[]) { this.highlights = matches; }
  /** Shows when commands were run, for how long and how they failed, at the right edge of their rows. */
  showTimes(on: boolean) { this.timesShown = on; }
  private updateMouseCursor(e?: MouseEvent | KeyboardEvent) {
    if (e) this.blockModifiers = e.metaKey && e.altKey;
    // During a drag the cursor follows its latched mode, just like selection.
    if (this.canvas) this.canvas.style.cursor = (this.dragging ? this.blockSelection : this.blockModifiers) ? "crosshair" : "";
  }
  private point(e: MouseEvent): Position {
    const b = this.canvas!.getBoundingClientRect(), m = this.renderer!.getMetrics();
    return { row: this.viewportY + Math.max(0, Math.min(this.rows - 1, Math.floor((e.clientY - b.top) / m.height))), col: Math.max(0, Math.min(this.cols, Math.floor((e.clientX - b.left) / m.width))) };
  }
  private mouseDown(e: MouseEvent) {
    e.preventDefault();
    this.focus();
    const block = e.button === 0 && e.metaKey && e.altKey;
    if (this.hasMouseTracking() && !e.shiftKey && !block) { this.reportMouse(e, "down"); return; }
    if (e.button !== 0) return;
    // Latch the gesture on mouse-down, even if modifiers are released mid-drag.
    this.blockSelection = block;
    this.anchor = this.end = this.point(e);
    if (!block && e.detail >= 3) {
      this.anchor.col = 0; this.end = { row: this.anchor.row, col: this.cols };
    } else if (!block && e.detail === 2) {
      const line = this.getRow(this.anchor.row);
      const at = Math.max(0, line.columns.findIndex((col) => col >= this.anchor!.col));
      const word = /[\p{L}\p{N}_./:-]/u;
      let start = at, end = at + 1;
      while (start > 0 && word.test(line.text[start - 1]!)) start--;
      while (end < line.text.length && word.test(line.text[end]!)) end++;
      this.anchor.col = line.columns[start] ?? 0;
      this.end = { row: this.anchor.row, col: line.columns[end] ?? this.cols };
    } else { this.dragging = true; this.dragY = e.clientY; }
  }
  private mouseMove(e: MouseEvent) {
    if (this.dragging) { this.end = this.point(e); this.dragY = e.clientY; }
    else if (this.hasMouseTracking() && !e.shiftKey && !(e.metaKey && e.altKey) && (this.mouseButton !== undefined || this.element?.contains(e.target as Node))) this.reportMouse(e, "move");
  }
  private mouseButton?: number;
  private reportMouse(e: MouseEvent | WheelEvent, kind: "down" | "up" | "move" | "wheel") {
    const t = this.wasmTerm!;
    if (kind === "move" && !t.getMode(1003) && !(t.getMode(1002) && this.mouseButton !== undefined)) return;
    if (kind === "up" && t.getMode(9)) return;
    if (kind === "down") this.mouseButton = e.button;
    let button = kind === "wheel" ? ((e as WheelEvent).deltaY < 0 ? 64 : 65) : kind === "move" ? 32 + (this.mouseButton ?? 3) : e.button;
    button += (e.shiftKey ? 4 : 0) + (e.altKey ? 8 : 0) + (e.ctrlKey ? 16 : 0);
    const p = this.point(e), x = Math.min(this.cols, p.col + 1), y = p.row - this.viewportY + 1;
    if (t.getMode(1006)) this.send("\x1b[<" + button + ";" + x + ";" + y + (kind === "up" ? "m" : "M"));
    else if (t.getMode(1015)) this.send("\x1b[" + (kind === "up" ? 35 : button + 32) + ";" + x + ";" + y + "M");
    else if (x < 224 && y < 224) this.send("\x1b[M" + String.fromCharCode(kind === "up" ? 35 : button + 32, x + 32, y + 32));
  }
  private drawHighlights() {
    const m = this.renderer!.getMetrics();
    const selection = this.selection();
    const shift = this.view?.from ?? 0;
    const shifted = (p: Position) => ({ row: p.row, col: p.col - shift });
    // runs every frame: up to 2000 matches, so filter before copying
    const inView = (s: Highlight) => s.end.row >= this.viewportY && s.start.row < this.viewportY + this.rows;
    const visible = [...this.highlights.filter(inView).map((s) => ({ ...s, start: shifted(s.start), end: shifted(s.end), selection: false, block: false })), ...(selection && inView(selection) ? [{ ...selection, selection: true }] : [])];
    const key = JSON.stringify([visible, this.viewportY, this.cols, m]);
    if (key === this.overlayKey) return;
    this.overlayKey = key;
    this.overlay!.replaceChildren();
    for (const s of visible) {
      for (let row = Math.max(s.start.row, this.viewportY); row <= Math.min(s.end.row, this.viewportY + this.rows - 1); row++) {
        const start = Math.max(0, s.block || row === s.start.row ? s.start.col : 0), end = Math.min(this.cols, s.block || row === s.end.row ? s.end.col : this.cols);
        if (end <= start) continue;
        const div = document.createElement("div");
        div.className = s.selection ? "kw-terminal-selection" : s.active ? "kw-terminal-match active" : "kw-terminal-match";
        Object.assign(div.style, { left: start * m.width + "px", top: (row - this.viewportY) * m.height + "px", width: (end - start) * m.width + "px", height: m.height + "px" });
        this.overlay!.append(div);
      }
    }
  }
  private drawTimes() {
    let labels: { row: number; end?: number; right?: number; text: string; failed?: string }[] = [];
    if (this.timesShown && !this.wasmTerm!.isAlternateScreen()) {
      const top = this.nativeHistory - this.historyLength + this.viewportY;
      labels = this.commands.visible(top, top + this.rows - 1).map(({ row, end, right, time, duration, code }) => ({
        row: row - top, end, right,
        text: (duration === undefined ? "" : commandDuration(duration) + "  ") + commandTime(time),
        failed: code ? "exit " + code : undefined,
      }));
      // or the key would seem to do nothing
      if (!this.commands.size) labels = [{ row: 0, text: "no commands run yet" }];
    }
    const { height, width } = this.renderer!.getMetrics();
    const key = JSON.stringify([labels, height, width, this.cols]);
    if (key === this.timesKey) return;
    this.timesKey = key;
    this.times!.replaceChildren(...labels.flatMap(({ row, end, right, text, failed }) => {
      const label = document.createElement("div"), top = row * height + "px";
      label.textContent = text;
      if (failed) {
        const span = document.createElement("span");
        span.textContent = failed;
        label.prepend(span, "  ");
      }
      Object.assign(label.style, { top, height: height + "px", lineHeight: height + "px" });
      if (end === undefined) return [label];
      // a line leads from the command to its label (which covers the rest of it), or to the prompt's right side
      const cells = (right ?? this.cols) - end - 2;
      if (cells < 1) return [label];
      const line = document.createElement("i");
      Object.assign(line.style, { top: (row + 0.5) * height + "px", left: (end + 1) * width + "px", width: cells * width + "px" });
      return [line, label];
    }));
  }
  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.abort.abort();
    this.inputHandler?.dispose(); this.fitAddon.dispose(); this.renderer?.dispose(); this.wasmTerm?.free();
    this.data.dispose(); this.resized.dispose(); this.changed.dispose(); this.command.dispose();
    this.element?.remove();
  }
}
