import { useEffect, type RefObject } from "react";
import { setUI } from "../store/store";
import * as S from "../store/state";

/**
 * A menu's dismissal: a press anywhere outside it closes it (if it's still
 * the overlay); the press goes on to what's under it.
 */
export function usePressAway(el: RefObject<HTMLElement | null>, kind: S.Overlay["kind"], open = true) {
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (e.target instanceof Node && el.current?.contains(e.target)) return;
      setUI((s) => (s.overlay?.kind === kind ? S.closeOverlay(s) : s));
    };
    window.addEventListener("mousedown", away, { capture: true });
    return () => window.removeEventListener("mousedown", away, { capture: true });
  }, [kind, open]);
}
