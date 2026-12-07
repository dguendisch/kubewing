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
  const r = copyOnRelease(() => (t.hasSelection() ? t.getSelection() : ""), enabled);
  const down = (e: MouseEvent) => r.press(e.button === 0);
  el.addEventListener("mousedown", down);
  return () => {
    el.removeEventListener("mousedown", down);
    r.dispose();
  };
}

/** ⌘A: selects all of t's text; with copy on select it's copied, as a mouse selection is. */
export function selectAll(t: Emulator) {
  t.selectAll();
  if (enabled() && t.hasSelection()) void bridge().copyText(t.getSelection()).catch(() => {});
}

/**
 * Copies selected() when the left button is released after press(true), if enabled() then.
 * Shared by terminals and Monaco views (editor.copyOnSelect).
 */
export function copyOnRelease(selected: () => string, enabled: () => boolean): { press(left: boolean): void; dispose(): void } {
  let pressed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // on the window, captured: a drag may end outside the pane (the selection goes on then too),
  // and pointerup, as Monaco captures the pointer and cancels the mouse events
  const up = (e: PointerEvent) => {
    if (!pressed || e.button !== 0) return;
    pressed = false;
    if (!enabled()) return;
    // after the view's own handlers have finished the selection
    timer = setTimeout(() => {
      const text = selected();
      if (text) bridge().copyText(text).catch(() => {});
    });
  };
  window.addEventListener("pointerup", up, true);
  return {
    press: (left) => {
      pressed = left;
    },
    dispose: () => {
      clearTimeout(timer);
      window.removeEventListener("pointerup", up, true);
    },
  };
}
