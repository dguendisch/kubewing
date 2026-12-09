import { describe, expect, it } from "vitest";
import { dragRect, fitRect } from "./resize";

const start = { x: 100, y: 50, w: 600, h: 400 };
const min = { w: 480, h: 240 };

describe("dragRect", () => {
  it("moves only the dragged edges, the opposite ones stay put", () => {
    expect(dragRect(start, "se", 50, 30, min, 1000, 800)).toEqual({ x: 100, y: 50, w: 650, h: 430 });
    expect(dragRect(start, "nw", -50, -30, min, 1000, 800)).toEqual({ x: 50, y: 20, w: 650, h: 430 });
    expect(dragRect(start, "e", 50, 30, min, 1000, 800)).toEqual({ x: 100, y: 50, w: 650, h: 400 });
    expect(dragRect(start, "n", 50, 30, min, 1000, 800)).toEqual({ x: 100, y: 80, w: 600, h: 370 });
  });
  it("keeps the minimum size", () => {
    expect(dragRect(start, "se", -500, -500, min, 1000, 800)).toEqual({ x: 100, y: 50, w: 480, h: 240 });
    expect(dragRect(start, "nw", 500, 500, min, 1000, 800)).toEqual({ x: 220, y: 210, w: 480, h: 240 });
  });
  it("stays within the parent", () => {
    expect(dragRect(start, "se", 900, 900, min, 1000, 800)).toEqual({ x: 100, y: 50, w: 900, h: 750 });
    expect(dragRect(start, "nw", -900, -900, min, 1000, 800)).toEqual({ x: 0, y: 0, w: 700, h: 450 });
  });
});

describe("fitRect", () => {
  it("shrinks and moves a rect into a smaller parent", () => {
    expect(fitRect(start, 1000, 800)).toBe(start);
    expect(fitRect(start, 650, 300)).toEqual({ x: 50, y: 0, w: 600, h: 300 });
  });
});
