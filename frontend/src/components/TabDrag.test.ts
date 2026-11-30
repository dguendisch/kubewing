import { describe, expect, it } from "vitest";
import { dropFor, dropIndex, dropIndexY, zoneOf, type BarItem } from "./TabDrag";

// two rows: tabs 0–2 on top (y 0–20), 3–4 below (y 21–41); each 100px wide from x 0
const box = (col: number, row: number) => ({ left: col * 100, right: col * 100 + 100, top: row * 21, bottom: row * 21 + 20 });
const boxes = [box(0, 0), box(1, 0), box(2, 0), box(0, 1), box(1, 1)];

describe("dropIndex", () => {
  it("one row: before the first tab whose middle is right of the pointer, else last", () => {
    const row = boxes.slice(0, 3);
    expect(dropIndex(row, 10, 10)).toBe(0);
    expect(dropIndex(row, 160, 10)).toBe(2);
    expect(dropIndex(row, 900, 10)).toBe(3);
    expect(dropIndex([], 10, 10)).toBe(0);
  });

  it("wrapped rows: the row the pointer is in decides", () => {
    expect(dropIndex(boxes, 10, 30)).toBe(3); // start of the second row
    expect(dropIndex(boxes, 160, 30)).toBe(5); // past the second row's last middle: last
    expect(dropIndex(boxes, 900, 10)).toBe(3); // right of the first row: its end, not the bar's
  });

  it("above or below the bar: the nearest row", () => {
    expect(dropIndex(boxes, 160, -50)).toBe(2);
    expect(dropIndex(boxes, 10, 500)).toBe(3);
  });
});

// the side bar: a row is 24px high, from y 0
const row = (i: number) => ({ left: 0, right: 200, top: i * 24, bottom: i * 24 + 24 });

describe("dropIndexY", () => {
  it("before the nearest box if above its middle, else after it", () => {
    const col = [row(0), row(1), row(2)];
    expect(dropIndexY(col, 5)).toBe(0);
    expect(dropIndexY(col, 20)).toBe(1);
    expect(dropIndexY(col, 30)).toBe(1);
    expect(dropIndexY(col, 500)).toBe(3);
    expect(dropIndexY([], 5)).toBe(0);
  });
});

describe("zoneOf", () => {
  it("the first and last fifth: before and after; the middle 60%: onto it", () => {
    expect([0, 19, 20, 50, 80, 81, 99].map((x) => zoneOf(x, 100))).toEqual(["before", "before", "on", "on", "on", "after", "after"]);
    // off the tab (the nearest one): beside it
    expect(zoneOf(-5, 100)).toBe("before");
    expect(zoneOf(130, 100)).toBe("after");
  });
});

describe("dropFor", () => {
  // the other tabs: a (0); b (1) and c (2) in G; d (3)
  const a: BarItem = { tab: 0, id: "a" };
  const b: BarItem = { tab: 1, id: "b", group: "G" };
  const chip: BarItem = { group: "G", first: 1, last: 2 };
  const header: BarItem = { ...chip, header: true };

  it("beside a tab: there, in its group", () => {
    expect(dropFor(a, "before")).toEqual({ at: 0 });
    expect(dropFor(a, "after")).toEqual({ at: 1 });
    expect(dropFor(b, "before")).toEqual({ at: 1, group: "G" });
    expect(dropFor(b, "after")).toEqual({ at: 2, group: "G" });
  });

  it("onto a tab: a new group of the two, or into its group right after it", () => {
    expect(dropFor(a, "on")).toEqual({ at: 1, pair: "a" });
    expect(dropFor(b, "on")).toEqual({ at: 2, group: "G" });
  });

  it("a group: before it, onto it (last in it), after it; below a side bar header: first in it", () => {
    expect(dropFor(chip, "before")).toEqual({ at: 1 });
    expect(dropFor(chip, "on")).toEqual({ at: 3, group: "G" });
    expect(dropFor(chip, "after")).toEqual({ at: 3 });
    expect(dropFor(header, "after")).toEqual({ at: 1, group: "G" });
    expect(dropFor({ end: 4 }, "on")).toEqual({ at: 4 });
    // a group's "new tab" row: last in the group
    expect(dropFor({ end: 3, group: "G" }, "before")).toEqual({ at: 3, group: "G" });
  });
});
