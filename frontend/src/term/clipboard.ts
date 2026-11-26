import { bridge } from "../store/store";
import type { Emulator } from "./Emulator";

/** The native app's clipboard works without browser clipboard permissions. */
export function clipboardKey(t: Emulator, e: KeyboardEvent): boolean {
  if (!e.metaKey || e.altKey || e.ctrlKey) return false;
  if (e.code === "KeyC" && t.hasSelection()) {
    void bridge().copyText(t.getSelection()).catch(() => {});
    return true;
  }
  if (e.code === "KeyV" && !t.options.disableStdin) {
    void bridge().pasteText().then((text) => t.paste(text)).catch(() => {});
    return true;
  }
  return false;
}
