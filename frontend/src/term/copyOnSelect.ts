import type { Emulator } from "./Emulator";
import { bridge } from "../store/store";
import { useConfig } from "../store/config";

/** config.yaml terminal.copyOnSelect, read live: a reloaded config applies to open panes at once. */
const enabled = () => !!useConfig.getState().config?.config.terminal?.copyOnSelect;

/**
 * Copy on select (terminal.copyOnSelect): a mouse selection in the terminal goes to the clipboard
 * when the button is released. That covers a drag, a double-click word and a triple-click line.
 * Find highlights are separate from mouse selection and never copy.
 * Returns the cleanup.
 */
export function copyOnSelect(t: Emulator, el: HTMLElement): () => void {
  let pressed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const down = (e: MouseEvent) => {
    pressed = e.button === 0;
  };
  // on the window: a drag may end outside the pane (terminal keeps selecting then too)
  const up = (e: MouseEvent) => {
    if (!pressed || e.button !== 0) return;
    pressed = false;
    if (!enabled()) return;
    // after terminal's own mouseup handler has finished the selection
    timer = setTimeout(() => {
      const text = t.hasSelection() ? t.getSelection() : "";
      if (text) bridge().copyText(text).catch(() => {});
    });
  };
  el.addEventListener("mousedown", down);
  window.addEventListener("mouseup", up);
  return () => {
    clearTimeout(timer);
    el.removeEventListener("mousedown", down);
    window.removeEventListener("mouseup", up);
  };
}
