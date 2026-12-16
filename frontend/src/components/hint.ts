import type { MouseEvent, RefObject } from "react";
import type { CellTooltipHandle } from "../grid/CellTooltip";

/**
 * A control's hint in the app's hover card instead of a native title: the
 * passive variant (no header bar, no Copy all, gone once the pointer leaves),
 * below or above the control. Spread onto the control. Asked for on every
 * move over it, not only on entering: a control that appears under the
 * pointer (a line's buttons, shown once it's highlighted) may never see an
 * enter, and a repeated ask for the same box just keeps the card.
 */
export const hintProps = (hints: RefObject<CellTooltipHandle | null>, text: string) => ({
  onMouseMove: (e: MouseEvent<HTMLElement>) => hints.current?.show(text, e.currentTarget.getBoundingClientRect(), { interactive: false }),
  onMouseLeave: () => hints.current?.leave(),
});
