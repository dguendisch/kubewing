import { useEffect, useMemo, useRef, useState } from "react";
import { Emulator } from "../term/Emulator";
import { Search, type SearchOptions } from "../term/Search";
import { createGhostty, useGhosttyModule } from "../term/ghostty";
import { terminalTheme } from "../term/theme";
import { clipboardKey } from "../term/clipboard";
import { finders, scrollers, selectAlls, type LogScroll } from "../commands";
import type { TermFind } from "../store/state";
import { chord, resolve } from "../keys/keymap";
import { useConfig } from "../store/config";
import { terminalFont } from "../store/font";
import { copyOnSelect, selectAll } from "../term/copyOnSelect";
import { logBuffers } from "./buffer";
import { LogUpdates } from "./updates";
import { lineRow } from "./render";

/** Open log terminals by session, for the test introspection hook (inspect.ts). */
export const openLogViews = new Map<string, Emulator>();

interface Props {
  session: string;
  focused: boolean;
  filter: string;
  timestamps: boolean;
  prefix: boolean;
  /** Off: lines are cut at the pane's edge. */
  wrap: boolean;
  /** The containers shown; undefined = all. */
  containers?: string[];
  find?: TermFind;
  onFindResult?: (r: { index: number; count: number }) => void;
  onFocus?: () => void;
}

/**
 * Read-only terminal for a log session. Unlike the exec Terminal it never takes
 * input; new lines append, while changed display options or a trimmed/cleared
 * buffer rebuild the retained history. The buffer lives outside React, so a
 * remount replays it and a filter hides past lines too (stern-style).
 */
