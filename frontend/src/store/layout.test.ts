import { describe, expect, it } from "vitest";
import { centerDivider, leaf, paneIds, rects, remove, shares, split, valid, type Layout, type Rect } from "./layout";

const branch = (dir: "row" | "column", children: Layout[], sizes?: number[]): Layout => ({ type: "split", dir, children, sizes });
const expectRect = (actual: Rect, expected: Rect) => {
  for (const key of ["x", "y", "w", "h"] as const) expect(actual[key]).toBeCloseTo(expected[key], 10);
};

describe("centering a divider beside a pane group", () => {
  for (const dir of ["row", "column"] as const) {
    it(dir + ": preserves the group's proportions and stops at its smallest pane's minimum", () => {
      const group = branch(dir === "row" ? "column" : "row", [leaf("b"), branch(dir, [leaf("c"), leaf("d")], [1, 5])]);
      const l = branch(dir, [leaf("a"), group, leaf("e")], [2, 7, 1]);
      for (const extent of [1000, 2000]) {
        const box = dir === "row" ? { width: extent, height: 800 } : { width: 800, height: extent };
        const result = centerDivider(l, "a", "b", box);
        const r = rects(result);
        const axis = dir === "row" ? "w" : "h";
        expect(r.get("a")![axis]).toBeCloseTo(extent === 1000 ? 0.3 : 0.45);
        expect(r.get("c")![axis] * extent).toBeCloseTo(extent === 1000 ? 100 : 150);
        expect(r.get("d")![axis] / r.get("c")![axis]).toBeCloseTo(5);
        expectRect(r.get("e")!, rects(l).get("e")!);
        expect(valid(result)).toBe(true);
      }
    });
  }
});

describe("removing a pane grows only its neighbors", () => {
  for (const dir of ["row", "column"] as const) {
    for (const target of ["a", "c"]) {
      it(dir + ": closing " + target + " keeps the far pane in place", () => {
        const l = branch(dir, [leaf("a"), leaf("b"), leaf("c")]);
        const far = target === "a" ? "c" : "a";
        const result = remove(l, target)!;
        expectRect(rects(result).get(far)!, rects(l).get(far)!);
        expect(shares(result as Extract<Layout, { type: "split" }>)).toEqual(target === "a" ? [2 / 3, 1 / 3] : [1 / 3, 2 / 3]);
      });
    }

    it(dir + ": only the two immediate siblings share a middle pane's space", () => {
      const l = branch(dir, ["a", "b", "c", "d", "e"].map(leaf), [1, 2, 3, 4, 5]);
      const result = remove(l, "c")!;
      for (const id of ["a", "e"]) expectRect(rects(result).get(id)!, rects(l).get(id)!);
      const sizes = shares(result as Extract<Layout, { type: "split" }>);
      [1, 3, 6, 5].forEach((w, i) => expect(sizes[i]).toBeCloseTo(w / 15, 10));
    });

    for (const before of [true, false]) {
      it(dir + ": a nested split grows only at its " + (before ? "start" : "end"), () => {
        // a | (b / (c | d)), or its mirror, also transposed. Only b and c touch a.
        const across = dir === "row" ? "column" : "row";
        const inner = branch(dir, (before ? ["c", "d"] : ["d", "c"]).map(leaf), [2, 3]);
        const adjacent = branch(across, [leaf("b"), inner], [1, 3]);
        const l = branch(dir, before ? [leaf("a"), adjacent] : [adjacent, leaf("a")], [2, 3]);
        const result = remove(l, "a")!;
        expect(valid(result)).toBe(true);
        expectRect(rects(result).get("d")!, rects(l).get("d")!);
        const extent = dir === "row" ? "w" : "h";
        for (const id of ["b", "c"]) {
          expect(rects(result).get(id)![extent]).toBeCloseTo(rects(l).get(id)![extent] + rects(l).get("a")![extent], 10);
        }
      });
    }
  }

  it("keeps unrelated branches and missing targets unchanged, and removes the last pane", () => {
    const other = branch("column", [leaf("d"), leaf("e")]);
    const l = branch("row", [branch("column", [leaf("a"), leaf("b"), leaf("c")]), other]);
    expect(remove(l, "missing")).toBe(l);
    const result = remove(l, "a") as Extract<Layout, { type: "split" }>;
    expect(result.children[1]).toBe(other);
    for (const id of ["c", "d", "e"]) expectRect(rects(result).get(id)!, rects(l).get(id)!);
    expect(remove(leaf("a"), "a")).toBeUndefined();
  });

  it("preserves every nonadjacent rectangle in varied weighted layouts, including collapsed splits", () => {
    let seed = 37;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const weighted = (l: Layout): Layout => l.type === "pane" ? l : {
      ...l, children: l.children.map(weighted), sizes: l.children.map(() => 1 + Math.floor(rnd() * 9)),
    };
    const touches = (a: Rect, b: Rect) => {
      const near = (x: number, y: number) => Math.abs(x - y) < 1e-9;
      const overlap = (x: number, w: number, y: number, h: number) => Math.min(x + w, y + h) - Math.max(x, y) > 1e-9;
      return ((near(a.x + a.w, b.x) || near(b.x + b.w, a.x)) && overlap(a.y, a.h, b.y, b.h)) ||
        ((near(a.y + a.h, b.y) || near(b.y + b.h, a.y)) && overlap(a.x, a.w, b.x, b.w));
    };
    for (let run = 0; run < 100; run++) {
      let l = leaf("0");
      const count = 3 + Math.floor(rnd() * 10);
      for (let i = 1; i < count; i++) l = split(l, String(Math.floor(rnd() * i)), rnd() < 0.5 ? "row" : "column", String(i));
      l = weighted(l);
      const snapshot = structuredClone(l);
      const before = rects(l);
      for (const target of paneIds(l)) {
        const result = remove(l, target)!;
        expect(valid(result)).toBe(true);
        expect(paneIds(result)).toEqual(paneIds(l).filter((id) => id !== target));
        let area = 0;
        for (const [id, after] of rects(result)) {
          const original = before.get(id)!;
          if (!touches(original, before.get(target)!)) expectRect(after, original);
          // A survivor may only grow into the vacancy: none of its old area is lost.
          expect(after.x).toBeLessThanOrEqual(original.x + 1e-9);
          expect(after.y).toBeLessThanOrEqual(original.y + 1e-9);
          expect(after.x + after.w).toBeGreaterThanOrEqual(original.x + original.w - 1e-9);
          expect(after.y + after.h).toBeGreaterThanOrEqual(original.y + original.h - 1e-9);
          area += after.w * after.h;
        }
        expect(area).toBeCloseTo(1, 10);
      }
      expect(l).toEqual(snapshot);
    }
  });
});
