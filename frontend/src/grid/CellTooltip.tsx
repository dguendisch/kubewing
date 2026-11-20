import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { placeMenu, type Box } from "../actions/anchor";

export interface CellTooltipHandle {
  show(text: string, bounds: Box): void;
  hide(): void;
}

/** A visible overlay instead of a browser title attribute on the canvas wrapper.
 * Its own state keeps pointer movement and detail updates out of the table's render loop. */
export function CellTooltip({ ref }: { ref: Ref<CellTooltipHandle> }) {
  const [tip, setTip] = useState<{ text: string; bounds: Box }>();
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const element = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({
    show(text, bounds) {
      setTip((prev) => prev?.text === text && prev.bounds.x === bounds.x && prev.bounds.y === bounds.y && prev.bounds.width === bounds.width && prev.bounds.height === bounds.height ? prev : { text, bounds });
    },
    hide() { setTip(undefined); },
  }), []);
  useLayoutEffect(() => {
    if (!tip || !element.current) return;
    const size = { width: element.current.offsetWidth, height: element.current.offsetHeight };
    const win = { width: window.innerWidth, height: window.innerHeight };
    setPosition(placeMenu({ kind: "row", row: tip.bounds, viewport: { x: 0, y: 0, ...win } }, size, win, 8));
  }, [tip]);
  if (!tip) return null;
  return createPortal(
    <div
      ref={element}
      role="tooltip"
      className="pointer-events-none fixed z-50 max-h-[calc(100vh-16px)] max-w-[min(40rem,calc(100vw-16px))] overflow-hidden rounded border border-border bg-bg-elev px-3 py-2 text-small whitespace-pre-wrap break-words text-fg shadow-dialog"
      style={{ left: position.x, top: position.y }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
