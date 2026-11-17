import type { Terminal as XTerm } from "@xterm/xterm";
import { bridge } from "../store/store";
import { useConfig } from "../store/config";

/** config.yaml terminal.pasteOnRightClick, read live: a reloaded config applies to open panes at once. */
const enabled = () => !!useConfig.getState().config?.config.terminal?.pasteOnRightClick;

/**
 * Paste on right-click (terminal.pasteOnRightClick): a right-click in the
 * shell pastes the clipboard, as xterm's own paste does (bracketed paste when
 * the shell asks for it). Listened to in the capture phase on a wrapper of the
 * xterm element, so xterm's own right-click handling (selecting the word under
 * the pointer on macOS) doesn't run. A program that tracks the mouse (vim,
 * tmux, htop with mouse on) gets the click instead, as xterm reports it.
 * Returns the cleanup.
 */
export function pasteOnRightClick(t: XTerm, el: HTMLElement): () => void {
  const menu = (e: MouseEvent) => {
    if (!enabled() || t.modes.mouseTrackingMode !== "none") return;
    e.preventDefault();
    e.stopPropagation();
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
