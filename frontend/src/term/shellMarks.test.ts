import { describe, expect, it } from "vitest";
import { MarkScanner } from "./shellMarks";

const enc = (s: string) => new TextEncoder().encode(s);
const scan = (...chunks: string[]) => { const s = new MarkScanner(); return chunks.flatMap((c, i) => s.scan(enc(c), i + 1)); };

describe("shell marks (OSC 133)", () => {
  it("are found among output and other sequences, ended by BEL or ESC \\", () => {
    expect(scan("\x1b[31mred\x1b[0m\x1b]0;title\x07\x1b]133;A\x07$ ls\r\n\x1b]133;C;aid=12\x07out\x1b]133;D;130;aid=12\x1b\\\x1b]133;D\x07")).toEqual([
      { started: 1, aid: "12" }, { ended: 1, aid: "12", code: 130 }, { ended: 1 },
    ]);
    // fish: the command line in it, no aid
    expect(scan("\x1b]133;C;cmdline_url=ls%20-l\x07", "\x1b]133;D;0\x07")).toEqual([{ started: 1 }, { ended: 2, code: 0 }]);
    expect(scan("\x1b]133;D;x;aid=\x07\x1b]1337;C\x07\x1b]13;D\x07")).toEqual([{ ended: 1 }]);
  });

  it("are found wherever the chunks cut them, timed as they're complete", () => {
    const text = "out\x1b]133;D;7;aid=3\x07$ ";
    for (let i = 1; i < text.length; i++) expect(scan(text.slice(0, i), text.slice(i))).toEqual([{ ended: i < text.indexOf("\x07") + 1 ? 2 : 1, aid: "3", code: 7 }]);
    expect(scan(...text)).toHaveLength(1);
  });

  it("don't hold on to one that never ends", () => {
    const s = new MarkScanner();
    expect(s.scan(enc("\x1b]133;C;" + "x".repeat(20_000)))).toEqual([]);
    expect(s.scan(enc("\x07\x1b]133;D;0\x07"), 5)).toEqual([{ ended: 5, code: 0 }]);
  });
});
