import { useEffect, useRef } from "react";
import { create } from "zustand";
import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { useConfig } from "../store/config";
import { font } from "../store/font";
import { style } from "../store/style";
import { bridge, useUI } from "../store/store";
import { showBlame, type BlameOf, type BlameState } from "./blame";
import { changedRange } from "./changed";
import { copyOnSelect } from "./copyOnSelect";
import { changeIndex } from "./diffnav";
import { findHits, nextHit, type FindHit } from "./findHits";
import { claimFocus } from "./focus";
import { loadMonaco, type MonacoApi } from "./load";
import { foldLastAppliedConfiguration } from "./yamlFolding";

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();

/** Monaco theme from the CSS theme tokens (Monaco can't read CSS variables). */
export function defineTheme(m: MonacoApi) {
  const c = (n: string) => token(n);
  m.editor.defineTheme("kubewing", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "type", foreground: c("accent").replace("#", "") },
      { token: "string", foreground: c("added").replace("#", "") },
      { token: "number", foreground: c("changed").replace("#", "") },
      { token: "comment", foreground: c("fg-muted").replace("#", "") },
      ...Object.entries({
        plain: "fg", "entry-key": "fg", duration: "fg", "table-heading": "fg",
        key: "describe-key", "key-alt": "describe-key-alt", heading: "describe-key", "heading-alt": "describe-key-alt",
        string: "describe-string", number: "describe-number", muted: "fg-muted",
        true: "describe-ok", false: "bad", ok: "describe-ok", warn: "warn", bad: "bad",
      }).map(([scope, color]) => ({
        token: "describe." + scope, foreground: c(color).replace("#", ""), fontStyle: scope.includes("heading") ? "bold" : "",
      })),
    ],
    colors: {
      // on an LCD panel (style panels: lcd) the editor is the display; inset in a raised card (surface: raised), below the card
      "editor.background": c(style().panels === "lcd" || style().surface === "raised" ? "bg" : "bg-elev"),
      "editor.foreground": c("fg"),
      "editorLineNumber.foreground": c("fg-muted"),
      "editor.selectionBackground": c("bg-hover"),
      "editorWidget.background": c("bg"),
      "editorWidget.border": c("border"),
      "focusBorder": c("accent"),
      "editorLink.activeForeground": c("match"),
      "diffEditor.insertedTextBackground": `${c("added")}33`,
      "diffEditor.removedTextBackground": `${c("deleted")}33`,
      "diffEditor.insertedLineBackground": `${c("added")}1a`,
      "diffEditor.removedLineBackground": `${c("deleted")}1a`,
    },
  });
  m.editor.setTheme("kubewing");
}

/** The configured font (config.yaml font), for new editors and, on a reload, open ones. */
export function fontOptions(): Monaco.editor.IEditorOptions {
  const f = font();
  return { fontFamily: f.family, fontSize: f.size, fontLigatures: f.ligatures };
}

/**
 * Applies a reloaded font to an editor: Monaco measures glyphs once per
 * font, so a changed font is measured again (and the font loaded by then).
 */
export function updateFont(m: MonacoApi, ed: { updateOptions(o: Monaco.editor.IEditorOptions): void }) {
  ed.updateOptions(fontOptions());
  m.editor.remeasureFonts();
}

/**
 * Line wrapping on or off (the session's wrap, shared by the viewer and the editor).
 * wordWrapOverride1, not wordWrap: with accessibility support on, Monaco forces wrapping
 * for text dominated by long lines unless the override says otherwise.
 */
export const wordWrap = (on: boolean): Monaco.editor.IEditorOptions => ({ wordWrap: on ? "on" : "off", wordWrapOverride1: on ? "on" : "off", wrappingIndent: "indent" });

/** Options of every editor (the font's: fontOptions()). */
export const common: Monaco.editor.IEditorOptions = {
  readOnly: true,
  domReadOnly: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
  renderLineHighlight: "none",
  folding: true,
  stickyScroll: { enabled: true },
  contextmenu: true,
  // Color swatches are opt-in for the settings editor.
  colorDecorators: false,
};

/**
 * Per viewer slot (see Props.slot): the YAML shown and the cursor line
 * (0-based) there, for commands that act on "the line under the cursor"
 * (= / ! filters, ⏎ decode, ⇧H field history).
 */
