import type { ColumnInfo, Frame, RowData, Status } from "../transport/types";

/** Client-side mirror of the server viewport window. Pure; see rowcache.test.ts. */
export interface PaneData {
  seq: number;
  columns: ColumnInfo[];
  total: number;
  offset: number;
  order: string[];
  rows: Map<string, RowData>;
  status: Status;
}

export const emptyPane = (): PaneData => ({
  seq: 0,
  columns: [],
  total: 0,
  offset: 0,
  order: [],
  rows: new Map(),
  status: { synced: false, objects: 0 },
});

/** Applies a frame following the contract in internal/view/frame.go. */
export function applyFrame(prev: PaneData, f: Frame): PaneData {
  if (f.seq <= prev.seq) return prev; // stale/duplicate
  const rows = f.columns ? new Map<string, RowData>() : new Map(prev.rows);
  for (const r of f.rows ?? []) rows.set(r.key, r);
  const inWindow = new Set(f.order);
  for (const k of rows.keys()) if (!inWindow.has(k)) rows.delete(k);
  return {
    seq: f.seq,
    columns: f.columns ?? prev.columns,
    total: f.total,
    offset: f.offset,
    order: f.order,
    rows,
    status: f.status ?? prev.status,
  };
}

/** Row at absolute index, or undefined when outside the window. */
export function rowAt(p: PaneData, index: number): RowData | undefined {
  const k = p.order[index - p.offset];
  return k === undefined ? undefined : p.rows.get(k);
}

/** Key at absolute index, or undefined when outside the window. */
export const keyAt = (p: PaneData, index: number): string | undefined => p.order[index - p.offset];

/**
 * Where a selection goes as a frame moves rows: it stays on its row (cursor,
 * a key), not at its index. cursor undefined: not known yet, taken from the
 * row at the index; null: held (the index alone counts). lookup: the row left
 * the window (moved far, or gone), only Go knows where it is.
 */
export function followCursor(prev: PaneData, next: PaneData, selected: number, cursor: string | null | undefined): { selected?: number; cursor?: string; lookup?: true } {
  if (cursor === null) return {};
  const at = keyAt(next, selected);
  if (cursor === undefined) return at ? { cursor: at } : {};
  if (at === cursor) return {};
  const i = next.order.indexOf(cursor);
  if (i >= 0) return { selected: next.offset + i };
  // scrolled away from the selection: nothing on screen to tell where it went
  if (at === undefined && keyAt(prev, selected) !== cursor) return {};
  return { lookup: true };
}

/** What age cells count from: the moment shown while in the past (time travel), else now. */
export function nowOf(p: PaneData): number {
  return p.status.at ? Date.parse(p.status.at) : Date.now();
}

/**
 * A column move: perm[newIndex] = oldIndex, the column at from put at to (as
 * Glide reports a header drag).
 */
export function columnMove(n: number, from: number, to: number): number[] {
  const perm = [...Array(n).keys()];
  const [moved] = perm.splice(from, 1);
  perm.splice(to, 0, moved!);
  return perm;
}

/** A row's cells (and what's keyed by their index) in a column move's order. */
export function permuteRow(r: RowData, perm: number[]): RowData {
  const at = new Map(perm.map((old, i) => [old, i]));
  const out: RowData = { ...r, cells: perm.map((old) => r.cells[old] ?? "") };
  if (r.tooltips) out.tooltips = Object.fromEntries(Object.entries(r.tooltips).map(([k, v]) => [at.get(Number(k)) ?? Number(k), v]));
  if (r.changed) out.changed = r.changed.map((c) => at.get(c) ?? c);
  return out;
}

/** The pane's columns and cached rows in a column move's order, until Go's next frame with columns has it. */
export function permuteColumns(p: PaneData, perm: number[]): PaneData {
  if (perm.length !== p.columns.length) return p;
  const rows = new Map<string, RowData>();
  for (const [k, r] of p.rows) rows.set(k, permuteRow(r, perm));
  return { ...p, columns: perm.map((old) => p.columns[old]!), rows };
}

/** The permutation undoing perm. */
export const inversePerm = (perm: number[]): number[] => {
  const inv: number[] = [];
  perm.forEach((old, i) => (inv[old] = i));
  return inv;
};
