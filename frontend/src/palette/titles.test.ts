import { describe, expect, it } from "vitest";
import { commandIds } from "../keys/keymap";
import { rowActions } from "../actions/registry";
import { excluded, paletteCommand, paletteCommands } from "./titles";

describe("palette titles", () => {
  it("every command is in the palette or left out on purpose", () => {
    const titled = new Set(paletteCommands.flatMap((c) => (c.command ? [c.command] : [])));
    const missing = commandIds.filter((id) => !titled.has(id) && !excluded.has(id));
    expect(missing).toEqual([]);
    expect(commandIds.filter((id) => titled.has(id) && excluded.has(id))).toEqual([]);
  });

  it("ids and titles are unique", () => {
    const ids = paletteCommands.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const titles = paletteCommands.map((c) => c.title);
    expect(titles.filter((t, i) => titles.indexOf(t) !== i)).toEqual([]);
  });

  it("row actions are titled as in the row menu, their splits after them", () => {
    expect(paletteCommand("object.describe")).toMatchObject({ title: "describe", row: true, target: true, verbs: expect.arrayContaining(["describe"]) });
    expect(paletteCommand("object.describeSplit")).toMatchObject({ title: "describe in a split", row: true });
    expect(paletteCommand("object.scale")?.title).toBe("scale…");
    expect(paletteCommand("object.jump")).toMatchObject({ list: "jump", target: true });
    for (const a of rowActions) expect(paletteCommand(a.command)?.row).toBe(true);
  });

  it("lists of their own: tabs, panes, back and forward", () => {
    expect(paletteCommand("list:tabs")).toMatchObject({ title: "go to tab…", list: "tabs", group: "tabs" });
    expect(paletteCommand("list:tabs")?.command).toBeUndefined();
    expect(paletteCommand("tab.next")?.title).toBe("next tab");
    expect(paletteCommand("cluster.open")).toMatchObject({ command: "cluster.open", list: "clusters" });
  });
});
