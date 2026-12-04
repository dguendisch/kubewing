import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { useConfig } from "../store/config";
import { copyOnRelease } from "../term/copyOnSelect";
import type { MonacoApi } from "./load";

/** config.yaml editor.copyOnSelect, read live: a reloaded config applies to open views at once. */
const enabled = () => !!useConfig.getState().config?.config.editor?.copyOnSelect;

/**
 * Copy on select (editor.copyOnSelect) in a Monaco view: a mouse selection in the text (a drag,
 * a double-click word, a triple-click line, an ⌥ column drag) goes to the clipboard on release.
 * Presses on the gutter (blame names), widgets (find) or scrollbars and keyboard selections don't copy.
 * Returns the cleanup.
 */
export function copyOnSelect(m: MonacoApi, ed: Monaco.editor.ICodeEditor): () => void {
  const inText = [m.editor.MouseTargetType.CONTENT_TEXT, m.editor.MouseTargetType.CONTENT_EMPTY];
  const selected = () => {
    const model = ed.getModel();
    if (!model) return "";
    const ranges = [...(ed.getSelections() ?? [])].sort(m.Range.compareRangesUsingStarts);
    return ranges.map((r) => model.getValueInRange(r)).filter(Boolean).join(model.getEOL());
  };
  const r = copyOnRelease(selected, enabled);
  const sub = ed.onMouseDown((e) => r.press(e.event.leftButton && inText.includes(e.target.type)));
  return () => {
    sub.dispose();
    r.dispose();
  };
}
