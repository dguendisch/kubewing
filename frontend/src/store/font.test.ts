import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyFont, font, fontStack, gridHeights, parseFamilies, terminalFont, unligate, zoomedSize, zoomFont, zoomStep } from "./font";

const defaults = '"SF Mono", ui-monospace, Menlo, monospace';

describe("fontStack", () => {
  it("is the default stack without a family", () => {
    expect(fontStack(undefined, defaults)).toBe(defaults);
    expect(fontStack("  ", defaults)).toBe(defaults);
  });
  it("quotes a configured family (names with spaces) in front of the defaults", () => {
    expect(fontStack("JetBrainsMono Nerd Font", defaults)).toBe(`"JetBrainsMono Nerd Font", ${defaults}`);
  });
  it("takes a list, quoted or not, and leaves generic families unquoted", () => {
    expect(fontStack(`'Fira Code', Monaco, monospace`, defaults)).toBe(`"Fira Code", "Monaco", monospace, ${defaults}`);
    expect(parseFamilies(`"ui-monospace"`)).toEqual([{ name: "ui-monospace", generic: false }]);
  });
});

describe("unligate", () => {
  it("breaks runs of ASCII symbols with a zero-width non-joiner", () => {
    expect(unligate("a -> b != c")).toBe("a -‌> b !‌= c");
    expect(unligate("===")).toBe("=‌=‌=");
    expect(unligate("http://x")).toBe("http:‌/‌/x");
  });
  it("leaves letters, digits, spaces and single symbols alone", () => {
    expect(unligate("web-1 10.0.0.1 ok")).toBe("web-1 10.0.0.1 ok");
    expect(unligate("fi ffl")).toBe("fi ffl");
  });
});

describe("gridHeights", () => {
  it("is 22/24 at the default size and follows the size", () => {
    expect(gridHeights(12)).toEqual({ row: 22, header: 24 });
    expect(gridHeights(16)).toEqual({ row: 26, header: 28 });
  });
});

describe("zoom", () => {
  it("steps one px at a time and ⌘0 drops the offset", () => {
    expect(zoomStep(12, 0, 1)).toBe(1);
    expect(zoomStep(12, 1, 1)).toBe(2);
    expect(zoomStep(12, 2, -1)).toBe(1);
    expect(zoomStep(12, -3, 0)).toBe(0);
    expect(zoomedSize(12, 2)).toBe(14);
  });
  it("stays within 8 … 24 px, and one step back from a bound is one px back", () => {
    expect(zoomStep(23, 1, 1)).toBe(1);
    expect(zoomStep(9, -1, -1)).toBe(-1);
    // a reload brought font.size nearer the bound than the offset reaches: the size shown is the limit
    expect(zoomedSize(22, 5)).toBe(24);
    expect(zoomStep(22, 5, -1)).toBe(1);
    expect(zoomedSize(10, -5)).toBe(8);
    expect(zoomStep(10, -5, 1)).toBe(-1);
  });
});

describe("shell/log font overrides", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { style: { setProperty() {}, removeProperty() {} } } });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => defaults }));
    applyFont(undefined);
    zoomFont(0);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("inherits each omitted field and returns to the app font when overrides are removed", () => {
    const app = { family: "Menlo", size: 14 };
    applyFont(app);
    expect(terminalFont()).toEqual({ family: font().family, size: 14 });
    applyFont(app, { family: "Courier New" });
    expect(terminalFont()).toEqual({ family: `"Courier New", ${defaults}`, size: 14 });
    expect(font().family).toBe(`"Menlo", ${defaults}`);
    applyFont(app, { size: 18 });
    expect(terminalFont()).toEqual({ family: font().family, size: 18 });
    expect(font().size).toBe(14);
    applyFont({ family: "Monaco", size: 16 }, { size: 18 });
    expect(terminalFont()).toEqual({ family: font().family, size: 18 });
    applyFont(app, { family: "", size: 0 });
    expect(terminalFont()).toEqual({ family: font().family, size: 14 });
    applyFont(undefined);
    expect(terminalFont()).toEqual({ family: defaults, size: 12 });
  });

  it("zooms both sizes, preserves offsets on reload, and resets to each configured size", () => {
    applyFont({ size: 12 }, { size: 16 });
    expect(zoomFont(1)).toBe(true);
    expect([font().size, terminalFont().size]).toEqual([13, 17]);
    applyFont({ size: 14 }, { size: 18 });
    expect([font().size, terminalFont().size]).toEqual([15, 19]);
    zoomFont(0);
    expect([font().size, terminalFont().size]).toEqual([14, 18]);
    expect(zoomFont(0)).toBe(false);
  });

  it.each([[24, 22, 1], [8, 10, -1]] as const)("keeps zooming the terminal at the app's %ipx limit", (app, terminal, step) => {
    applyFont({ size: app }, { size: terminal });
    expect(zoomFont(step)).toBe(true);
    expect([font().size, terminalFont().size]).toEqual([app, terminal + step]);
    expect(zoomFont(step)).toBe(true);
    expect(zoomFont(step)).toBe(false);
    zoomFont(step === 1 ? -1 : 1);
    expect([font().size, terminalFont().size]).toEqual([app - step, app - step]);
    zoomFont(0);
    expect([font().size, terminalFont().size]).toEqual([app, terminal]);
  });

  it("inherits the app's zoom when a separately bounded size is removed", () => {
    applyFont({ size: 12 }, { size: 24 });
    zoomFont(1);
    expect([font().size, terminalFont().size]).toEqual([13, 24]);
    applyFont({ size: 12 }, { family: "Menlo" });
    expect(terminalFont().size).toBe(13);
    zoomFont(-1);
    expect(terminalFont().size).toBe(12);
  });
});
