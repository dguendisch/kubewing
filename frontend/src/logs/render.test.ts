import { describe, expect, it } from "vitest";
import type { LogLine, LogStream } from "../transport/types";
import { cutLine, filterTerms, fitLabel, highlight, lineMatches, lineRow, MAX_PREFIX_WIDTH, renderLines, streamLabels } from "./render";

const streams: LogStream[] = [
  { id: "p1/app", pod: "api-0", namespace: "shop", container: "app", color: 0, state: "following" },
  { id: "p2/app", pod: "api-1", namespace: "shop", container: "app", color: 1, state: "following" },
];

const line = (stream: string, text: string, ts?: string): LogLine => ({ stream, text, ts });

// strip ANSI escapes so assertions read the visible text
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r\n$/, "");

describe("lineMatches", () => {
  it("requires every positive term and excludes negated ones", () => {
    const t = filterTerms("ready !warning");
    expect(lineMatches(["api-0", "app", "ready"], t)).toBe(true);
    expect(lineMatches(["api-0", "app", "warning ready"], t)).toBe(false); // negated term present
    expect(lineMatches(["api-0", "app", "starting"], t)).toBe(false); // missing "ready"
  });
  it("matches the pod and container too, so typing a pod narrows", () => {
    const t = filterTerms("api-1");
    expect(lineMatches(["api-1", "app", "whatever"], t)).toBe(true);
    expect(lineMatches(["api-0", "app", "whatever"], t)).toBe(false);
  });
  it("anchors to the pod, the container or the text; | for either", () => {
    expect(lineMatches(["api-1", "app", "GET /healthz"], filterTerms("^get"))).toBe(true);
    expect(lineMatches(["api-1", "app", "GET /healthz"], filterTerms("^healthz"))).toBe(false);
    expect(lineMatches(["api-1", "app", "GET /healthz"], filterTerms("^app$ healthz$"))).toBe(true);
    expect(lineMatches(["api-1", "app", "level=info"], filterTerms("error | warn"))).toBe(false);
    expect(lineMatches(["api-1", "app", "level=warn"], filterTerms("error | warn"))).toBe(true);
  });
});

describe("highlight", () => {
  it("wraps positive terms, leaves negated ones alone", () => {
    const out = highlight("disk space low", filterTerms("space !low"));
    // the match is wrapped in inverse video, then reset
    expect(out).toContain("\x1b[7mspace\x1b[0m");
    expect(out).not.toContain("\x1b[7mlow");
  });
  it("highlights an anchored term only where it's anchored", () => {
    const out = highlight("err: err", filterTerms("^err"));
    expect(out).toBe("\x1b[7merr\x1b[0m: err");
  });
});

describe("renderLines", () => {
  it("filters, prefixes with pod/container and shows timestamps when asked", () => {
    const lines = [line("p1/app", "ready", "2026-01-01T00:00:00Z"), line("p2/app", "starting", "2026-01-01T00:00:01Z")];
    const out = renderLines(lines, { prefix: true, timestamps: true, terms: filterTerms("ready"), streams });
    expect(out).toHaveLength(1);
    const text = plain(out[0]!);
    expect(text).toMatch(/^api-0 /); // one container name: the pods tell the lines apart
    expect(text).toContain("2026-01-01T00:00:00Z");
    expect(text).toContain("ready");
  });

  it("keeps marker lines regardless of the filter", () => {
    const lines = [line("p1/app", "— stream ended —"), line("p1/app", "noise")];
    const out = renderLines(lines, { prefix: true, timestamps: false, terms: filterTerms("nothingmatches"), streams });
    expect(out).toHaveLength(1);
    expect(plain(out[0]!)).toContain("stream ended");
  });

  it("omits the prefix when asked (single-pod view)", () => {
    const out = renderLines([line("p1/app", "hello")], { prefix: false, timestamps: false, terms: [], streams });
    expect(plain(out[0]!)).toBe("hello");
  });
});

const st = (id: string, pod: string, container: string): LogStream => ({ id, pod, namespace: "shop", container, color: 0, state: "following" });

describe("streamLabels", () => {
  it("shows only what tells the streams apart", () => {
    // one pod, one container: no prefix at all
    expect(streamLabels([st("a", "api-0", "app")]).width).toBe(0);
    // one pod: its containers
    const one = streamLabels([st("a", "etcd-0", "etcd"), st("b", "etcd-0", "backup-restore")]);
    expect([...one.labels.values()]).toEqual(["etcd", "backup-restore"]);
    expect(one.width).toBe("backup-restore".length);
    // one container name: the pods
    expect([...streamLabels([st("a", "api-0", "app"), st("b", "api-1", "app")]).labels.values()]).toEqual(["api-0", "api-1"]);
    // both vary: pod/container
    expect([...streamLabels([st("a", "api-0", "app"), st("b", "api-1", "side")]).labels.values()]).toEqual(["api-0/app", "api-1/side"]);
  });
  it("caps the column width", () => {
    const long = "x".repeat(60);
    expect(streamLabels([st("a", "p", long), st("b", "p", "app")]).width).toBe(MAX_PREFIX_WIDTH);
  });
});

