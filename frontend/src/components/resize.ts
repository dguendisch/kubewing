/** A dialog's place and size once resized, in px within its parent. */
export type Rect = { x: number; y: number; w: number; h: number };
export type MinSize = { w: number; h: number };

/** The edges a grab zone moves: one side, or two for a corner. */
export type Edge = "n" | "s" | "w" | "e" | "nw" | "ne" | "sw" | "se";

/** One axis of a drag: the moved edge follows the pointer, the opposite one stays put, within 0..max. */
function span(start: number, size: number, delta: number, low: boolean, high: boolean, min: number, max: number): [number, number] {
  if (high) return [start, Math.max(Math.min(min, max - start), Math.min(size + delta, max - start))];
  if (!low) return [start, size];
  const end = start + size;
  const from = Math.max(0, Math.min(start + delta, end - min));
  return [from, end - from];
}

/** The rect after dragging `edge` by dx, dy from `start`, in a parent of pw × ph. */
export function dragRect(start: Rect, edge: Edge, dx: number, dy: number, min: MinSize, pw: number, ph: number): Rect {
  const [x, w] = span(start.x, start.w, dx, edge.includes("w"), edge.includes("e"), min.w, pw);
  const [y, h] = span(start.y, start.h, dy, edge.includes("n"), edge.includes("s"), min.h, ph);
  return { x, y, w, h };
}

/** The rect fitted into a parent of pw × ph (after the window shrank); `r` itself if it fits. */
export function fitRect(r: Rect, pw: number, ph: number): Rect {
  const w = Math.min(r.w, pw);
  const h = Math.min(r.h, ph);
  const x = Math.max(0, Math.min(r.x, pw - w));
  const y = Math.max(0, Math.min(r.y, ph - h));
  // the same rect when it fits: callers set it in an effect without looping
  return x === r.x && y === r.y && w === r.w && h === r.h ? r : { x, y, w, h };
}
