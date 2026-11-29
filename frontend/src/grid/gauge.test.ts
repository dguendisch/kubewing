import { describe, expect, it } from "vitest";
import { gaugeSegments, metricGauge } from "./gauge";

describe("metric gauges", () => {
  it("distinguishes missing data, zero and overflow without changing the percentage", () => {
    const column = { name: "%CPU/R", type: "number" } as const;
    expect(metricGauge("", column, true)).toEqual({ percent: null });
    expect(metricGauge("0%", column, true)).toEqual({ percent: 0 });
    expect(metricGauge("240%", column, true)).toEqual({ percent: 240 });
    expect(metricGauge("80%", column, false)).toBeUndefined();
    for (const value of ["80", "-1%", "NaN%", "0/1"]) {
      expect(metricGauge(value, column, true)).toBeUndefined();
    }
  });

  it("renders numeric percentage columns, leaving quantities and ordinary text alone", () => {
    for (const name of ["%CPU", "%MEM/L", "%CPU REQ", "%PODS", "%nvidia.com/gpu REQ"]) {
      expect(metricGauge("50%", { name, type: "number" }, true)).toEqual({ percent: 50 });
    }
    expect(metricGauge("250m", { name: "CPU", type: "number" }, true)).toBeUndefined();
    expect(metricGauge("50%", { name: "%DONE" }, true)).toBeUndefined();
    expect(metricGauge("50%", undefined, true)).toBeUndefined();
  });

  it.each([5, 10, 20])("keeps fixed color bands with %i segments, including partial fills and capped overflow", (count) => {
    const full = gaugeSegments(100, count);
    expect(gaugeSegments(240, count)).toEqual(full);
    for (const percent of [0, 1, 69, 70, 71, 77, 89, 90, 91, 93, 100]) {
      const segments = gaugeSegments(percent, count);
      expect(segments.reduce((sum, s) => sum + s.fill, 0) / count * 100).toBeCloseTo(percent);
      // Red still starts at 90%, even when that boundary falls inside the last of five segments.
      const share = (color: string) => segments.reduce((sum, s) => sum + s.bands
        .filter((b) => b.color === color)
        .reduce((n, b) => n + Math.max(0, Math.min(s.fill, b.to) - b.from), 0), 0) / count * 100;
      expect(share("gauge-low")).toBeCloseTo(Math.min(percent, 70));
      expect(share("warn")).toBeCloseTo(Math.max(0, Math.min(percent - 70, 20)));
      expect(share("bad")).toBeCloseTo(Math.max(0, percent - 90));
    }
  });
});
