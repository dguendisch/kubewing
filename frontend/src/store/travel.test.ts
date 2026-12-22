import { describe, expect, it } from "vitest";
import type { Timeline } from "../transport/types";
import { ago, at, clock, position, shifted, size, stepText } from "./travel";

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, s)).toISOString();
const tl: Timeline = { horizon: t(0), newest: t(100), at: t(50), changes: [t(10), t(50), t(90)], bytes: 0, budget: 0 };

describe("time-travel moments", () => {
  it("shifts within the span; past the newest is live", () => {
    expect(shifted(tl, -20_000)).toBe(t(30));
    expect(shifted(tl, -999_000)).toBe(t(0));
    expect(shifted(tl, 40_000)).toBe(t(90));
    expect(shifted(tl, 60_000)).toBeUndefined();
    // from live: from the newest
    expect(shifted({ ...tl, at: undefined }, -60_000)).toBe(t(40));
  });

  it("places times on the bar and back, snapping to a near change", () => {
    expect(position(tl, t(25))).toBe(0.25);
    expect(position(tl, t(-5))).toBe(0);
    expect(position({ ...tl, newest: t(0) }, t(0))).toBe(1);
    expect(at(tl, 0.105)).toBe(t(10));
    expect(at(tl, 0.3)).toBe(t(30));
    expect(at(tl, 2)).toBe(t(100));
  });

  it("sizes in binary units", () => {
    expect(size(512)).toBe("512 B");
    expect(size(3.4 * 1024 * 1024)).toBe("3.4 MiB");
    expect(size(512 * 1024 * 1024)).toBe("512 MiB");
    expect(size(820 * 1024)).toBe("820 KiB");
  });

  it("says how long ago", () => {
    const now = Date.parse(t(0)) + 250_000;
    expect(ago(t(0), now)).toBe("4m 10s ago");
    expect(ago(t(245), now)).toBe("5s ago");
  });
});

describe("the change shown, in words", () => {
  const step = { at: t(50), rows: 1, key: "u", namespace: "prod", name: "web-1", row: 0, what: "changed" as const };
  const head = `prod/web-1 · ${clock(t(50))}`;

  it("names the first field, counts the rest, and lists all on hover", () => {
    expect(stepText({ ...step, rows: 3, changes: ["status.phase: a → b", "status.x: 1 → 2"], fields: 4 })).toEqual({
      what: "status.phase: a → b",
      more: "(+3 fields, +2 rows)",
      all: `${head}\nstatus.phase: a → b\nstatus.x: 1 → 2\n+2 more fields\n2 more rows changed at the same moment`,
    });
    expect(stepText({ ...step, changes: ["status.phase: a → b"], fields: 1 })).toEqual({ what: "status.phase: a → b", more: "", all: `${head}\nstatus.phase: a → b` });
  });
  it("says added, deleted, or that no field changed", () => {
    expect(stepText({ ...step, what: "added" })).toEqual({ what: "added", more: "", all: `${head}\nadded` });
    expect(stepText({ ...step, what: "deleted", rows: 2 }).more).toBe("(+1 row)");
    expect(stepText(step).what).toBe("only table columns");
  });
  it("says when the filter hides the row at that moment", () => {
    expect(stepText({ ...step, what: "added", row: -1 }).more).toBe("hidden by the filter then");
  });
});
