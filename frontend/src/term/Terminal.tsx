import { useEffect, useMemo, useRef } from "react";
import { Emulator } from "./Emulator";
import { Search, type SearchOptions } from "./Search";
import { createGhostty, useGhosttyModule } from "./ghostty";
import { terminalTheme } from "./theme";
import { clipboardKey } from "./clipboard";
import { finders, selectAlls } from "../commands";
import type { TermFind } from "../store/state";
import { chord, resolve } from "../keys/keymap";
import { claimFocus } from "../editor/focus";
import { useConfig } from "../store/config";
import { terminalFont } from "../store/font";
import { copyOnSelect, selectAll } from "./copyOnSelect";
import { pasteOnRightClick } from "./pasteOnRightClick";
import { DEFAULT_SCROLLBACK, sessions } from "./sessions";

/** Open terminals by session, for the test introspection hook (inspect.ts). */
export const openTerminals = new Map<string, Emulator>();

interface Props {
  session: string;
  focused: boolean;
  /** The pane's find bar state; a changed query or option searches again. */
  find?: TermFind;
  /** Show when commands were run. */
  times?: boolean;
  /** Find results: index of the active match (-1 = over the highlight limit), count. */
  onFindResult?: (r: { index: number; count: number }) => void;
  onInput: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onExit?: (code: number | string) => void;
  onFocus?: () => void;
}

/**
 * Ghostty Web terminal for one session. Every key goes to the shell except the
 * app's ⌘ chords (see keymap.terminalReserved), which the terminal lets through to
 * the global handler. Output streams from `sessions`, bypassing React.
 */
