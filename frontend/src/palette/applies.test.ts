import { describe, expect, it } from "vitest";
import { defaultBindings, type Binding } from "../keys/keymap";
import type { RowInfo, SafetyRule } from "../transport/types";
import { offers } from "./applies";

const pod: RowInfo = { key: "u1", kind: "Pod", name: "web-0", namespace: "shop", pod: true, logs: true, hasPrev: true };
const byId = (o: ReturnType<typeof offers>) => Object.fromEntries(o.map((x) => [x.entry.id, x]));

describe("where palette commands apply", () => {
  it("from the table: table and global commands, row actions with a row", () => {
    const m = byId(offers({ focus: "table", hasRow: true }));
    expect(m["pane.splitDown"]?.shortcut).toBe("⌘D");
    expect(m["object.describe"]?.shortcut).toBe("d");
    expect(m["filter.focusCel"]).toBeDefined();
    expect(m["logs.toggleFollow"]).toBeUndefined();
    expect(m["term.clear"]).toBeUndefined();
    expect(m["list:tabs"]).toBeDefined();
  });

  it("no row: row actions only for a typed target, without their keys", () => {
    const m = byId(offers({ focus: "table", hasRow: false }));
    expect(m["object.describe"]).toMatchObject({ targetOnly: true, shortcut: undefined });
    expect(m["pane.splitDown"]).toBeDefined();
  });

  it("from a shell: global and terminal commands only", () => {
    const m = byId(offers({ focus: "terminal" }));
    expect(m["term.clear"]).toBeDefined();
    expect(m["pane.splitDown"]).toBeDefined();
    expect(m["object.describe"]?.targetOnly).toBe(true);
    expect(m["filter.focusCel"]).toBeUndefined();
  });

  it("the travel keys while the pane shows the past", () => {
    expect(byId(offers({ focus: "table", traveling: true }))["travel.prev"]).toBeDefined();
    expect(byId(offers({ focus: "table" }))["travel.prev"]).toBeUndefined();
  });

  it("the row's kind decides as in the row menu: a target's only, disabled with why, read-only", () => {
    const rule: SafetyRule = { context: "prod", label: "PROD", readOnly: true, confirm: [] };
    const m = byId(offers({ focus: "table", hasRow: true, row: pod, rule }));
    expect(m["object.scale"]).toMatchObject({ targetOnly: true, disabled: undefined });
    expect(m["object.exec"]?.disabled).toBe("read-only context");
    expect(m["object.delete"]?.disabled).toBe("read-only context");
    expect(m["object.describe"]).toMatchObject({ disabled: undefined });
    expect(m["object.describe"]?.targetOnly).toBeUndefined();
    expect(m["object.describeSplit"]).toMatchObject({ label: "describe in a split", disabled: undefined });
    expect(m["object.editSplit"]?.disabled).toBe("read-only context");
  });

  it("marked rows: the multi labels", () => {
    const m = byId(offers({ focus: "table", hasRow: true, row: pod, marked: [{ key: "a", kind: "Pod", name: "a" }, { key: "b", kind: "Pod", name: "b" }] as never }));
    expect(m["object.delete"]?.label).toBe("delete 2…");
  });

  it("shows the user's keys, not the defaults", () => {
    const mine: Binding[] = [...defaultBindings.filter((b) => b.command !== "pane.splitDown"), { key: "Ctrl+Shift+S", command: "pane.splitDown" }];
    expect(byId(offers({ focus: "table" }, mine))["pane.splitDown"]?.shortcut).toBe("⌃⇧S");
  });
});
