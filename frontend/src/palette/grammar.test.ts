import { describe, expect, it } from "vitest";
import { rankTerms } from "../complete/complete";
import type { ResourceType } from "../transport/types";
import { offers } from "./applies";
import { absorb, accept, actionOf, candidatesFor, enter, pop, stageOf, type Line, type Sources } from "./grammar";

const types: ResourceType[] = [
  { name: "pods", group: "", version: "v1", kind: "Pod", singular: "pod", shortNames: ["po"], namespaced: true },
  { name: "deployments", group: "apps", version: "v1", kind: "Deployment", singular: "deployment", shortNames: ["deploy"], namespaced: true },
  { name: "nodes", group: "", version: "v1", kind: "Node", singular: "node", shortNames: ["no"], namespaced: false },
];
const src: Sources = { offers: offers({ focus: "table", hasRow: true }), hasRow: true, types, namespaces: ["default", "kube-system"], contexts: ["dev", "prod"] };
const line = (text: string): Line => ({ chips: [], text });
const chips = (l: Line) => l.chips.map((c) => `${c.kind}:${c.value}`);
const typed = (text: string) => absorb(line(text), src);
/** A command picked, then text typed after it. */
const cmd = (id: string, text = "") => absorb({ chips: [{ kind: "command", value: id, label: id }], text }, src);

describe("palette stages", () => {
  it("a command first; a row action then takes a target, open a type", () => {
    expect(stageOf(line("desc"))).toEqual({ kind: "command" });
    const d = accept(line("desc"), { kind: "command" }, { value: "object.describe", label: "describe" });
    expect(chips(d)).toEqual(["command:object.describe"]);
    expect(stageOf(d)).toEqual({ kind: "type" });
    const t = accept(d, { kind: "type" }, { value: "pods", label: "pods" });
    expect(stageOf(t)).toEqual({ kind: "name", type: "pods" });
    expect(stageOf({ ...t, text: "-" })).toEqual({ kind: "flag" });
  });

  it("jump to… lists the cursor row's entries; without a row it asks for a target", () => {
    const j = accept(line(""), { kind: "command" }, { value: "object.jump", label: "jump to…" });
    expect(stageOf(j, true)).toEqual({ kind: "item", list: "jump" });
    expect(stageOf(j, false)).toEqual({ kind: "type" });
  });

  it("type candidates: all only for open", () => {
    const d = cmd("object.describe");
    expect(candidatesFor(d, stageOf(d), src).map((c) => c.value)).not.toContain("all");
    const o = cmd("source.open");
    expect(candidatesFor(o, stageOf(o), src).map((c) => c.value)).toContain("all");
  });

  it("recently run commands come first", () => {
    const c = candidatesFor(line(""), { kind: "command" }, { ...src, recent: ["pane.splitDown"] });
    expect(c[0]).toMatchObject({ value: "pane.splitDown", group: "recent" });
    expect(c.filter((x) => x.value === "pane.splitDown")).toHaveLength(1);
  });
});

describe("commands by several words", () => {
  const found = (q: string) => rankTerms(q, candidatesFor(line(q), { kind: "command" }, src)).map((m) => m.candidate.value);
  it.each([
    ["down split", "pane.splitDown"],
    ["split describe", "object.describeSplit"],
    ["describe split", "object.describeSplit"],
    ["tab close", "tab.close"],
    ["shell right", "terminal.splitRight"], // a word it's also found by, and one of its title
    ["cluster fav", "cluster.favorite"],
    ["split down", "pane.splitDown"],
  ])("%s → %s", (q, want) => expect(found(q)[0]).toBe(want));
});

