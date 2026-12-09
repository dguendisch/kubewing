import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { dragRect, fitRect, type Edge, type MinSize, type Rect } from "./resize";

/** A dialog's last resized rect, by dialog: the next one opens like it (for the session). */
const remembered = new Map<string, Rect>();

const GRIPS: { edge: Edge; className: string }[] = [
  { edge: "n", className: "-top-1 left-3 right-3 h-2 cursor-ns-resize" },
  { edge: "s", className: "-bottom-1 left-3 right-3 h-2 cursor-ns-resize" },
  { edge: "w", className: "-left-1 top-3 bottom-3 w-2 cursor-ew-resize" },
  { edge: "e", className: "-right-1 top-3 bottom-3 w-2 cursor-ew-resize" },
  { edge: "nw", className: "-top-1 -left-1 size-4 cursor-nwse-resize" },
  { edge: "se", className: "-bottom-1 -right-1 size-4 cursor-nwse-resize" },
  { edge: "ne", className: "-top-1 -right-1 size-4 cursor-nesw-resize" },
  { edge: "sw", className: "-bottom-1 -left-1 size-4 cursor-nesw-resize" },
];

/**
 * An absolutely placed dialog resized like a window: its edges and corners
 * drag (the opposite ones stay put, within its parent), a double-click on one
 * puts the default size back. `rect` is undefined at the default size: the
 * dialog places itself (its classes); once resized `style` places it. The
 * size is kept per `name` for the session. `grips` go inside the dialog.
 */
export function useResizable<T extends HTMLElement = HTMLDivElement>(name: string, min: MinSize) {
  const root = useRef<T>(null);
  const [rect, setRect] = useState<Rect | undefined>(() => remembered.get(name));
  const drag = useRef<{ edge: Edge; x: number; y: number; start: Rect; pw: number; ph: number } | undefined>(undefined);
  useEffect(() => {
    if (rect) remembered.set(name, rect);
    else remembered.delete(name);
  }, [name, rect]);
  // fitted back into its parent after the window shrank (now, or while the dialog was closed)
  const refit = () => {
    const parent = root.current?.offsetParent as HTMLElement | null;
    if (parent) setRect((r) => r && fitRect(r, parent.clientWidth, parent.clientHeight));
  };
  useLayoutEffect(refit);
  useEffect(() => {
    window.addEventListener("resize", refit);
    return () => window.removeEventListener("resize", refit);
  }, []);

  const style: CSSProperties | undefined = rect ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h } : undefined;
  const grips = GRIPS.map(({ edge, className }) => (
    <div
      key={edge}
      aria-hidden
      data-grip={edge}
      title="Drag to resize · double-click for the default size"
      className={`absolute z-10 touch-none ${className}`}
      onPointerDown={(e) => {
        const el = root.current;
        const parent = el?.offsetParent as HTMLElement | null;
        if (e.button !== 0 || !e.isPrimary || !el || !parent) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const box = el.getBoundingClientRect();
        const base = parent.getBoundingClientRect();
        const start = { x: box.left - base.left - parent.clientLeft, y: box.top - base.top - parent.clientTop, w: box.width, h: box.height };
        drag.current = { edge, x: e.clientX, y: e.clientY, start, pw: parent.clientWidth, ph: parent.clientHeight };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        setRect(dragRect(d.start, d.edge, e.clientX - d.x, e.clientY - d.y, min, d.pw, d.ph));
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
      onDoubleClick={() => setRect(undefined)}
    />
  ));
  return { root, rect, style, grips };
}
