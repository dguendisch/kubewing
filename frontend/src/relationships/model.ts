import type { CommandId } from "../keys/keymap";
import type { AccessState } from "../access/model";
export const relationshipControls = new Map<string, (command: CommandId) => boolean>();
import type { RBACReport, RelationshipGroup, RelationshipIdentity, RelationshipNode, RelationshipPage } from "../transport/types";
import { matchGrep, parseGrep } from "../components/grep";

export interface RelationshipView {
  id: string;
  root: RelationshipNode;
  /** Root is the displayed row's recorded version until Make root changes it. */
  sourceKey?: string;
  pages: Record<string, RelationshipPage>;
  expanded: Record<string, boolean>;
  selected: string;
  scroll: number;
  query: string;
  /** RBAC and access checks reuse the tree's root, history and split navigation. */
  mode?: "rbac" | "access";
  access?: AccessState;
  rbac?: { namespace: string; query: string; hideClusterWide?: boolean; selected: number; scroll: number; report?: RBACReport };
}

export const identity = (r: RelationshipIdentity) => JSON.stringify([r.resource || r.apiVersion.split("/")[0], r.kind, r.namespace ?? "", r.name, r.uid ?? ""]);
export const branchKey = (n: RelationshipNode, g: RelationshipGroup) => JSON.stringify([identity(n.object), g]);
export const newTree = (root: RelationshipNode, sourceKey?: string): RelationshipView => ({ id: crypto.randomUUID(), root, sourceKey, pages: {}, expanded: { root: true }, selected: "root", scroll: 0, query: "" });
/** Text fields searched and highlighted with the same grep syntax as table cells. */
export const relationshipCells = (n: RelationshipNode) => [n.object.kind.toLowerCase(), n.object.name, n.object.namespace ?? "", n.status ?? ""];

export interface TreeRow {
  path: string;
  parent?: string;
  depth: number;
  node?: RelationshipNode;
  group?: RelationshipGroup;
  owner?: RelationshipNode;
  cacheKey?: string;
  cycle?: string;
  more?: boolean;
  empty?: boolean;
}

/** Flatten paths, not objects: sharing an object never shares expansion/selection. */
export function treeRows(view: RelationshipView, allLoaded = false): TreeRow[] {
  const out: TreeRow[] = [];
  const finding = allLoaded || !!view.query.trim();
  function node(n: RelationshipNode, path: string, parent: string | undefined, depth: number, ancestors: Map<string, string>) {
    const key = identity(n.object);
    const cycle = ancestors.get(key);
    out.push({ path, parent, depth, node: n, cycle });
    if (cycle || (!finding && !view.expanded[path])) return;
    const seen = new Map(ancestors).set(key, path);
    for (const g of n.groups) group(n, g, path, depth + 1, seen);
  }
  function group(owner: RelationshipNode, g: RelationshipGroup, parent: string, depth: number, ancestors: Map<string, string>) {
    const path = parent + "/g:" + encodeURIComponent(g.id);
    const cacheKey = branchKey(owner, g);
    out.push({ path, parent, depth, group: g, owner, cacheKey });
    const page = view.pages[cacheKey];
    if (!page || (!finding && !view.expanded[path])) return;
    for (const n of page.items) node(n, path + "/o:" + encodeURIComponent(identity(n.object)), path, depth + 1, ancestors);
    for (const child of page.groups ?? []) group(owner, child, path, depth + 1, ancestors);
    if (page.next) out.push({ path: path + "/more", parent: path, depth: depth + 1, group: g, owner, cacheKey, more: true });
    if (!page.items.length && !page.groups?.length && !page.next) out.push({ path: path + "/empty", parent: path, depth: depth + 1, empty: true });
  }
  node(view.root, "root", undefined, 1, new Map());
  if (!finding || allLoaded) return out;
  const terms = parseGrep(view.query);
  const keep = new Set<string>();
  const byPath = new Map(out.map((r) => [r.path, r]));
  for (const r of out) {
    if (!r.node) continue;
    if (!matchGrep(terms, relationshipCells(r.node))) continue;
    let p: string | undefined = r.path;
    while (p) { keep.add(p); p = byPath.get(p)?.parent; }
  }
  return out.filter((r) => keep.has(r.path));
}

/** Keep focus by path when pages arrive, falling back to a surviving ancestor. */
export function visibleSelection(view: RelationshipView, rows = treeRows(view)): string {
  let path = view.selected;
  const paths = new Set(rows.map((r) => r.path));
  while (path && !paths.has(path)) path = path.slice(0, path.lastIndexOf("/"));
  return path || rows[0]?.path || "root";
}

export function mergePage(previous: RelationshipPage | undefined, page: RelationshipPage): RelationshipPage {
  const nodes = new Map((previous?.items ?? []).map((n) => [identity(n.object), n]));
  for (const n of page.items) nodes.set(identity(n.object), n);
  return { ...page, loadedPages: (previous?.loadedPages ?? (previous ? 1 : 0)) + (page.loadedPages ?? 1), items: [...nodes.values()].sort((a, b) => (a.object.kind + "/" + a.object.name + "/" + (a.object.namespace ?? "")).localeCompare(b.object.kind + "/" + b.object.name + "/" + (b.object.namespace ?? ""))) };
}
