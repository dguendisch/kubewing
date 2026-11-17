import { describe, expect, it } from "vitest";
import { sashColor } from "./sash";

const r = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

describe("sashColor (a hovered divider takes its panes' frame color)", () => {
  // a | b side by side, seam at x=100; the sash is 4px over it
  const vsash = r(98, 0, 102, 200);
  it("the panes' color when they agree", () => {
    expect(sashColor(true, vsash, [{ rect: r(0, 0, 100, 200), color: "grey" }, { rect: r(100, 0, 200, 200), color: "grey" }])).toBe("grey");
  });
  it("else the focused pane's, on either side", () => {
    expect(sashColor(true, vsash, [{ rect: r(100, 0, 200, 200), color: "accent", focused: true }, { rect: r(0, 0, 100, 200), color: "grey" }])).toBe("accent");
    expect(sashColor(true, vsash, [{ rect: r(0, 0, 100, 200), color: "accent", focused: true }, { rect: r(100, 0, 200, 200), color: "grey" }])).toBe("accent");
  });
  it("else (none focused along it) the left pane's", () => {
    expect(sashColor(true, vsash, [{ rect: r(100, 0, 200, 200), color: "red" }, { rect: r(0, 0, 100, 200), color: "grey" }])).toBe("grey");
    // a focused pane elsewhere doesn't count
    expect(sashColor(true, vsash, [{ rect: r(100, 0, 200, 200), color: "red" }, { rect: r(0, 0, 100, 200), color: "grey" }, { rect: r(300, 0, 400, 200), color: "accent", focused: true }])).toBe("grey");
  });
  it("the top pane's of a horizontal seam (none focused), the topmost/leftmost of several; panes elsewhere don't count", () => {
    // a over b|c (seam y=100, sash from x=0 to 200); d is a pane beside, past the sash's ends
    const hsash = r(0, 98, 200, 102);
    const panes = [
      { rect: r(100, 100, 200, 200), color: "red" },
      { rect: r(0, 100, 100, 200), color: "grey" },
      { rect: r(0, 0, 200, 100), color: "accent" },
      { rect: r(200, 0, 300, 200), color: "blue" },
    ];
    expect(sashColor(false, hsash, panes)).toBe("accent");
    // b|c over a: the leftmost of the ones above
    const under = [
      { rect: r(100, 0, 200, 100), color: "red" },
      { rect: r(0, 0, 100, 100), color: "grey" },
      { rect: r(0, 100, 200, 200), color: "grey" },
    ];
    expect(sashColor(false, hsash, under)).toBe("grey");
    expect(sashColor(false, hsash, [{ rect: r(0, 100, 200, 200), color: "grey" }, { rect: r(0, 0, 200, 100), color: "grey" }])).toBe("grey");
  });
  it("nothing without panes along it", () => {
    expect(sashColor(true, vsash, [{ rect: r(300, 0, 400, 200), color: "grey" }])).toBeUndefined();
  });
});