export function LogView({ session, focused, filter, timestamps, prefix, wrap, containers, find, onFindResult, onFocus }: Props) {
  const ghostty = useGhosttyModule();
  const themeGen = useConfig((s) => s.themeGen);
  const palette = useMemo(() => JSON.stringify(terminalTheme(true)), [themeGen]);
  const place = useRef<{ top: number; bottom: boolean }>(undefined);
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Emulator>(undefined);
  const search = useRef<Search>(undefined);
  const cb = useRef({ onFocus, onFindResult });
  cb.current = { onFocus, onFindResult };
  const findRef = useRef(find);
  findRef.current = find;
  // render inputs, read by the redraw effect and the buffer subscription
  const opts = useRef({ filter, timestamps, prefix, wrap, containers });
  opts.current = { filter, timestamps, prefix, wrap, containers };

  // bring the terminal up to date with the buffer and current filter/options
  const redraw = useRef<() => void>(() => {});
  // not wrapping: the first column shown, and the horizontal scrollbar while lines are wider than the pane
  const scrollX = useRef(0);
  const scrollXTo = useRef<(from: number) => void>(() => {});
  const [hbar, setHbar] = useState<{ from: number; widest: number; cols: number }>();

  useEffect(() => {
    if (!ghostty) return;
    const t = new Emulator({
      ghostty: createGhostty(ghostty),
      fontFamily: terminalFont().family,
      fontSize: terminalFont().size,
      cursorBlink: false,
      scrollback: 1_000_000,
      theme: JSON.parse(palette),
      disableStdin: true,
    });
    const sa = new Search(t);
    search.current = sa;
    const of = (f: TermFind): SearchOptions => ({ caseSensitive: f.caseSensitive, wholeWord: f.wholeWord, regex: f.regex });
    const finder = (dir: "next" | "prev") => {
      const f = findRef.current;
      if (!f?.query) return;
      if (dir === "next") sa.findNext(f.query, of(f));
      else sa.findPrevious(f.query, of(f));
    };
    finders.set(session, finder);
    const selector = () => selectAll(t);
    selectAlls.set(session, selector);
    const scroller = (to: LogScroll) => {
      if (to === "lineDown") t.scrollLines(1);
      else if (to === "lineUp") t.scrollLines(-1);
      else if (to === "pageDown") t.scrollPages(1);
      else if (to === "pageUp") t.scrollPages(-1);
      else if (to === "top") t.scrollToTop();
      else if (to === "scrollLeft") scrollXTo.current(scrollX.current - 8);
      else if (to === "scrollRight") scrollXTo.current(scrollX.current + 8);
      else t.scrollToBottom();
    };
    scrollers.set(session, scroller);
    sa.onDidChangeResults((r) => cb.current.onFindResult?.({ index: r.resultIndex, count: r.resultCount }));
    t.open(host.current!);
    term.current = t;
    openLogViews.set(session, t);
    // every key reaches the app (read-only pane); only mouse selection stays in the terminal
    t.attachCustomKeyEventHandler((e) => !!resolve(chord(e), "logs") || clipboardKey(t, e));
    const ro = new ResizeObserver(() => {
      if (host.current?.offsetWidth) t.fit();
    });
    ro.observe(host.current!);
    t.fit();

    // Coalesce updates through each write's completion, including an option
    // change or clear during an append.
    const updates = new LogUpdates();
    let restore = place.current;
    let drawing = false;
    let dirty = false;
    let widest = 0;
    let bar = "";
    // not wrapping: the rendered lines uncut, so find and copy see past the edges
    let rows: string[] = [];
    const view = {
      get from() {
        return scrollX.current;
      },
      row: (i: number) => (i < rows.length ? lineRow(rows[i]!) : undefined),
      reveal: (start: number, end: number) => {
        const from = scrollX.current;
        // the edges' columns may hold a "…"
        if (start < (from > 0 ? from + 1 : 0)) scrollXTo.current(start <= 1 ? 0 : start - 1);
        else if (end > from + t.cols - 1) scrollXTo.current(end - t.cols + 1);
      },
    };
    const draw = () => {
      if (drawing) return void (dirty = true);
      const { wrap, ...o } = opts.current;
      const from = wrap ? 0 : scrollX.current;
      // not wrapping, the lines are cut to the width from the column scrolled to: a resize or scroll rebuilds them
      const update = updates.next(logBuffers.get(session), { ...o, cut: wrap ? undefined : t.cols, from });
      widest = update.widest;
      rows = update.rows;
      t.view = wrap ? undefined : view;
      if (from > Math.max(0, widest - t.cols)) {
        // narrower lines now (a filter, a wider pane): back to where the widest ends
        scrollX.current = Math.max(0, widest - t.cols);
        return draw();
      }
      const next = !wrap && widest > t.cols ? { from, widest, cols: t.cols } : undefined;
      if (JSON.stringify(next) !== bar) {
        bar = JSON.stringify(next);
        setHbar(next);
      }
      if (!update.reset && !update.text) return;
      drawing = true;
      // Appends let the terminal preserve selection and follow/scroll position itself.
      // Only a rebuild needs to restore the viewport after clear() resets it.
      const top = restore?.top ?? t.viewportY;
      const atBottom = restore?.bottom ?? t.atBottom;
      restore = undefined;
      if (update.reset) t.clear();
      // autowrap (DECAWM) off too: a line wider than estimated stays on its row
      t.write((update.reset ? `\x1b[?7${wrap ? "h" : "l"}\x1b[2J\x1b[H` : "") + update.text, () => {
        if (term.current !== t) return;
        if (update.reset) {
          if (atBottom) t.scrollToBottom();
          else t.scrollToLine(top);
        }
        drawing = false;
        if (dirty) {
          dirty = false;
          draw();
        }
      });
    };
    redraw.current = draw;
    scrollXTo.current = (from: number) => {
      if (opts.current.wrap) return;
      const to = Math.max(0, Math.min(Math.round(from), widest - t.cols));
      if (to === scrollX.current) return;
      scrollX.current = to;
      draw();
    };
    t.onScrollX = (n) => scrollXTo.current(scrollX.current + n);
    draw();
    const unsub = logBuffers.subscribe(session, draw);
    const resized = t.onResize(() => {
      if (!opts.current.wrap) draw();
    });
    const onFocusIn = () => cb.current.onFocus?.();
    host.current!.addEventListener("focusin", onFocusIn);
    const el = host.current!;
    const uncopy = copyOnSelect(t, el);
    return () => {
      place.current = { top: t.viewportY, bottom: t.atBottom };
      el.removeEventListener("focusin", onFocusIn);
      uncopy();
      unsub();
      resized.dispose();
      ro.disconnect();
      if (openLogViews.get(session) === t) openLogViews.delete(session);
      if (finders.get(session) === finder) finders.delete(session);
      if (selectAlls.get(session) === selector) selectAlls.delete(session);
      if (scrollers.get(session) === scroller) scrollers.delete(session);
      search.current = undefined;
      sa.dispose();
      t.dispose();
      term.current = undefined;
    };
  }, [session, ghostty, palette]);

  useEffect(() => {
    if (focused) term.current?.focus();
    else term.current?.blur();
  }, [focused, session, ghostty, palette]);

  // Font changes keep the running emulator and refit its canvas.
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    const f = terminalFont();
    if (t.options.fontFamily !== f.family || t.options.fontSize !== f.size) t.setFont(f.family, f.size);
  }, [themeGen, ghostty]);

  // a changed filter, timestamp, wrap or container toggle re-renders the screen from the buffer
  useEffect(() => {
    if (wrap) scrollX.current = 0;
    redraw.current();
  }, [filter, timestamps, prefix, wrap, containers]);

  // find: live search as the query/options change (as the terminal does)
  const q = find?.open ? find.query : "";
  useEffect(() => {
    const sa = search.current;
    if (!sa) return;
    if (!q) {
      sa.clearDecorations();
      term.current?.clearSelection();
      cb.current.onFindResult?.({ index: -1, count: 0 });
      return;
    }
    const f = findRef.current!;
    sa.clearDecorations();
    const found = sa.findNext(q, { caseSensitive: f.caseSensitive, wholeWord: f.wholeWord, regex: f.regex, incremental: true });
    if (!found) cb.current.onFindResult?.({ index: -1, count: 0 });
  }, [q, find?.caseSensitive, find?.wholeWord, find?.regex, ghostty, palette]);

  return (
    <div className="relative h-full w-full overflow-hidden p-1">
      <div ref={host} data-logview={session} className="h-full w-full overflow-hidden">
        {!ghostty && <span role="status">Loading logs…</span>}
      </div>
      {hbar ? (
        <div
          role="scrollbar"
          aria-label="scroll sideways"
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={hbar.widest - hbar.cols}
          aria-valuenow={hbar.from}
          className="kw-terminal-hscrollbar"
          onPointerDown={(e) => {
            e.preventDefault();
            const bar = e.currentTarget;
            const thumb = bar.firstElementChild!.getBoundingClientRect();
            const rect = bar.getBoundingClientRect();
            const offset = e.target === bar.firstElementChild ? e.clientX - thumb.left : thumb.width / 2;
            const move = (ev: PointerEvent) => scrollXTo.current(((ev.clientX - rect.left - offset) / Math.max(1, rect.width - thumb.width)) * (hbar.widest - hbar.cols));
            bar.setPointerCapture(e.pointerId);
            move(e.nativeEvent);
            bar.addEventListener("pointermove", move);
            bar.addEventListener("lostpointercapture", () => bar.removeEventListener("pointermove", move), { once: true });
          }}
        >
          <div style={{ left: `${(hbar.from / hbar.widest) * 100}%`, width: `${(hbar.cols / hbar.widest) * 100}%` }} />
        </div>
      ) : null}
    </div>
  );
}
