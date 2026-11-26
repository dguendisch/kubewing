import type { Emulator } from "./Emulator";
import { bridge } from "../store/store";
import { useConfig } from "../store/config";

/** config.yaml terminal.pasteOnRightClick, read live: a reloaded config applies to open panes at once. */
const enabled = () => !!useConfig.getState().config?.config.terminal?.pasteOnRightClick;

/**
 * Paste on right-click (terminal.pasteOnRightClick): a right-click in the
 * shell pastes the clipboard, with bracketed paste when the shell asks for it.
 * A program that tracks the mouse gets the click instead.
 * Returns the cleanup.
 */
export function pasteOnRightClick(t: Emulator, el: HTMLElement): () => void {
  const menu = (e: MouseEvent) => {
    if (!enabled() || t.hasMouseTracking()) return;
    e.preventDefault();
    e.stopPropagation();
    t.focus();
    bridge()
      .pasteText()
      .then((text) => {
        if (text) t.paste(text);
      })
      .catch(() => {});
  };
  el.addEventListener("contextmenu", menu, true);
  return () => el.removeEventListener("contextmenu", menu, true);
}
