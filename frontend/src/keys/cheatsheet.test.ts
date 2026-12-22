import { describe, expect, it } from "vitest";
import { cheatsheet, listedCommands, primaryCommands } from "./cheatsheet";
import { commandIds, defaultBindings, mergeBindings } from "./keymap";
// the dispatcher's source, to check the sheet's own command is handled
import commandsSrc from "../commands.ts?raw";

const flat = (sections = cheatsheet()) => Object.fromEntries(sections.flatMap((s) => s.entries.map((e) => [e.label, e])));

describe("cheat sheet", () => {
  it("shows every command of the keymap (a new command needs a section entry)", () => {
    const listed = new Set(listedCommands);
    expect(commandIds.filter((c) => !listed.has(c))).toEqual([]);
    expect(primaryCommands.filter((c, i) => primaryCommands.indexOf(c) !== i)).toEqual([]); // no command twice, bar scoped repeats
  });

  it("pretty-prints the chords and pairs next/previous on one line", () => {
    const e = flat();
    expect(e["split down"]!.keys).toEqual(["⌘D"]);
    expect(e["next / previous pane"]!.keys).toEqual(["⌘]", "⌘["]);
    expect(e["first / last row"]!.keys).toEqual(["Home", "End", "g", "⌥↑", "⇧G", "⌥↓"]);
    expect(e["this cheat sheet"]!.keys).toEqual(["?"]);
    expect(e["delete…"]!.keys).toEqual(["⌘⌫", "⌦"]);
  });

  it("lists both keys of a command bound in two contexts", () => {
    const e = flat();
    expect(e["describe"]!.keys).toEqual(["d", "⇧D"]);
    expect(e["describe"]!.when).toEqual(["table", "detail"]);
    expect(e["close pane"]!.keys).toEqual(["⌃D", "⌃⇧D"]);
    expect(e["close pane"]!.when).toEqual(["table", "detail", "menu", "help", "ended", "logs", "terminal"]); // terminal: ⌃⇧D only (its ⌃D is the shell's EOF)
  });

  it("repeats a command in a section scoped to one context", () => {
    const detail = cheatsheet().find((s) => s.title === "detail view")!;
    const edit = detail.entries.find((e) => e.label === "edit YAML")!;
    expect(edit.keys).toEqual(["e"]);
    expect(edit.when).toEqual(["detail"]);
  });

  it("starts with the global keys, the ways in first: ⌘O opens in the cluster, ⌘⇧O a cluster", () => {
    const global = cheatsheet()[0]!;
    expect(global.title).toBe("global");
    expect(global.entries.slice(0, 3).map((e) => [e.keys, e.when])).toEqual([
      [["⌘O"], []],
      [["⌘⇧O"], []],
      [["⌥⌘O"], ["table", "detail", "dialog"]],
    ]);
    // the app's own keys are in it too (no section of their own)
    expect(global.entries.map((e) => e.label)).toContain("this cheat sheet");
    expect(cheatsheet().map((s) => s.title)).not.toContain("app");
  });

  it("collapses the nine tab jumps into a range", () => {
    expect(flat()["go to tab or group 1–9 (9 = last; a group shows the tab used last)"]!.keys).toEqual(["⌘1–⌘9"]);
    expect(flat()["go to tab 1–9 of the tab's group (9 = last)"]!.keys).toEqual(["⌥⌘1–⌥⌘9"]);
  });

  it("names the contexts a key is scoped to; global bindings show none", () => {
    const e = flat();
    expect(e["split down"]!.when).toEqual([]);
    expect(e["toggle diff"]!.when).toEqual(["detail"]);
    expect(e["next / previous row"]!.when).toEqual(["relationships", "rbac", "access", "table", "changelog", "menu", "forwards"]);
  });

  it("deduplicates a chord bound to the same command in several contexts", () => {
    expect(flat()["up a decoded level; at the top back to the table, or close the split"]!.keys).toEqual(["esc"]); // detail, menu, forwards and help
  });

  it("follows keybindings.yaml and drops what the user unbound", () => {
    const { bindings } = mergeBindings(defaultBindings, [
      { key: "ctrl+k", command: "row.up", when: ["table"] },
      { key: "?", command: "none", when: ["table", "detail", "ended", "forwards", "menu", "help"] },
    ]);
    const e = flat(cheatsheet(bindings));
    expect(e["next / previous row"]!.keys).toContain("⌃K");
    expect(e["this cheat sheet"]).toBeUndefined();
  });

  it("is handled by the dispatcher", () => {
    expect(commandsSrc).toContain(`case "help.toggle"`);
  });

  it("lists the sheet's own find", () => {
    const e = flat();
    expect(e["find in this cheat sheet"]!.keys).toEqual(["⌘F"]);
    expect(e["close find"]!.keys).toEqual(["esc"]);
    for (const c of ["help.find", "help.findClose", "help.findNext", "help.findPrev"]) expect(commandsSrc).toContain(`case "${c}"`);
  });
});
