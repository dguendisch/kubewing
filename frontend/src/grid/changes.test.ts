import { describe, expect, it } from "vitest";
import { barHeight, changesBox } from "./changes";

describe("a CHANGES cell", () => {
  it("has the bars at the right edge, the number left of them", () => {
    // 10 bars of 3 with gaps of 1: 39 wide
    expect(changesBox({ x: 100, width: 112 }, 8, 14, 10)).toEqual({ textEnd: 157, barsAt: 165 });
  });
  it("drops the bars where they don't fit beside the number", () => {
    expect(changesBox({ x: 0, width: 60 }, 8, 14, 10)).toEqual({ textEnd: 52 });
  });
  it("scales a bar by its level; none is a line, one update still shows", () => {
    expect([0, 1, 4, 8, 9].map((l) => barHeight(l, 16))).toEqual([1, 2, 8, 16, 16]);
  });
});
