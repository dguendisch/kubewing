import { describe, expect, it } from "vitest";
import { branchKey, mergePage, newTree, treeRows, visibleSelection } from "./model";
import type { RelationshipGroup, RelationshipNode, RelationshipPage } from "../transport/types";
import { initialState, moveHistory, openObject, pushHistory, updatePane } from "../store/state";

const node = (name: string, groups: RelationshipGroup[] = []): RelationshipNode => ({ object: { resource: "pods", apiVersion: "v1", kind: "Pod", name, namespace: "shop", uid: name }, groups, fetchedAt: "2026-11-29T12:00:00Z" });
const group = (id: string): RelationshipGroup => ({ id, label: id, reason: id, target: { resource: "pods" } });
const page = (...items: RelationshipNode[]): RelationshipPage => ({ items, fetchedAt: "2026-11-29T12:00:00Z" });

describe("relationship paths", () => {
  it("expands shared objects independently and makes ancestor cycles terminal", () => {
    const a = group("a"), b = group("b"), back = group("back");
    const root = node("root", [a, b]), shared = node("shared", [back]);
    const v = newTree(root);
    v.pages = { [branchKey(root, a)]: page(shared), [branchKey(root, b)]: page(shared), [branchKey(shared, back)]: page(root) };
    v.expanded["root/g:a"] = v.expanded["root/g:b"] = true;
    const paths = treeRows(v).filter((r) => r.node?.object.name === "shared").map((r) => r.path);
    expect(paths).toHaveLength(2);
    v.expanded[paths[0]!] = true;
    v.expanded[paths[0]! + "/g:back"] = true;
    const rows = treeRows(v);
    expect(rows.filter((r) => r.group?.id === "back")).toHaveLength(1);
    expect(rows.find((r) => r.cycle)?.cycle).toBe("root");
    expect(rows.filter((r) => r.node?.object.name === "root")).toHaveLength(2);
  });

  it("grep searches cached collapsed branches with ancestors and distinguishes an empty partial page", () => {
    const g = group("children"), root = node("root", [g]), v = newTree(root);
    v.pages[branchKey(root, g)] = { ...page(), next: "page2" };
    v.expanded["root/g:children"] = true;
    expect(treeRows(v).some((r) => r.more)).toBe(true);
    expect(treeRows(v).some((r) => r.empty)).toBe(false);
    v.pages[branchKey(root, g)] = page(node("needle"));
    v.expanded["root/g:children"] = false;
    v.query = "pod needle shop";
    expect(treeRows(v).map((r) => r.node?.object.name ?? r.group?.id)).toEqual(["root", "children", "needle"]);
    v.query = "not loaded";
    expect(treeRows(v)).toEqual([]);
  });

  it("uses table grep syntax across object fields while retaining ancestors", () => {
    const g = group("children"), root = node("root", [g]), v = newTree(root);
    v.pages[branchKey(root, g)] = page({ ...node("web-a"), status: "Running" }, { ...node("web-b"), status: "Pending" }, node("other"));
    for (const [query, names] of [
      ["^pod$ ^web !pending", ["web-a"]],
      ["web-b$ | ^other$", ["web-b", "other"]],
      ['"pod web-a" shop', ["web-a"]],
      ["RUNNING", ["web-a"]],
      ["^running$ !web-a", []],
    ] as [string, string[]][]) {
      v.query = query;
      expect(treeRows(v).filter((r) => r.node && r.path !== "root").map((r) => r.node!.object.name)).toEqual(names);
      expect(treeRows(v).some((r) => r.group?.id === "children")).toBe(!!names.length);
    }
  });

  it("merges pages by UID, retains same-name recreations, and keeps selection by path", () => {
    const old = node("same"), replacement = { ...node("same"), object: { ...old.object, uid: "new" } };
    const merged = mergePage(page(old), page(old, replacement));
    expect(merged.items).toHaveLength(2);
    const g = group("children"), root = node("root", [g]), v = newTree(root);
    v.pages[branchKey(root, g)] = merged;
    v.expanded["root/g:children"] = true;
    v.selected = treeRows(v).find((r) => r.node?.object.uid === "new")!.path;
    expect(visibleSelection(v)).toBe(v.selected);
    v.pages[branchKey(root, g)] = page(old);
    expect(visibleSelection(v)).toBe("root/g:children");
  });

  it("restores expansion, selection and scroll through YAML and root history", () => {
    const tree = { ...newTree(node("root")), scroll: 420, selected: "root/g:owners" };
    let s = initialState();
    s = updatePane(s, "v1", (p) => ({ ...p, serverId: "source", relationships: tree }));
    s = openObject(s, "v1", { key: "root", view: "yaml" });
    expect(s.panes.v1!.relationships).toBeUndefined();
    s = moveHistory(s, "v1", "back", "root").state;
    expect(s.panes.v1!.relationships).toBe(tree);
    s = updatePane(pushHistory(s, "v1", "root"), "v1", (p) => ({ ...p, relationships: newTree(node("other")) }));
    expect(moveHistory(s, "v1", "back", undefined).state.panes.v1!.relationships).toBe(tree);
  });
});