export type Cursor = { text?: string; line: number; at?: () => { x: number; y: number } | undefined; place?: () => Place | undefined; selected?: () => string };

/** Where an editor's cursor is: its line and column (0-based) and, while in view, how far its line is from the top (px). */
export type Place = { line: number; col: number; top?: number };

export function placeOf(ed: Monaco.editor.ICodeEditor): Place | undefined {
  const pos = ed.getPosition();
  if (!pos) return undefined;
  const top = ed.getTopForLineNumber(pos.lineNumber) - ed.getScrollTop();
  return { line: pos.lineNumber - 1, col: pos.column - 1, top: top >= 0 && top < ed.getLayoutInfo().height ? top : undefined };
}

/** Puts an editor's cursor at place, its line as far from the top as it was (centered if it wasn't in view). */
export function goTo(ed: Monaco.editor.ICodeEditor, place: Place) {
  const pos = { lineNumber: place.line + 1, column: place.col + 1 };
  ed.setPosition(pos);
  if (place.top === undefined) ed.revealPositionInCenter(pos);
  else ed.setScrollTop(ed.getTopForLineNumber(pos.lineNumber) - place.top);
}

/** Where an editor's cursor is on screen: the bottom left of its line (undefined while scrolled out of view). */
export function cursorPoint(ed: Monaco.editor.ICodeEditor): { x: number; y: number } | undefined {
  const pos = ed.getPosition();
  const dom = ed.getDomNode();
  const vis = pos && ed.getScrolledVisiblePosition(pos);
  if (!dom || !vis) return undefined;
  const box = dom.getBoundingClientRect();
  if (vis.top < 0 || vis.top + vis.height > box.height) return undefined;
  return { x: box.left + vis.left, y: box.top + vis.top + vis.height };
}
export const cursors = new Map<string, Cursor>();
export function cursorOf(paneId: string): Cursor {
  let c = cursors.get(paneId);
  if (!c) cursors.set(paneId, (c = { line: 0 }));
  return c;
}

/**
 * Per viewer slot, its diff viewer: which change the cursor is at (1-based,
 * 0 before the first) of how many, and how to move (j/k, header buttons).
 */
export type DiffNavState = { index: number; total: number; go?: (target: "next" | "previous") => void };
export const useDiffNav = create<Record<string, DiffNavState>>(() => ({}));
const noNav: DiffNavState = { index: 0, total: 0 };
export const diffNavOf = (slot: string) => useDiffNav.getState()[slot] ?? noNav;
export const useDiffNavOf = (slot: string) => useDiffNav((s) => s[slot] ?? noNav);
const setNav = (slot: string, n: DiffNavState | undefined) =>
  useDiffNav.setState((s) => {
    const { [slot]: _, ...rest } = s;
    return n ? { ...rest, [slot]: n } : rest;
  }, true);

/**
 * Per viewer slot, the full-YAML search's hits in its text: which one the
 * cursor is on (1-based, 0 elsewhere) of how many, and how to move (n / ⇧N).
 */
export type FindNavState = { index: number; total: number; go?: (dir: 1 | -1) => void };
export const useFindNav = create<Record<string, FindNavState>>(() => ({}));
const noFind: FindNavState = { index: 0, total: 0 };
export const findNavOf = (slot: string) => useFindNav.getState()[slot] ?? noFind;
export const useFindNavOf = (slot: string) => useFindNav((s) => s[slot] ?? noFind);
const setFindNav = (slot: string, n: FindNavState | undefined) =>
  useFindNav.setState((s) => {
    const { [slot]: _, ...rest } = s;
    return n ? { ...rest, [slot]: n } : rest;
  }, true);

/** Per viewer slot, its loaded diff's place in the object's history, for [ / ] (set by the object view). */
/** pinned: stepping to the last keeps it (a rollout history's revisions: the newest isn't the row's own, which an unset version shows). */
export type DiffRange = { to: number; first: number; last: number; pinned?: boolean };
export const useDiffRange = create<Record<string, DiffRange>>(() => ({}));
export const setDiffRange = (slot: string, r: DiffRange | undefined) =>
  useDiffRange.setState((s) => {
    const { [slot]: _, ...rest } = s;
    return r ? { ...rest, [slot]: r } : rest;
  }, true);

/** The slot of what a pane's object view shows now: a decoded value over the object, or the object. */
export const viewSlot = (paneId: string, decoding: boolean) => (decoding ? `${paneId}/decode` : paneId);

