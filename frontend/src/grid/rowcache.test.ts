import { describe, expect, it } from "vitest";
import { applyFrame, columnMove, emptyPane, followCursor, inversePerm, nowOf, permuteColumns, rowAt } from "./rowcache";

const cols = [{ name: "NAME" }];

describe("applyFrame", () => {
  it("applies initial frame and deltas", () => {
    let p = applyFrame(emptyPane(), {
      seq: 1, columns: cols, total: 2, offset: 0, order: ["a", "b"],
      rows: [{ key: "a", cells: ["a"] }, { key: "b", cells: ["b"] }],
      status: { synced: true, objects: 2 },
    });
    expect(rowAt(p, 1)?.cells).toEqual(["b"]);
    p = applyFrame(p, { seq: 2, total: 2, offset: 0, order: ["b", "a"], rows: [{ key: "a", cells: ["a2"], changed: [0] }] });
    expect(rowAt(p, 0)?.key).toBe("b");
    expect(rowAt(p, 1)?.cells).toEqual(["a2"]);
    expect(p.status.synced).toBe(true); // status carried over
  });

  it("drops rows leaving the window and ignores stale frames", () => {
    let p = applyFrame(emptyPane(), {
      seq: 5, columns: cols, total: 3, offset: 0, order: ["a", "b"],
      rows: [{ key: "a", cells: ["a"] }, { key: "b", cells: ["b"] }],
    });
    p = applyFrame(p, { seq: 6, total: 3, offset: 1, order: ["b", "c"], rows: [{ key: "c", cells: ["c"] }] });
    expect([...p.rows.keys()].sort()).toEqual(["b", "c"]);
    expect(rowAt(p, 0)).toBeUndefined();
    expect(rowAt(p, 2)?.key).toBe("c");
    expect(applyFrame(p, { seq: 4, total: 0, offset: 0, order: [] })).toBe(p);
  });

  it("columns reset the cache", () => {
    let p = applyFrame(emptyPane(), { seq: 1, columns: cols, total: 1, offset: 0, order: ["a"], rows: [{ key: "a", cells: ["a"] }] });
    p = applyFrame(p, { seq: 2, columns: [{ name: "X" }], total: 1, offset: 0, order: ["a"], rows: [{ key: "a", cells: ["x"] }] });
    expect(rowAt(p, 0)?.cells).toEqual(["x"]);
    expect(p.columns[0]?.name).toBe("X");
  });

  it("ages count from the moment shown while in the past", () => {
    const at = "2026-01-01T12:00:00Z";
    const past = applyFrame(emptyPane(), { seq: 1, total: 0, offset: 0, order: [], status: { synced: true, objects: 0, at } });
    expect(nowOf(past)).toBe(Date.parse(at));
    const live = applyFrame(past, { seq: 2, total: 0, offset: 0, order: [], status: { synced: true, objects: 0 } });
    expect(Math.abs(nowOf(live) - Date.now())).toBeLessThan(1000);
  });
});

describe("followCursor", () => {
  const frame = (order: string[], offset = 0, total = order.length) => applyFrame(emptyPane(), { seq: 1, total, offset, order });
  const prev = frame(["a", "b", "c"]);

  it("stays on its row as rows come, go and move", () => {
    expect(followCursor(prev, frame(["new", "a", "b", "c"]), 1, "b")).toEqual({ selected: 2 });
    expect(followCursor(prev, frame(["b", "c"]), 1, "b")).toEqual({ selected: 0 });
    expect(followCursor(prev, frame(["c", "a", "b"]), 1, "b")).toEqual({ selected: 2 });
    expect(followCursor(prev, frame(["x", "b", "y"], 10, 20), 1, "b")).toEqual({ selected: 11 });
    expect(followCursor(prev, frame(["a", "b", "c", "d"]), 1, "b")).toEqual({});
  });

  it("asks Go once its row left the window, unless the selection was out of it already", () => {
    expect(followCursor(prev, frame(["a", "c"]), 1, "b")).toEqual({ lookup: true });
    expect(followCursor(prev, frame(["x", "y"], 0, 9), 2, "c")).toEqual({ lookup: true });
    expect(followCursor(frame(["a", "b"], 0, 50), frame(["a", "x"], 0, 50), 40, "far")).toEqual({});
  });

  it("takes the row at the index while unknown; holds while null", () => {
    expect(followCursor(emptyPane(), prev, 1, undefined)).toEqual({ cursor: "b" });
    expect(followCursor(emptyPane(), prev, 7, undefined)).toEqual({});
    expect(followCursor(prev, frame(["new", "a", "b"]), 1, null)).toEqual({});
  });
});

describe("column moves", () => {
  const cols = ["A", "B", "C", "D"].map((name) => ({ name }));
  const row = { key: "x", cells: ["a", "b", "c", "d"], tooltips: { 1: "tip b" }, changed: [3] };
  it("moves the columns and the cached rows' cells, tooltips and changes together, and back", () => {
    const perm = columnMove(4, 1, 3);
    expect(perm).toEqual([0, 2, 3, 1]);
    const p = { ...emptyPane(), columns: cols, order: ["x"], rows: new Map([["x", row]]) };
    const q = permuteColumns(p, perm);
    expect(q.columns.map((c) => c.name)).toEqual(["A", "C", "D", "B"]);
    expect(q.rows.get("x")).toEqual({ key: "x", cells: ["a", "c", "d", "b"], tooltips: { 3: "tip b" }, changed: [2] });
    const back = permuteColumns(q, inversePerm(perm));
    expect(back.columns).toEqual(cols);
    expect(back.rows.get("x")).toEqual(row);
  });
  it("leaves a pane whose columns changed meanwhile alone", () => {
    const p = { ...emptyPane(), columns: cols.slice(0, 2) };
    expect(permuteColumns(p, columnMove(4, 0, 3))).toBe(p);
  });
});
