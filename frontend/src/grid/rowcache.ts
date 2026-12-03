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
