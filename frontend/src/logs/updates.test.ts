import { afterEach, describe, expect, it } from "vitest";
import type { LogLine, LogStream } from "../transport/types";
import { DEFAULT_LOG_BUFFER, logBuffers } from "./buffer";
import { LogUpdates } from "./updates";

const id = "updates-test";
const stream: LogStream = { id: "p/app", namespace: "shop", pod: "api", container: "app", color: 0, state: "following" };
const line = (text: string): LogLine => ({ stream: stream.id, text });
const options = { filter: "", timestamps: false, prefix: false };

function setup() {
  logBuffers.setStreams(id, [stream]);
  const updates = new LogUpdates();
  return (o = options) => updates.next(logBuffers.get(id), o);
}

afterEach(() => {
  logBuffers.drop(id);
  logBuffers.setTarget(DEFAULT_LOG_BUFFER);
});

describe("log updates", () => {
  it("writes a backlog once, then only new batches (also when several arrive between writes)", () => {
    const next = setup();
    logBuffers.pushLines(id, [line("one"), line("two")]);
    expect(next()).toEqual({ reset: true, text: "one\r\ntwo\r\n" });
    logBuffers.pushLines(id, [line("three")]);
    logBuffers.pushLines(id, [line("four")]);
    expect(next()).toEqual({ reset: false, text: "three\r\nfour\r\n" });
    expect(next()).toEqual({ reset: false, text: "" });
  });

  it("never reads old line text on append, even with a backlog above the retained target", () => {
    const next = setup();
    let reads = 0;
    logBuffers.pushLines(id, Array.from({ length: 60_000 }, () => ({ stream: stream.id, get text() { reads++; return "old line"; } })));
    next();
    reads = 0;
    logBuffers.pushLines(id, [line("new line")]);
    expect(next()).toEqual({ reset: false, text: "new line\r\n" });
    expect(reads).toBe(0);
  });

  it("advances past filtered-out lines, and rebuilds when the filter changes", () => {
    const next = setup();
    const filtered = { ...options, filter: "!hidden" };
    logBuffers.pushLines(id, [line("visible")]);
    expect(next(filtered)).toEqual({ reset: true, text: "visible\r\n" });
    logBuffers.pushLines(id, [line("hidden")]);
    expect(next(filtered)).toEqual({ reset: false, text: "" });
    logBuffers.pushLines(id, [line("also visible")]);
    expect(next(filtered)).toEqual({ reset: false, text: "also visible\r\n" });
    expect(next()).toEqual({ reset: true, text: "visible\r\nhidden\r\nalso visible\r\n" });
  });

  it("rebuilds existing lines for timestamp and prefix changes", () => {
    const next = setup();
    logBuffers.setStreams(id, [stream, { ...stream, id: "p/side", container: "side" }]);
    logBuffers.pushLines(id, [{ ...line("ready"), ts: "2026-11-22T12:00:00Z" }]);
    next();
    const timestamped = next({ ...options, timestamps: true });
    expect(timestamped.reset).toBe(true);
    expect(timestamped.text).toContain("2026-11-22T12:00:00Z");
    const prefixed = next({ ...options, prefix: true });
    expect(prefixed.reset).toBe(true);
    expect(prefixed.text).toContain("app ");
    expect(prefixed.text).not.toContain("2026-11-22");
  });

  it("ignores stream state and dropped-count updates but rebuilds changed labels/colors", () => {
    const next = setup();
    const prefixed = { ...options, prefix: true };
    logBuffers.pushLines(id, [line("ready")]);
    next(prefixed);
    logBuffers.setStreams(id, [{ ...stream, state: "ended" }]);
    logBuffers.pushLines(id, [], 10);
    expect(next(prefixed)).toEqual({ reset: false, text: "" });
    logBuffers.setStreams(id, [stream, { ...stream, id: "p/side", container: "side" }]);
    const labels = next(prefixed);
    expect(labels.reset).toBe(true);
    expect(labels.text).toContain("app ");
    logBuffers.setStreams(id, [{ ...stream, color: 3 }, { ...stream, id: "p/side", container: "side" }]);
    const colors = next(prefixed);
    expect(colors.reset).toBe(true);
    expect(colors.text).not.toBe(labels.text);
  });

  it("appends beyond the target and rebuilds only when twice the target compacts the front", () => {
    const next = setup();
    logBuffers.setTarget(2);
    logBuffers.pushLines(id, [line("oldest"), line("kept")]);
    next();
    logBuffers.pushLines(id, [line("newest")]);
    expect(next()).toEqual({ reset: false, text: "newest\r\n" });
    logBuffers.pushLines(id, [line("compaction")]);
    expect(next()).toEqual({ reset: true, text: "newest\r\ncompaction\r\n" });
    logBuffers.pushLines(id, [line("append again")]);
    expect(next()).toEqual({ reset: false, text: "append again\r\n" });
  });

  it("rebuilds at compaction even when queued batches leave the length unchanged", () => {
    const next = setup();
    logBuffers.setTarget(2);
    logBuffers.pushLines(id, [line("oldest"), line("old")]);
    next();
    logBuffers.pushLines(id, [line("new"), line("newest")]);
    expect(next()).toEqual({ reset: true, text: "new\r\nnewest\r\n" });
  });

  it("rebuilds after clear and after a handoff prepends history", () => {
    const next = setup();
    logBuffers.pushLines(id, [line("old")]);
    next();
    logBuffers.clear(id);
    expect(next()).toEqual({ reset: true, text: "" });
    logBuffers.pushLines(id, [line("after")]);
    expect(next()).toEqual({ reset: false, text: "after\r\n" });
    logBuffers.prepend(id, { lines: [line("before")], streams: [stream], dropped: 0 });
    expect(next()).toEqual({ reset: true, text: "before\r\nafter\r\n" });
    // Clear and refill between renders must not look like an append.
    logBuffers.clear(id);
    logBuffers.pushLines(id, [line("fresh"), line("tail")]);
    expect(next()).toEqual({ reset: true, text: "fresh\r\ntail\r\n" });
  });
});
