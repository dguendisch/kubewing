import { describe, expect, it } from "vitest";
import { b64decode, b64encode, DEFAULT_SCROLLBACK, sessions, type Chunk } from "./sessions";

const dec = new TextDecoder();
const show = (c: Chunk) => (c instanceof Uint8Array ? dec.decode(c) : "clear" in c ? "clear" : "command" in c ? "command" : "started" in c ? "started" : "ended" in c ? `ended:${c.code}` : "exit" in c ? `exit:${c.exit}` : Object.keys(c)[0]!);

describe("sessions", () => {
  it("buffers output until a terminal attaches, then streams", () => {
    const got: string[] = [];
    sessions.push("s1", new TextEncoder().encode("a"));
    sessions.push("s1", new TextEncoder().encode("b"));
    const off = sessions.attach("s1", (c) => got.push(show(c)));
    sessions.push("s1", new TextEncoder().encode("c"));
    sessions.push("s1", { exit: 0 });
    expect(got).toEqual(["a", "b", "c", "exit:0"]);
    off();
    sessions.drop("s1");
  });

  it("a terminal attaching again (StrictMode, a pane moving) gets the whole transcript, not a blank screen", () => {
    const text = (into: string[]) => (c: Chunk) => into.push(show(c));
    sessions.push("s3", new TextEncoder().encode("banner "));
    const first: string[] = [];
    const off = sessions.attach("s3", text(first));
    off(); // unmounted right away, as StrictMode does
    sessions.push("s3", new TextEncoder().encode("$ ")); // while no terminal is attached
    const second: string[] = [];
    sessions.attach("s3", text(second));
    sessions.push("s3", new TextEncoder().encode("ls"));
    expect(first).toEqual(["banner "]);
    expect(second).toEqual(["banner ", "$ ", "ls"]);
    sessions.drop("s3");
    const after: string[] = [];
    sessions.attach("s3", text(after));
    expect(after).toEqual([]); // dropped: nothing left to replay
    sessions.drop("s3");
  });

  it("bounds the buffer by the scrollback, keeping the newest output", () => {
    const chunk = new Uint8Array(100 * 1024);
    const kept = (id: string) => {
      let n = 0;
      sessions.attach(id, (c) => (n += c instanceof Uint8Array ? c.length : 0));
      sessions.drop(id);
      return n;
    };
    // the default (10k lines) keeps about 2 MB
    for (let i = 0; i < 30; i++) sessions.push("s2", chunk);
    const n = kept("s2");
    expect(n).toBeLessThanOrEqual(DEFAULT_SCROLLBACK * 200);
    expect(n).toBeGreaterThan(1.8 * 1024 * 1024);
    // a smaller scrollback keeps less
    sessions.setScrollback(1000);
    for (let i = 0; i < 30; i++) sessions.push("s2", chunk);
    expect(kept("s2")).toBeLessThanOrEqual(1000 * 200);
    sessions.setScrollback(DEFAULT_SCROLLBACK);
  });

  it("base64 round-trips UTF-8", () => {
    expect(new TextDecoder().decode(b64decode(b64encode("ünïcode ✓ $ ")))).toBe("ünïcode ✓ $ ");
  });

  it("a pane from another window: its transcript there goes before what arrived here meanwhile", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    sessions.push("s9", enc("after ")); // arrived here before the pane did
    const snap = [enc("before "), enc("move ")];
    sessions.prepend("s9", snap);
    const got: string[] = [];
    sessions.attach("s9", (c) => got.push(show(c)));
    expect(got.join("")).toBe("before move after ");
    expect(sessions.snapshot("s9").map((c) => (c instanceof Uint8Array ? dec.decode(c) : "")).join("")).toBe("before move after ");
    sessions.drop("s9");
  });

  it("a clear (⌘K) streams to the terminal and stays in place, so a terminal attaching again clears there too", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    sessions.push("s4", enc("old "));
    const first: string[] = [];
    const off = sessions.attach("s4", (c) => first.push(show(c)));
    sessions.clear("s4");
    sessions.push("s4", enc("new"));
    off();
    const second: string[] = [];
    sessions.attach("s4", (c) => second.push(show(c)));
    expect(first).toEqual(["old ", "clear", "new"]);
    expect(second).toEqual(["old ", "clear", "new"]);
    sessions.drop("s4");
  });

  it("the shell's marks follow the output that has them, for a terminal attaching later too", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    const live: string[] = [], later: string[] = [];
    sessions.attach("s6", (c) => live.push(show(c)));
    sessions.push("s6", enc("a\x1b]133;C\x07b\x1b]13"));
    sessions.push("s6", enc("3;D;2\x07$ "));
    sessions.attach("s6", (c) => later.push(show(c)));
    for (const got of [live, later]) expect(got.filter((c) => /^(started|ended)/.test(c))).toEqual(["started", "ended:2"]);
    expect(later).toEqual(live);
    sessions.drop("s6");
  });

  it("a command run stays in place with its time, so a terminal attaching again shows it there too", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    sessions.push("s5", enc("$ ls"));
    const before = Date.now();
    sessions.command("s5", "run");
    sessions.push("s5", enc("\r\n"));
    const got: Chunk[] = [];
    sessions.attach("s5", (c) => got.push(c));
    expect(got.map(show)).toEqual(["$ ls", "command", "\r\n"]);
    expect((got[1] as { command: number }).command).toBeGreaterThanOrEqual(before);
    for (const what of ["typing", "empty", "cancel"] as const) sessions.command("s5", what);
    expect(sessions.snapshot("s5").slice(3)).toEqual([{ typing: true }, { command: expect.any(Number), empty: true }, { cancelled: true }]);
    sessions.drop("s5");
  });
});