describe("typed lines become chips", () => {
  it("a kubectl line", () => {
    const l = typed("describe po etcd-0 -n kube-system ");
    expect(chips(l)).toEqual(["command:object.describe", "type:pods", "name:etcd-0", "flag:-n", "namespace:kube-system"]);
    expect(actionOf(l)).toMatchObject({ kind: "target", type: "pods", name: "etcd-0", namespace: "kube-system" });
  });

  it("type/name, --namespace=, the last word still being typed stays text", () => {
    expect(chips(typed("delete deploy/web --namespace=shop "))).toEqual(["command:object.delete", "type:deployments", "name:web", "flag:-n", "namespace:shop"]);
    const l = typed("logs po we");
    expect(chips(l)).toEqual(["command:object.logs", "type:pods"]);
    expect(l.text).toBe("we");
  });

  it("waits while a longer command could be meant", () => {
    expect(chips(typed("logs "))).toEqual([]);
    expect(chips(typed("logs a"))).toEqual([]);
    expect(chips(typed("logs po "))).toEqual(["command:object.logs", "type:pods"]);
    expect(chips(typed("rollout restart deploy web "))).toEqual(["command:object.restart", "type:deployments", "name:web"]);
  });

  it("waits while the words could search for another command, a type wins", () => {
    for (const t of ["describe s", "describe split", "describe split ", "cluster fav"]) expect(chips(typed(t)), t).toEqual([]);
    expect(chips(typed("describe sec"))).toEqual(["command:object.describe"]);
    expect(chips(typed("logs po"))).toEqual(["command:object.logs"]);
    // "describe node" is also a word for requests / limits
    expect(chips(typed("describe node"))).toEqual([]);
    expect(chips(typed("describe node n1 "))).toEqual(["command:object.describe", "type:nodes", "name:n1"]);
  });

  it("jump to…: a type stays text while it finds one of the row's entries", () => {
    const jump = (text: string) => absorb({ chips: [{ kind: "command", value: "object.jump", label: "jump to…" }], text }, { ...src, items: [{ value: "1", label: "deployment web" }] });
    expect(jump("deployment ").text).toBe("deployment ");
    expect(jump("deployment we").text).toBe("deployment we");
    expect(chips(jump("deployment db"))).toEqual(["command:object.jump", "type:deployments"]);
    expect(chips(jump("po "))).toEqual(["command:object.jump", "type:pods"]);
  });

  it("an unknown type stays text", () => {
    const l = typed("describe gizmos x ");
    expect(chips(l)).toEqual(["command:object.describe"]);
    expect(l.text).toBe("gizmos x ");
  });

  it("open with pipeline stages; an argument runs to the next stage", () => {
    const l = typed("open po -A | grep web | where o.spec.nodeName == 'n1' | sort -age");
    expect(chips(l)).toEqual(["command:source.open", "type:pods", "flag:-A", "pipe:grep", "arg:web", "pipe:where", "arg:o.spec.nodeName == 'n1'", "pipe:sort"]);
    expect(l.text).toBe("-age");
    const done = enter(l, undefined);
    expect(done.run).toMatchObject({ kind: "target", allNamespaces: true, pipes: [{ stage: "grep", arg: "web" }, { stage: "where", arg: "o.spec.nodeName == 'n1'" }, { stage: "sort", arg: "-age" }] });
  });

  it("stages alone act on the focused pane", () => {
    const l = typed("| grep web | unhealthy ");
    expect(chips(l)).toEqual(["pipe:grep", "arg:web", "pipe:unhealthy"]);
    expect(actionOf(l)).toEqual({ kind: "pipes", pipes: [{ stage: "grep", arg: "web" }, { stage: "unhealthy", arg: "" }] });
  });

  it("jump with a target instead of the row's entries", () => {
    expect(chips(typed("jump po web-0 "))).toEqual(["command:object.jump", "type:pods", "name:web-0"]);
  });
});

describe("⏎", () => {
  it("a command without more runs at once", () => {
    expect(enter(line("split d"), { value: "pane.splitDown", label: "split down" }).run).toEqual({ kind: "dispatch", command: "pane.splitDown" });
  });

  it("a row action runs on the cursor row; a list command goes on to its list", () => {
    expect(enter(line("desc"), { value: "object.describe", label: "describe" }, true).run).toEqual({ kind: "dispatch", command: "object.describe" });
    const j = enter(line("jump"), { value: "object.jump", label: "jump to…" }, true);
    expect(j.run).toBeUndefined();
    expect(stageOf(j.line, true)).toEqual({ kind: "item", list: "jump" });
    expect(enter(j.line, { value: "owner:1", label: "deployment web" }, true).run).toEqual({ kind: "item", list: "jump", value: "owner:1" });
  });

  it("a row action the cursor row can't take goes on to its target, never to the row", () => {
    const pick = { value: "object.scale", label: "scale…", targetOnly: true };
    const t = enter(line("scale"), pick, true);
    expect(t.run).toBeUndefined();
    expect(stageOf(t.line, true)).toEqual({ kind: "type" });
    expect(enter(t.line, undefined, true).run).toBeUndefined();
    // jump to… on such a row asks for a target too
    const j = enter(line("jump"), { value: "object.jump", label: "jump to…", targetOnly: true }, true);
    expect(stageOf(j.line, true)).toEqual({ kind: "type" });
  });

  it("open cluster… with nothing picked opens the dialog", () => {
    const c = enter(line("open cl"), { value: "cluster.open", label: "open cluster…" });
    expect(c.run).toBeUndefined();
    expect(enter(c.line, undefined).run).toEqual({ kind: "dispatch", command: "cluster.open" });
  });

  it("a row action's type leads on to the name; the name runs it", () => {
    expect(chips(typed("describe "))).toEqual([]); // could still be "describe in a split"
    const t = enter(cmd("object.describe"), { value: "pods", label: "pods" });
    expect(t.run).toBeUndefined();
    expect(enter(t.line, undefined).run).toBeUndefined();
    expect(enter({ ...t.line, text: "web-0" }, undefined).run).toMatchObject({ kind: "target", type: "pods", name: "web-0" });
  });

  it("open runs with the type alone", () => {
    expect(enter(cmd("source.open"), { value: "pods", label: "pods" }).run).toMatchObject({ kind: "target", type: "pods", name: undefined });
  });

  it("all namespaces in a namespace list is -A", () => {
    const n = accept(typed("open po -n "), { kind: "namespace" }, { value: "", label: "all namespaces" });
    expect(chips(n)).toEqual(["command:source.open", "type:pods", "flag:-A"]);
  });
});

describe("⌫ on an empty field", () => {
  it("takes the last chip back, its text for editing where it was typed", () => {
    const l = typed("describe po web-0 ");
    expect(pop(l)).toEqual({ chips: l.chips.slice(0, 2), text: "web-0" });
    expect(pop({ chips: l.chips.slice(0, 2), text: "" })).toEqual({ chips: l.chips.slice(0, 1), text: "" });
  });
});