/** An entry of the editor's right-click menu (on the line clicked: Monaco moves the cursor there first). */
export interface ContextAction {
  id: string;
  label: string;
  /** Shown with the label, e.g. "⇧H" (Monaco's own keybinding display would intercept the key). */
  key?: string;
  run: () => void;
}

interface Props {
  /** Shown text; with `original` the viewer is a side-by-side diff (original → value). */
  value: string;
  original?: string;
  language?: "yaml" | "json" | "plaintext" | "kubectl-describe";
  label: string;
  /**
   * Whose cursor (YAML or JSON only) and diff navigation it has: a pane's object
   * viewer (the pane id), or what's shown in its place ("<pane>/decode",
   * "<pane>/edit"), so the object's stays as it was under them.
   */
  slot: string;
  /** Takes the keyboard focus on mount (the pane is the focused one). */
  autoFocus?: boolean;
  /** Extra right-click entries (the diff: on its right side). */
  contextActions?: ContextAction[];
  /** A click into it: the pane gets the focus. */
  onFocus?: () => void;
  /**
   * The single viewer's cursor and scroll position, kept across remounts:
   * restored from `state` when it opens, saved into it when it closes (a
   * decode's level, back from a deeper one).
   */
  viewState?: ViewState;
  initialLine?: number;
  /** An object's YAML (the diff: its right side): its references are marked, ⌘-click jumps to one (see useFieldRefs). */
  refs?: FieldRefs;
  /** The object's YAML (single viewer only), only while blame is on (b): each line's field manager in the gutter. */
  blame?: BlameOf;
  /** What the blame found: no managedFields, or why it failed. */
  onBlame?: (s: BlameState) => void;
  /** The pane's full-YAML search (single viewer only): its hits are marked, n / ⇧N step through them, it opens on the first. */
  find?: string;
}

/** What marks an object's references: the pane (Go matches the rules for its kind) and where a ⌘-click goes. */
export interface FieldRefs {
  serverId: string;
  /** ⌘-click on the reference at line (0-based) of text; split: ⇧ was held too. */
  jump: (text: string, line: number, split: boolean) => void;
}

/**
 * Marks the reference values of an object's YAML in an editor (asked from
 * Go for each text shown) and makes them ⌘-clickable: the pointer turns
 * into a hand over one while ⌘ is held. Returns the disposer.
 */
export function markRefs(m: MonacoApi, ed: Monaco.editor.ICodeEditor, refs: FieldRefs): { update: (text: string) => void; dispose: () => void } {
  const marks = ed.createDecorationsCollection();
  let gen = 0;
  let ranges: Monaco.Range[] = [];
  const update = (text: string) => {
    const g = ++gen;
    void bridge()
      .fieldRefs(refs.serverId, text)
      .then(
        (list) => {
          if (g !== gen) return;
          ranges = list.map((r) => new m.Range(r.line + 1, r.col, r.line + 1, r.endCol));
          marks.set(list.map((r, i) => ({ range: ranges[i]!, options: { inlineClassName: "kw-ref", hoverMessage: { value: `${r.label} — ⌘-click: jump · ⇧⌘-click: split · ⌘J: menu` } } })));
        },
        // text that doesn't parse (the editor mid-typing): the old marks would be in the wrong places
        () => g === gen && ((ranges = []), marks.clear()),
      );
  };
  const at = (p: Monaco.Position | null | undefined) => (p ? ranges.find((r) => r.containsPosition(p)) : undefined);
  const subs = [
    ed.onMouseDown((e) => {
      const r = (e.event.metaKey || e.event.ctrlKey) && at(e.target.position);
      if (!r) return;
      e.event.preventDefault();
      e.event.stopPropagation();
      refs.jump(ed.getModel()?.getValue() ?? "", r.startLineNumber - 1, e.event.shiftKey);
    }),
    ed.onMouseMove((e) => ed.getDomNode()?.classList.toggle("kw-ref-hand", (e.event.metaKey || e.event.ctrlKey) && !!at(e.target.position))),
    ed.onMouseLeave(() => ed.getDomNode()?.classList.remove("kw-ref-hand")),
  ];
  return {
    update,
    dispose: () => {
      gen++;
      subs.forEach((d) => d.dispose());
      marks.clear();
    },
  };
}

