import { useEffect, useMemo, useRef } from "react";
import { Emulator } from "../term/Emulator";
import { Search, type SearchOptions } from "../term/Search";
import { createGhostty, useGhosttyModule } from "../term/ghostty";
import { terminalTheme } from "../term/theme";
import { clipboardKey } from "../term/clipboard";
import { finders, scrollers, type LogScroll } from "../commands";
import type { TermFind } from "../store/state";
import { chord, resolve } from "../keys/keymap";
import { useConfig } from "../store/config";
import { terminalFont } from "../store/font";
import { copyOnSelect } from "../term/copyOnSelect";
import { logBuffers } from "./buffer";
import { LogUpdates } from "./updates";

/** Open log terminals by session, for the test introspection hook (inspect.ts). */
export const openLogViews = new Map<string, Emulator>();

interface Props {
  session: string;
  focused: boolean;
  filter: string;
  timestamps: boolean;
  prefix: boolean;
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
export function LogView({ session, focused, filter, timestamps, prefix, find, onFindResult, onFocus }: Props) {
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
  const opts = useRef({ filter, timestamps, prefix });
  opts.current = { filter, timestamps, prefix };

  // bring the terminal up to date with the buffer and current filter/options
  const redraw = useRef<() => void>(() => {});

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
    const scroller = (to: LogScroll) => {
      if (to === "lineDown") t.scrollLines(1);
      else if (to === "lineUp") t.scrollLines(-1);
      else if (to === "pageDown") t.scrollPages(1);
      else if (to === "pageUp") t.scrollPages(-1);
      else if (to === "top") t.scrollToTop();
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
    const draw = () => {
      if (drawing) return void (dirty = true);
      const update = updates.next(logBuffers.get(session), opts.current);
      if (!update.reset && !update.text) return;
      drawing = true;
      // Appends let the terminal preserve selection and follow/scroll position itself.
      // Only a rebuild needs to restore the viewport after clear() resets it.
      const top = restore?.top ?? t.viewportY;
      const atBottom = restore?.bottom ?? t.atBottom;
      restore = undefined;
      if (update.reset) t.clear();
      t.write((update.reset ? "\x1b[2J\x1b[H" : "") + update.text, () => {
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
    draw();
    const unsub = logBuffers.subscribe(session, draw);
    const onFocusIn = () => cb.current.onFocus?.();
    host.current!.addEventListener("focusin", onFocusIn);
    const el = host.current!;
    const uncopy = copyOnSelect(t, el);
    return () => {
      place.current = { top: t.viewportY, bottom: t.atBottom };
      el.removeEventListener("focusin", onFocusIn);
      uncopy();
      unsub();
      ro.disconnect();
      if (openLogViews.get(session) === t) openLogViews.delete(session);
      if (finders.get(session) === finder) finders.delete(session);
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

  // a changed filter or timestamp toggle re-renders the screen from the buffer
  useEffect(() => {
    redraw.current();
  }, [filter, timestamps, prefix]);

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

  return <div className="h-full w-full overflow-hidden p-1"><div ref={host} data-logview={session} className="h-full w-full overflow-hidden">{!ghostty && <span role="status">Loading logs…</span>}</div></div>;
}
