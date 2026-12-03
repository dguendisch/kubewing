import { describe, expect, it } from "vitest";
import { layout } from "./cells";
import { barBox, decor, markerInset, readySegments, textInset } from "./decor";

const now = Date.parse("2026-01-01T12:00:00Z");
const cols = [{ name: "NAME" }, { name: "READY" }, { name: "STATUS" }, { name: "RESTARTS", type: "restarts" as const }];
const pod = (ready: string, status: string) => ({ key: "p", cells: ["web", ready, status, "0"] });
const plain = { ready: "text", stateMarker: "none" } as const;
const cyberpunk = { ready: "bar", stateMarker: "diamond" } as const;

describe("layout's state and ready", () => {
  it("a state cell carries its tone, READY its counts", () => {
    expect(layout(pod("1/2", "Running"), 2, cols[2], now, cols).state).toBe("ok");
    expect(layout(pod("1/2", "Running"), 1, cols[1], now, cols)).toMatchObject({ state: "warn", ready: { n: 1, of: 2 } });
    expect(layout(pod("1/2", "Running"), 0, cols[0], now, cols).state).toBeUndefined();
    // typed columns have no states; 0/0 nothing to count
    expect(layout(pod("1/2", "Running"), 3, cols[3], now, cols).state).toBeUndefined();
    expect(layout(pod("0/0", "Completed"), 1, cols[1], now, cols).ready).toBeUndefined();
    expect(layout({ key: "c", cells: ["True"] }, 0, { name: "READY" }, now).ready).toBeUndefined();
  });
});

describe("decor", () => {
  it("draws nothing extra without a style", () => {
    const l = layout(pod("1/1", "Running"), 2, cols[2], now, cols);
    expect(decor(l, plain)).toEqual({ bar: false, marker: false });
    expect(textInset(l, plain, 8)).toBe(8);
  });
  it("marks state cells, draws READY as a bar instead of marking it", () => {
    const status = layout(pod("1/1", "CrashLoopBackOff"), 2, cols[2], now, cols);
    expect(decor(status, cyberpunk)).toEqual({ bar: false, marker: true });
    expect(textInset(status, cyberpunk, 8)).toBe(8 + markerInset);
    const ready = layout(pod("1/1", "Running"), 1, cols[1], now, cols);
    expect(decor(ready, cyberpunk)).toEqual({ bar: true, marker: false });
    expect(textInset(ready, cyberpunk, 8)).toBe(8);
    expect(decor(ready, { ready: "text", stateMarker: "diamond" })).toEqual({ bar: false, marker: true });
  });
});

describe("readySegments", () => {
  it("one segment per container, the ready ones filled", () => {
    expect(readySegments(1, 3, 40)).toEqual([
      { x: 0, width: 12, fill: 1 },
      { x: 14, width: 12, fill: 0 },
      { x: 28, width: 12, fill: 0 },
    ]);
  });
  it("beyond 10 containers one bar filled by the share", () => {
    expect(readySegments(6, 12, 40)).toEqual([{ x: 0, width: 40, fill: 0.5 }]);
  });
  it("fits after the text, or not at all", () => {
    expect(barBox(30, 120, 8)).toEqual({ x: 36, width: 44 });
    expect(barBox(30, 60, 8)).toEqual({ x: 36, width: 16 });
    expect(barBox(30, 50, 8)).toBeUndefined();
  });
});
