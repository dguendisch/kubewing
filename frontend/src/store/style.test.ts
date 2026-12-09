import { describe, expect, it } from "vitest";
import { defaultStyle, resolveStyle, styleDom } from "./style";

describe("style", () => {
  it("without style tokens: the default look, nothing set on the root", () => {
    expect(resolveStyle({})).toEqual(defaultStyle);
    const { vars, attrs } = styleDom(defaultStyle);
    expect(Object.values(vars).filter((v) => v !== undefined)).toEqual([]);
    expect(Object.values(attrs).filter((v) => v !== undefined)).toEqual([]);
  });
  it("a theme's tokens become CSS variables and root attributes", () => {
    const s = resolveStyle({
      "font-label": 'Avenir Next Condensed, "DIN Condensed", sans-serif',
      "label-case": "upper",
      "label-tracking": "0.12em",
      corners: "chamfer",
      frame: "brackets",
      glow: "0.6",
      backdrop: "grid",
      scanlines: "true",
      ready: "bar",
      "state-marker": "diamond",
      selection: "edge",
      surface: "metal",
      panels: "lcd",
      dim: "true",
    });
    expect(s).toMatchObject({ corners: "chamfer", glow: 0.6, scanlines: true, ready: "bar", stateMarker: "diamond", selection: "edge", surface: "metal", panels: "lcd", dim: true });
    expect(styleDom(s)).toEqual({
      vars: {
        "--font-label": '"Avenir Next Condensed", "DIN Condensed", sans-serif, var(--font-mono)',
        "--kw-label-case": "uppercase",
        "--kw-text-lift": "calc((1ex - 1cap) / 2)",
        "--kw-label-tracking": "0.12em",
        "--kw-glow": "0.6",
      },
      attrs: {
        "data-kw-corners": "chamfer",
        "data-kw-frame": "brackets",
        "data-kw-glow": "",
        "data-kw-backdrop": "grid",
        "data-kw-scanlines": "",
        "data-kw-selection": "edge",
        "data-kw-surface": "metal",
        "data-kw-panels": "lcd",
        "data-kw-dim": "",
      },
    });
  });
  it("surface raised has its own attribute, not metal's", () => {
    const { attrs } = styleDom(resolveStyle({ surface: "raised" }));
    expect(attrs["data-kw-raised"]).toBe("");
    expect(attrs["data-kw-surface"]).toBeUndefined();
  });
  it("glow 0 and scanlines false are off", () => {
    const { vars, attrs } = styleDom(resolveStyle({ glow: "0", scanlines: "false" }));
    expect(vars["--kw-glow"]).toBeUndefined();
    expect(attrs["data-kw-glow"]).toBeUndefined();
    expect(attrs["data-kw-scanlines"]).toBeUndefined();
  });
});