describe("fitLabel", () => {
  it("pads short labels and cuts long ones in the middle, keeping the end", () => {
    expect(fitLabel("app", 6)).toBe("app   ");
    const a = fitLabel("etcd-main-0/backup-restore-sidecar-one", 20);
    const b = fitLabel("etcd-main-0/backup-restore-sidecar-two", 20);
    expect(a).toHaveLength(20);
    expect(a).toMatch(/^etcd-m…/);
    expect(a.endsWith("sidecar-one")).toBe(true);
    expect(a).not.toBe(b);
  });
});

describe("renderLines prefix", () => {
  it("leaves the prefix out for a single stream, but still filters on its names", () => {
    const one = [st("a", "api-0", "app")];
    expect(plain(renderLines([line("a", "hello")], { prefix: true, timestamps: false, terms: [], streams: one })[0]!)).toBe("hello");
    expect(renderLines([line("a", "hello")], { prefix: true, timestamps: false, terms: filterTerms("api-0"), streams: one })).toHaveLength(1);
  });
  it("lines up the text after a prefix fitted to the longest label", () => {
    const two = [st("a", "etcd-0", "etcd"), st("b", "etcd-0", "backup-restore")];
    const out = renderLines([line("a", "x"), line("b", "y")], { prefix: true, timestamps: false, terms: [], streams: two }).map((l) => plain(l));
    expect(out).toEqual(["etcd           x", "backup-restore y"]);
  });
});

describe("picked containers", () => {
  const two = [st("a", "etcd-0", "etcd"), st("b", "etcd-0", "backup-restore")];
  it("hides the lines of the others, their markers too, and prefixes only what's shown", () => {
    const lines = [line("a", "x"), line("b", "y"), line("b", "— stream ended —"), line("unknown", "z")];
    const out = renderLines(lines, { prefix: true, timestamps: false, terms: [], streams: two, containers: ["etcd"] }).map((l) => plain(l));
    // one stream left: no prefix
    expect(out).toEqual(["x", "z"]);
  });
});

describe("lineRow", () => {
  it("is the whole line's text without escapes, each unit at its terminal column", () => {
    expect(lineRow("\x1b[32mab\x1b[0m界c\td")).toEqual({ text: "ab界c\td", columns: [0, 1, 2, 4, 5, 8, 9], wrapped: false });
  });
});

describe("cutLine", () => {
  const cut = (line: string, cols: number, from?: number) => cutLine(line, cols, from).text;
  it("leaves a line that fits, cuts a longer one with … at the edge", () => {
    expect(cut("abcde", 5)).toBe("abcde");
    expect(plain(cut("abcdef", 5))).toBe("abcd…");
    expect(cutLine("abcdef", 5).width).toBe(6);
  });
  it("counts escapes as nothing, wide characters as two, tabs to the next stop", () => {
    const colored = "\x1b[32mpod\x1b[0m \x1b[7mhit\x1b[0m";
    expect(cut(colored, 7)).toBe(colored);
    expect(plain(cut(colored, 6))).toBe("pod h…");
    expect(cut("ab界", 4)).toBe("ab界");
    expect(plain(cut("ab界x", 4))).toBe("ab…");
    expect(cut("a\tb", 9)).toBe("a\tb");
    expect(plain(cut("a\tbc", 9))).toBe("a\t…");
    expect(cut("e\u0301".repeat(3), 3)).toBe("e\u0301".repeat(3));
  });
  it("scrolled, shows the columns from there with … where the line goes on, the colors carried", () => {
    expect(plain(cut("0123456789", 5, 3))).toBe("…456…");
    expect(plain(cut("0123456789", 5, 5))).toBe("…6789");
    expect(cut("\x1b[32m0123456789", 5, 5)).toBe("\x1b[2m…\x1b[0m\x1b[32m6789");
    // a tab left of the view became spaces; a wide character across the edge, a blank
    expect(plain(cut("a\tbcdefghij", 5, 4))).toBe("…   …");
    expect(plain(cut("a界bcd", 4, 1))).toBe("… b…");
    expect(plain(cut("short", 10, 8))).toBe("");
  });
  it("cuts rendered lines to the width asked for, measuring them whole", () => {
    const widths: number[] = [];
    const out = renderLines([line("p1/app", "x".repeat(30))], { prefix: false, timestamps: false, terms: [], streams, cut: 10 }, (_, w) => widths.push(w));
    expect(plain(out[0]!)).toBe("x".repeat(9) + "…");
    expect(widths).toEqual([30]);
  });
});