/**
 * Marks the full-YAML search's hits in an editor and registers n / ⇧N for
 * its slot (see useFindNav). The cursor goes to a hit's start (a selection
 * would be copied, see copyOnSelect).
 */
function searchMarks(m: MonacoApi, ed: Monaco.editor.ICodeEditor, slot: string, query: () => string | undefined) {
  const marks = ed.createDecorationsCollection();
  let hits: FindHit[] = [];
  const at = () => {
    const p = ed.getPosition();
    return { line: (p?.lineNumber ?? 1) - 1, col: (p?.column ?? 1) - 1 };
  };
  const range = (h: FindHit) => new m.Range(h.line + 1, h.start + 1, h.line + 1, h.end + 1);
  const go = (dir: 1 | -1) => {
    const { line, col } = at();
    const h = nextHit(hits, line, col, dir);
    if (!h) return;
    ed.setPosition({ lineNumber: h.line + 1, column: h.start + 1 });
    ed.revealRangeInCenterIfOutsideViewport(range(h));
  };
  let shown = "";
  const sync = () => {
    if (!hits.length) return setFindNav(slot, undefined);
    const { line, col } = at();
    const index = hits.findIndex((h) => h.line === line && h.start <= col && col < h.end) + 1;
    const key = `${index}/${hits.length}`;
    if (key === shown && findNavOf(slot).go) return;
    shown = key;
    setFindNav(slot, { index, total: hits.length, go });
    marks.set(hits.map((h, i) => ({ range: range(h), options: { inlineClassName: i + 1 === index ? "kw-find-hit active" : "kw-find-hit", overviewRuler: { color: { id: "editorOverviewRuler.findMatchForeground" }, position: m.editor.OverviewRulerLane.Center } } })));
  };
  return {
    update: (text: string) => {
      hits = findHits(text, query() ?? "");
      shown = "";
      if (!hits.length) marks.clear();
      sync();
    },
    /** To the first hit, as the viewer opens. */
    first: () => {
      const h = hits[0];
      if (!h) return;
      ed.setPosition({ lineNumber: h.line + 1, column: h.start + 1 });
      ed.revealLineInCenter(h.line + 1);
      sync();
    },
    sync,
    dispose: () => {
      marks.clear();
      setFindNav(slot, undefined);
    },
  };
}

/** A viewer's cursor, scroll position and folds (see Props.viewState). */
export type ViewState = { state?: Monaco.editor.ICodeEditorViewState | Monaco.editor.IDiffEditorViewState | null };

export function addActions(ed: Monaco.editor.IStandaloneCodeEditor, actions: ContextAction[] | undefined) {
  return (actions ?? []).map((a, i) =>
    ed.addAction({ id: a.id, label: a.key ? `${a.label} (${a.key})` : a.label, contextMenuGroupId: "kubewing", contextMenuOrder: i, run: a.run }),
  );
}

/**
 * Read-only Monaco viewer (YAML/JSON/text) or diff viewer of a pane's object
 * view. Updates edit the existing models so Monaco keeps the find widget,
 * cursor, scroll and folds (a newer version, a followed row of the same shape).
 */