export function Terminal({ session, focused, find, times, onFindResult, onInput, onResize, onExit, onFocus }: Props) {
  const ghostty = useGhosttyModule();
  const themeGen = useConfig((s) => s.themeGen);
  const palette = useMemo(() => JSON.stringify(terminalTheme(false)), [themeGen]);
  const place = useRef<{ top: number; bottom: boolean }>(undefined);
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Emulator>(undefined);
  const search = useRef<Search>(undefined);
  const scrollback = useConfig((s) => s.config?.config.terminal?.scrollback ?? DEFAULT_SCROLLBACK);
  const cursorStyle = useConfig((s) => s.config?.config.terminal?.cursorStyle ?? "block");
  const cursorBlink = useConfig((s) => s.config?.config.terminal?.cursorBlink ?? true);
  const cb = useRef({ onInput, onResize, onExit, onFocus, onFindResult });
  cb.current = { onInput, onResize, onExit, onFocus, onFindResult };
  const findRef = useRef(find);
  findRef.current = find;

  useEffect(() => {
    if (!ghostty) return;
    const t = new Emulator({
      ghostty: createGhostty(ghostty),
      fontFamily: terminalFont().family,
      fontSize: terminalFont().size,
      cursorStyle,
      cursorBlink,
      scrollback,
      theme: JSON.parse(palette),
    });
    const sa = new Search(t);
    search.current = sa;
    const opts = (f: TermFind): SearchOptions => ({ caseSensitive: f.caseSensitive, wholeWord: f.wholeWord, regex: f.regex });
    const finder = (dir: "next" | "prev") => {
      const f = findRef.current;
      if (!f?.query) return;
      if (dir === "next") sa.findNext(f.query, opts(f));
      else sa.findPrevious(f.query, opts(f));
    };
    finders.set(session, finder);
    const selector = () => selectAll(t);
    selectAlls.set(session, selector);
    sa.onDidChangeResults((r) => cb.current.onFindResult?.({ index: r.resultIndex, count: r.resultCount }));
    t.open(host.current!);
    term.current = t;
    openTerminals.set(session, t);
    // true = Ghostty ignores the key; the app's capture-phase handler has it already
    t.attachCustomKeyEventHandler((e) => !!resolve(chord(e), "terminal") || clipboardKey(t, e));
    const subs = [t.onResize(({ cols, rows }) => cb.current.onResize(cols, rows))];
    const ro = new ResizeObserver(() => {
      if (host.current?.offsetWidth) t.fit();
    });
    ro.observe(host.current!);
    t.fit();
    cb.current.onResize(t.cols, t.rows);
    const detach = sessions.attach(session, (c) => {
      if (c instanceof Uint8Array) t.write(c);
      else if ("clear" in c) t.clearHistory();
      else if ("command" in c) t.commands.mark(c.command, c.empty);
      else if ("typing" in c) t.commands.typing();
      else if ("cancelled" in c) t.commands.cancelled();
      else if ("started" in c) t.commands.started(c.started, c.aid);
      else if ("ended" in c) t.commands.ended(c.ended, c.aid, c.code);
      else {
        t.write(`\r\n\x1b[2m[process exited: ${c.exit}]\x1b[0m\r\n`);
        cb.current.onExit?.(c.exit);
      }
    });
    // The transcript may contain queries already answered by the previous renderer.
    subs.push(t.onData((d) => cb.current.onInput(d)), t.onCommand((what) => sessions.command(session, what)));
    const onFocusIn = () => cb.current.onFocus?.();
    host.current!.addEventListener("focusin", onFocusIn);
    if (place.current && !place.current.bottom) t.scrollToLine(place.current.top);
    const el = host.current!;
    const uncopy = copyOnSelect(t, el);
    const unpaste = pasteOnRightClick(t, el);
    return () => {
      place.current = { top: t.viewportY, bottom: t.atBottom };
      el.removeEventListener("focusin", onFocusIn);
      uncopy();
      unpaste();
      detach();
      ro.disconnect();
      subs.forEach((s) => s.dispose());
      if (openTerminals.get(session) === t) openTerminals.delete(session);
      // a pane moved to another tab mounts its new terminal before this one goes
      if (finders.get(session) === finder) finders.delete(session);
      if (selectAlls.get(session) === selector) selectAlls.delete(session);
      search.current = undefined;
      sa.dispose();
      t.dispose();
      term.current = undefined;
    };
  }, [session, ghostty, palette, scrollback]);

  // Caret changes update the renderer without replaying output or losing selection.
  useEffect(() => {
    term.current?.setCursor(cursorStyle, cursorBlink);
  }, [cursorStyle, cursorBlink, session, ghostty, palette, scrollback]);

  useEffect(() => {
    term.current?.showTimes(!!times);
  }, [times, session, ghostty, palette, scrollback]);

  // claimed like an editor's focus: a sibling pane closing (⌃D in another shell) re-parents this one, dropping the browser focus
  useEffect(() => {
    if (!focused) {
      term.current?.blur();
      return;
    }
    term.current?.focus();
    return claimFocus(() => term.current?.focus());
  }, [focused, session, ghostty, palette, scrollback]);

  // the find bar closed: back to the prompt, as Monaco returns to the cursor (a match may be far up)
  const findOpen = !!find?.open;
  useEffect(() => {
    if (!findOpen) term.current?.scrollToBottom();
  }, [findOpen, ghostty]);

  // Font changes keep the running emulator and refit its canvas.
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    const f = terminalFont();
    if (t.options.fontFamily !== f.family || t.options.fontSize !== f.size) t.setFont(f.family, f.size);
  }, [themeGen, ghostty]);

  // live search: a changed query or option searches again from where the view is (incremental, as Monaco);
  // closing the bar removes the highlights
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
  }, [q, find?.caseSensitive, find?.wholeWord, find?.regex, ghostty, palette, scrollback]);

  // the padding sits on a wrapper: FitAddon sizes rows by the host's computed height, which with
  // border-box includes the host's own padding, so a padded host lost the bottom row by up to 8px
  return (
    <div className="h-full w-full overflow-hidden p-1">
      <div ref={host} data-terminal={session} className="h-full w-full overflow-hidden">{!ghostty && <span role="status">Loading terminal…</span>}</div>
    </div>
  );
}
