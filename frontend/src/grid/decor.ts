import type { CellLayout } from "./cells";
import type { Style } from "../store/style";

/** How far a state marker moves its cell's text to the right. */
export const markerInset = 10;
/** The READY bar's widest extent and the gap after the text. */
const barMax = 44;
const barGap = 6;

/** What a cell draws besides its text under a theme's style: READY's bar or a state marker (not both). Pure. */
export function decor(l: CellLayout, s: Pick<Style, "ready" | "stateMarker">): { bar: boolean; marker: boolean } {
  const bar = s.ready === "bar" && !!l.ready;
  return { bar, marker: s.stateMarker === "diamond" && !!l.state && !bar && l.align === "left" };
}

/** Where a left-aligned cell's text starts, from the cell's left edge: the padding, and a marker's room. Pure. */
export function textInset(l: CellLayout, s: Pick<Style, "ready" | "stateMarker">, pad: number): number {
  return pad + (decor(l, s).marker ? markerInset : 0);
}

/**
 * The READY bar's segments within width, left to right: one per container
 * (up to 10, 2px apart), else one bar filled by the ready share. Pure.
 */
export function readySegments(n: number, of: number, width: number): { x: number; width: number; fill: number }[] {
  if (of > 10) return [{ x: 0, width, fill: Math.min(1, n / of) }];
  const gap = 2;
  const w = (width - (of - 1) * gap) / of;
  return Array.from({ length: of }, (_, i) => ({ x: i * (w + gap), width: w, fill: i < n ? 1 : 0 }));
}

/** The bar's place after the text, or undefined where the cell has no room for it. Pure. */
export function barBox(textEnd: number, cellRight: number, pad: number): { x: number; width: number } | undefined {
  const x = textEnd + barGap;
  const width = Math.min(barMax, cellRight - pad - x);
  return width >= 12 ? { x, width } : undefined;
}

/** A diamond centered at (cx, y), in the current fill style. */
export function drawMarker(ctx: CanvasRenderingContext2D, cx: number, y: number) {
  const r = 3;
  ctx.beginPath();
  ctx.moveTo(cx, y - r);
  ctx.lineTo(cx + r, y);
  ctx.lineTo(cx, y + r);
  ctx.lineTo(cx - r, y);
  ctx.closePath();
  ctx.fill();
}

/** READY's bar: filled segments in fill, the others in empty. */
export function drawReadyBar(ctx: CanvasRenderingContext2D, box: { x: number; width: number }, y: number, ready: { n: number; of: number }, fill: string, empty: string) {
  const h = 6;
  const top = Math.round(y - h / 2);
  for (const s of readySegments(ready.n, ready.of, box.width)) {
    ctx.fillStyle = empty;
    ctx.fillRect(box.x + s.x, top, s.width, h);
    if (s.fill > 0) {
      ctx.fillStyle = fill;
      ctx.fillRect(box.x + s.x, top, s.width * s.fill, h);
    }
  }
}
