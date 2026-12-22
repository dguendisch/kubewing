import { describe, expect, it } from "vitest";
import type { ChangeLogEntry } from "../transport/types";
import { answered, indexOf, moved, windowOf } from "./changelog";

const e = (at: string, key: string): ChangeLogEntry => ({ at, key, name: key, what: "changed" });
const log = [e("3", "a"), e("2", "b"), e("2", "a"), e("1", "a")];

describe("the change log's highlight", () => {
  it("stays on its entry, also at a shared moment; gone or unset it's the newest", () => {
    expect(indexOf(log, { at: "2", key: "a" })).toBe(2);
    expect(indexOf([e("4", "b"), ...log], { at: "2", key: "a" })).toBe(3);
    expect(indexOf(log, { at: "9", key: "a" })).toBe(0);
    expect(indexOf(log, undefined)).toBe(0);
  });
  it("moves within the entries", () => {
    expect(moved(log, undefined, 1)).toEqual({ at: "2", key: "b" });
    expect(moved(log, { at: "2", key: "b" }, -20)).toEqual({ at: "3", key: "a" });
    expect(moved(log, undefined, "last")).toEqual({ at: "1", key: "a" });
    expect(moved([], undefined, 1)).toBeUndefined();
  });
  it("draws what's in view and some around it", () => {
    expect(windowOf(1000, 2000, 200, 20)).toEqual([90, 120]);
    expect(windowOf(5, 0, 200, 20)).toEqual([0, 5]);
    expect(windowOf(0, 0, 200, 20)).toEqual([0, 0]);
  });
});

describe("an answer", () => {
  it("replaces the list; an unchanged one only the table's moment and the recording", () => {
    const first = answered(undefined, { rev: "1", total: 9, entries: log, recording: true, at: "3" });
    expect(first).toEqual({ rev: "1", total: 9, entries: log, recording: true, at: "3" });
    expect(answered(first, { rev: "1", same: true, total: 0, entries: [], keptFrom: "1", keptTo: "3" })).toEqual({ rev: "1", total: 9, entries: log, keptFrom: "1", keptTo: "3" });
  });
});
