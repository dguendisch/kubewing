import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LOG_BUFFER, logBuffers } from "./buffer";

const id = "buffer-test";
const lines = (...texts: string[]) => texts.map((text) => ({ stream: "pod/app", text }));
const text = () => logBuffers.get(id).lines.map((l) => l.text);

afterEach(() => {
  logBuffers.drop(id);
  logBuffers.setTarget(DEFAULT_LOG_BUFFER);
});

describe("log buffer retention", () => {
  it("keeps growing past the target, compacting only at twice it, repeatedly", () => {
    logBuffers.setTarget(3);
    expect(logBuffers.maxLines()).toBe(6);
    logBuffers.pushLines(id, lines("0", "1", "2"));
    logBuffers.pushLines(id, lines("3", "4"));
    expect(text()).toEqual(["0", "1", "2", "3", "4"]);
    logBuffers.pushLines(id, lines("5"));
    expect(text()).toEqual(["3", "4", "5"]);
    logBuffers.pushLines(id, lines("6", "7"));
    expect(text()).toEqual(["3", "4", "5", "6", "7"]);
    logBuffers.pushLines(id, lines("8"));
    expect(text()).toEqual(["6", "7", "8"]);
    // Retention isn't a dropped stream batch, and clear starts empty again.
    expect(logBuffers.get(id).dropped).toBe(0);
    logBuffers.clear(id);
    logBuffers.pushLines(id, lines("fresh"));
    expect(text()).toEqual(["fresh"]);
  });

  it("retains the newest target lines when one batch overshoots the threshold", () => {
    logBuffers.setTarget(3);
    logBuffers.pushLines(id, lines("old"));
    logBuffers.pushLines(id, lines("0", "1", "2", "3", "4", "5", "6", "7"), 4);
    expect(text()).toEqual(["5", "6", "7"]);
    expect(logBuffers.get(id).dropped).toBe(4);
  });

  it("a window handoff preserves headroom history and compacts only at the same threshold", () => {
    logBuffers.setTarget(3);
    logBuffers.pushLines(id, lines("live"));
    logBuffers.prepend(id, { lines: lines("0", "1", "2", "3"), streams: [], dropped: 2 });
    expect(text()).toEqual(["0", "1", "2", "3", "live"]);
    logBuffers.prepend(id, { lines: lines("older"), streams: [], dropped: 1 });
    expect(text()).toEqual(["2", "3", "live"]);
    expect(logBuffers.get(id).dropped).toBe(3);
  });

  it("a lowered target compacts quiet buffers and notifies their views immediately", () => {
    logBuffers.setTarget(10);
    logBuffers.pushLines(id, lines("0", "1", "2", "3", "4", "5", "6", "7"));
    const seen: string[][] = [];
    const unsub = logBuffers.subscribe(id, () => seen.push(text()));
    try {
      logBuffers.setTarget(3);
      expect(seen).toEqual([["5", "6", "7"]]);
      expect(logBuffers.maxLines()).toBe(6);
      // Raising the target keeps history, but refreshes the status maximum.
      logBuffers.setTarget(4);
      expect(seen).toEqual([["5", "6", "7"], ["5", "6", "7"]]);
      expect(logBuffers.maxLines()).toBe(8);
      logBuffers.setTarget(4);
      expect(seen).toHaveLength(2);
    } finally {
      unsub();
    }
  });
});
