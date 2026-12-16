import type { HTMLAttributes, ReactNode, RefObject } from "react";
import type { CellTooltipHandle } from "../grid/CellTooltip";

/** Whether an element's text is cut off (an ellipsis): measured now. */
export const isCut = (el: HTMLElement) => el.scrollWidth > el.clientWidth;

/**
 * A one-line span cut off with an ellipsis that shows its whole text in the
 * given hover card, only while it's cut off: measured on each move, so resizing
 * needs no observer. Cut off, an empty title keeps an ancestor's native one
 * from showing over the card; untruncated, that one shows.
 */
export function Clipped({ text, tooltip, className = "", children, ...rest }: { text: string; tooltip: RefObject<CellTooltipHandle | null>; className?: string; children?: ReactNode } & Omit<HTMLAttributes<HTMLSpanElement>, "title" | "children">) {
  return (
    <span
      {...rest}
      className={`min-w-0 truncate ${className}`}
      onMouseMove={(e) => {
        const el = e.currentTarget;
        if (isCut(el)) {
          el.title = "";
          tooltip.current?.show(text, el.getBoundingClientRect());
        } else {
          el.removeAttribute("title");
          tooltip.current?.leave();
        }
        rest.onMouseMove?.(e);
      }}
      onMouseLeave={(e) => {
        tooltip.current?.leave();
        rest.onMouseLeave?.(e);
      }}
    >
      {children ?? text}
    </span>
  );
}