export function Viewer({ value, original, language = "yaml", label, slot, autoFocus, contextActions, onFocus, viewState, initialLine, refs, blame, onBlame, find }: Props) {
  const host = useRef<HTMLDivElement>(null);
  // Recreating Monaco for changed menu actions isn't a fresh opening of the viewer.
  const opened = useRef(false);
  const themeGen = useConfig((s) => s.themeGen);
  const mode = original === undefined ? "single" : "diff";
  const wrap = useUI((s) => s.wrap);
  // a cursor for line commands: YAML, or JSON (YAML reads it too: a decoded value's ⏎ deeper)
  const fields = language === "yaml" || language === "json";
  const editor = useRef<{ updateOptions(o: Monaco.editor.IEditorOptions): void; focus(): void }>(undefined);
  // the latest callbacks and texts, for the editor created once per mode
  const live = useRef({ onFocus, value, original, refs, onBlame, find });
  live.current = { onFocus, value, original, refs, onBlame, find };
  // the single viewer's search marks, redone when the search changes
  const refind = useRef<() => void>(undefined);
  const blaming = !!blame && original === undefined;
  // the single viewer's editor and its text, for the blame toggled on and off without a new editor
  const single = useRef<Monaco.editor.ICodeEditor>(undefined);
  const blamed = useRef<ReturnType<typeof showBlame>>(undefined);
  // the latest pane and jump for the marks of the editor created once per mode
  const liveRefs: FieldRefs | undefined = refs && { serverId: refs.serverId, jump: (t, l, sp) => live.current.refs?.jump(t, l, sp) };
  const swap = useRef<(value: string, original?: string) => void>(undefined);

  useEffect(() => {
    let disposed = false;
    let dispose = () => {};
    const cur = cursorOf(slot);
    void loadMonaco().then((m) => {
      if (disposed || !host.current) return;
      defineTheme(m);
      if (mode === "single") {
        const model = m.editor.createModel(live.current.value, language);
        const ed = m.editor.create(host.current, { ...common, ...fontOptions(), ...wordWrap(useUI.getState().wrap), model, ariaLabel: label });
        editor.current = ed;
        single.current = ed;
        const found = searchMarks(m, ed, slot, () => live.current.find);
        refind.current = () => found.update(model.getValue());
        found.update(live.current.value);
        if (viewState?.state) ed.restoreViewState(viewState.state as Monaco.editor.ICodeEditorViewState);
        else if (initialLine !== undefined) { ed.setPosition({ lineNumber: initialLine + 1, column: 1 }); ed.revealLineInCenter(initialLine + 1); }
        else if (!opened.current) {
          foldLastAppliedConfiguration(ed);
          found.first();
        }
        opened.current = true;
        if (autoFocus) ed.focus();
        if (fields) {
          cur.text = live.current.value;
          cur.line = (ed.getPosition()?.lineNumber ?? 1) - 1;
          cur.at = () => cursorPoint(ed);
          cur.place = () => placeOf(ed);
          cur.selected = () => ed.getModel()?.getValueInRange(ed.getSelection()!) ?? "";
        }
        const subs = [
          ed.onDidChangeCursorPosition((e) => {
            if (fields) cur.line = e.position.lineNumber - 1;
            found.sync();
          }),
          ed.onDidFocusEditorText(() => live.current.onFocus?.()),
        ];
        swap.current = (value) => {
          const view = ed.saveViewState();
          updateText(model, value);
          if (view) ed.restoreViewState(view);
          if (fields) cur.text = value;
          found.update(value);
        };
        const acts = addActions(ed, contextActions);
        const uncopy = copyOnSelect(m, ed);
        const marked = liveRefs && markRefs(m, ed, liveRefs);
        marked?.update(live.current.value);
        const swapped = swap.current;
        swap.current = (value) => {
          swapped(value);
          marked?.update(value);
          blamed.current?.update(value);
        };
        setBlaming.current?.();
        dispose = () => {
          uncopy();
          found.dispose();
          refind.current = undefined;
          marked?.dispose();
          blamed.current?.dispose();
          blamed.current = single.current = undefined;
          if (viewState) viewState.state = ed.saveViewState();
          if (cur.text === model.getValue()) cur.text = cur.at = cur.place = cur.selected = undefined;
          acts.forEach((a) => a.dispose());
          subs.forEach((d) => d.dispose());
          ed.dispose();
          model.dispose();
        };
      } else {
        const a = m.editor.createModel(live.current.original ?? "", language);
        const b = m.editor.createModel(live.current.value, language);
        // diffWordWrap follows wordWrap ("inherit")
        const ed = m.editor.createDiffEditor(host.current, { ...common, ...fontOptions(), ...wordWrap(useUI.getState().wrap), renderSideBySide: true, originalEditable: false, ariaLabel: label });
        editor.current = { updateOptions: (o) => ed.updateOptions(o), focus: () => ed.getModifiedEditor().focus() };
        ed.setModel({ original: a, modified: b });
        const mod = ed.getModifiedEditor();
        if (viewState?.state) ed.restoreViewState(viewState.state as Monaco.editor.IDiffEditorViewState);
        if (autoFocus) mod.focus();
        // the right side's cursor line, for "the field at the cursor" (⇧H) in the diff
        if (fields) {
          cur.text = live.current.value;
          cur.line = 0;
          cur.at = () => cursorPoint(mod);
          cur.place = () => placeOf(mod);
        }
        const acts = addActions(mod, contextActions);
        const uncopy = [copyOnSelect(m, mod), copyOnSelect(m, ed.getOriginalEditor())];
        // first line of each change on the modified side (a pure deletion: the line after it)
        const starts = () => (ed.getLineChanges() ?? []).map((c) => c.modifiedStartLineNumber || c.modifiedEndLineNumber + 1);
        const go = (t: "next" | "previous") => ed.goToDiff(t);
        const sync = () => {
          const s = starts();
          setNav(slot, { total: s.length, index: changeIndex(s, mod.getPosition()?.lineNumber ?? 1), go });
        };
        let first = true;
        const subs = [
          ed.onDidUpdateDiff(() => {
            // the diff is computed async: land on the first change once it's there (unless it's back where it was)
            if (first && starts().length && !viewState?.state) ed.goToDiff("next");
            first = false;
            sync();
          }),
          mod.onDidChangeCursorPosition((e) => {
            if (fields) cur.line = e.position.lineNumber - 1;
            sync();
          }),
          mod.onDidFocusEditorText(() => live.current.onFocus?.()),
          ed.getOriginalEditor().onDidFocusEditorText(() => live.current.onFocus?.()),
        ];
        swap.current = (value, original) => {
          const view = ed.saveViewState();
          updateText(a, original ?? "");
          updateText(b, value);
          if (view) ed.restoreViewState(view);
          if (fields) cur.text = value;
        };
        setNav(slot, { index: 0, total: 0, go });
        const marked = liveRefs && markRefs(m, mod, liveRefs);
        marked?.update(live.current.value);
        const swapped = swap.current;
        if (marked)
          swap.current = (value, original) => {
            swapped(value, original);
            marked.update(value);
          };
        dispose = () => {
          uncopy.forEach((u) => u());
          marked?.dispose();
          if (viewState) viewState.state = ed.saveViewState();
          if (cur.text === b.getValue()) cur.text = cur.at = cur.place = cur.selected = undefined;
          acts.forEach((x) => x.dispose());
          subs.forEach((d) => d.dispose());
          setNav(slot, undefined);
          ed.dispose();
          a.dispose();
          b.dispose();
        };
      }
    });
    return () => {
      disposed = true;
      editor.current = undefined;
      swap.current = undefined;
      dispose();
    };
  }, [slot, language, mode, contextActions?.map((a) => a.id).join(), refs?.serverId]);

  // another text in the same viewer (the first is the one it was created with)
  const shown = useRef({ value, original });
  useEffect(() => {
    if (shown.current.value === value && shown.current.original === original) return;
    shown.current = { value, original };
    swap.current?.(value, original);
  }, [value, original]);
  useEffect(() => refind.current?.(), [find]);

  // the pane focused again (a click on its header, ⌘⌥arrows): the keys go to the viewer
  // and while it should have them, the dock gives them back after a layout change took them (see focus.ts)
  useEffect(() => {
    if (!autoFocus) return;
    editor.current?.focus();
    return claimFocus(() => editor.current?.focus());
  }, [autoFocus]);

  // toggling wrap keeps the editor (cursor, scroll position)
  useEffect(() => editor.current?.updateOptions(wordWrap(wrap)), [wrap]);

  // blame on / off (b), and for another row: the gutter of the same editor
  const setBlaming = useRef<() => void>(undefined);
  setBlaming.current = () => {
    const ed = single.current;
    blamed.current?.dispose();
    blamed.current = undefined;
    if (!ed || !blaming || !blame) return live.current.onBlame?.({});
    blamed.current = showBlame(ed, blame, (st) => live.current.onBlame?.(st));
    blamed.current.update(ed.getModel()?.getValue() ?? "");
  };
  useEffect(() => setBlaming.current?.(), [blaming, blame?.serverId, blame?.key]);

  useEffect(() => {
    if (themeGen)
      void loadMonaco().then((m) => {
        defineTheme(m);
        if (editor.current) updateFont(m, editor.current);
      });
  }, [themeGen]);

  return <div ref={host} data-viewer={mode} data-wrap={wrap} className="h-full w-full" />;
}

/** A refresh mustn't detach the model (resets find) or flush it (resets folds). */
function updateText(model: Monaco.editor.ITextModel, value: string) {
  const before = model.getValue();
  if (before === value) return;
  const r = changedRange(before, value);
  model.applyEdits([{
    range: { startLineNumber: r.from + 1, startColumn: 1, endLineNumber: r.to + 1, endColumn: model.getLineMaxColumn(r.to + 1) },
    text: r.text,
  }]);
}
