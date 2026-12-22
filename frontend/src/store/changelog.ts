import { create } from "zustand";
import type { ChangeLog, ChangeLogEntry } from "../transport/types";

/** A change log pane's list as last loaded (the pane loads it, the keys move in it). */
export interface LoadedLog extends Omit<ChangeLog, "same"> {
  /** Its table's pane is closed: the list stays as it was. */
  gone?: boolean;
}

export const useChangeLogs = create<{
  /** By the log's own pane id. */
  byPane: Record<string, LoadedLog>;
  /** Bumped to load now instead of at the next look (its table was just moved in time). */
  look: number;
}>(() => ({ byPane: {}, look: 0 }));

export function setChangeLog(paneId: string, log: LoadedLog | undefined) {
  useChangeLogs.setState((s) => {
    const byPane = { ...s.byPane };
    if (log) byPane[paneId] = log;
    else delete byPane[paneId];
    return { byPane };
  });
}

export const lookAgain = () => useChangeLogs.setState((s) => ({ look: s.look + 1 }));

/** The list after an answer: an unchanged one brings only the table's moment and the recording's state. Pure. */
export function answered(prev: LoadedLog | undefined, a: ChangeLog): LoadedLog {
  const { same, ...rest } = a;
  return same && prev ? { ...rest, total: prev.total, entries: prev.entries } : rest;
}

/** An entry, wherever newer ones have moved it. */
export interface EntryRef {
  at: string;
  key: string;
}

/** Where the highlighted entry is; none (or gone): the newest. Pure. */
export function indexOf(entries: ChangeLogEntry[], cur: EntryRef | undefined): number {
  return cur ? Math.max(0, entries.findIndex((e) => e.at === cur.at && e.key === cur.key)) : 0;
}

/** The entry `by` rows from the highlighted one (or the first / last). Pure. */
export function moved(entries: ChangeLogEntry[], cur: EntryRef | undefined, by: number | "first" | "last"): EntryRef | undefined {
  const last = entries.length - 1;
  if (last < 0) return undefined;
  const i = by === "first" ? 0 : by === "last" ? last : Math.max(0, Math.min(last, indexOf(entries, cur) + by));
  return { at: entries[i]!.at, key: entries[i]!.key };
}

/** The entries in view of a list scrolled to top, with some around them: [from, to). Pure. */
export function windowOf(total: number, top: number, height: number, row: number, over = 10): [number, number] {
  const from = Math.max(0, Math.floor(top / row) - over);
  return [Math.min(from, total), Math.min(total, Math.ceil((top + height) / row) + over)];
}
