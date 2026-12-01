import { describe, expect, it } from "vitest";
import { appendOutput, checkDrain, drainFlags, initialDrain } from "./drainForm";

describe("drain form", () => {
  it("starts with --ignore-daemonsets and --delete-emptydir-data", () => {
    const r = checkDrain(initialDrain);
    expect(r).toEqual({ opts: { ignoreDaemonSets: true, deleteEmptyDirData: true, force: false, disableEviction: false } });
    expect(drainFlags((r as { opts: object }).opts)).toBe("--ignore-daemonsets --delete-emptydir-data");
  });

  it("reads the grace period in seconds and the timeout with a unit", () => {
    const r = checkDrain({ ...initialDrain, force: true, gracePeriod: " 30 ", timeout: "5m" });
    expect(r).toMatchObject({ opts: { force: true, gracePeriod: 30, timeout: 300 } });
    expect(drainFlags((r as { opts: object }).opts)).toBe("--ignore-daemonsets --delete-emptydir-data --force --grace-period=30 --timeout=300s");
    expect(checkDrain({ ...initialDrain, gracePeriod: "0", timeout: "90" })).toMatchObject({ opts: { gracePeriod: 0, timeout: 90 } });
    expect(checkDrain({ ...initialDrain, gracePeriod: "-1" })).toEqual({ error: `grace period: whole seconds (0 or more), not "-1"` });
    expect(checkDrain({ ...initialDrain, timeout: "soon" })).toEqual({ error: `timeout: seconds, or e.g. 90s, 5m, 1h, not "soon"` });
  });

  it("says kubectl's defaults as no flags", () => {
    expect(drainFlags({})).toBe("");
  });

  it("splits output into lines, keeping what has no newline yet", () => {
    let s = appendOutput([], "", "node/a cordoned\nevicting pod ns/");
    expect(s).toEqual({ lines: ["node/a cordoned"], partial: "evicting pod ns/" });
    s = appendOutput(s.lines, s.partial, "web\r\npod/web evicted\n");
    expect(s).toEqual({ lines: ["node/a cordoned", "evicting pod ns/web", "pod/web evicted"], partial: "" });
  });
});
