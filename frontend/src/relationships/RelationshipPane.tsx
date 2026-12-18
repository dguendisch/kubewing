import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flash, jumpTo, moveHistory, openRelationshipObject } from "../commands";
import { HistoryButtons } from "../components/HistoryNav";
import { PaneWhere } from "../components/Pane";
import { StatusMessage } from "../components/ErrorDetail";
import { useKey } from "../components/Travel";
import { GrepField } from "../components/GrepField";
import { SearchButton } from "../components/FilterBar";
import { grepRanges, parseGrep } from "../components/grep";
import { highlightGrep as highlight } from "../components/grepHighlight";
import { claimFocus } from "../editor/focus";
import { prettyKey, type CommandId } from "../keys/keymap";
import { bridge, setUI, useUI } from "../store/store";
import * as S from "../store/state";
import type { JumpTarget, RelationshipGroup, RelationshipNode, RelationshipPage, SafetyRule } from "../transport/types";
import { branchKey, identity, mergePage, newTree, relationshipCells, relationshipControls, treeRows, visibleSelection, type RelationshipView, type TreeRow } from "./model";
import { RelationshipMenu, type RelationshipAction } from "./RelationshipMenu";
import { RBACPane } from "./RBACPane";
import { AccessPane } from "../access/AccessPane";
import { rbacLabel, supportsRBAC } from "./rbac";

const label = (n: RelationshipNode) => n.object.kind.toLowerCase() + " " + n.object.name;
const button = "shrink-0 rounded px-1 hover:bg-bg-hover disabled:opacity-40";

type Props = { pane: S.PaneState; rule?: SafetyRule; focused: boolean; filterField?: S.FilterField };
export function RelationshipPane(props: Props) {
  if (props.pane.relationships?.mode === "access") return <AccessPane key={props.pane.relationships.id} {...props} />;
  return props.pane.relationships?.mode === "rbac" ? <RBACPane key={props.pane.relationships.id} {...props} /> : <RelationshipTree {...props} />;
}

function RelationshipTree({ pane, rule, focused, filterField }: Props) {
  const view = pane.relationships!;
  const rows = treeRows(view);
  const terms = useMemo(() => parseGrep(view.query), [view.query]);
  const refreshKey = useKey("source.refresh");
  const kinds = new Map<string, Set<string>>();
  for (const r of rows) if (r.node) {
    const o = r.node.object;
    const groups = kinds.get(o.kind) ?? new Set<string>();
    groups.add(o.apiVersion.includes("/") ? o.apiVersion.split("/")[0]! : "core");
    kinds.set(o.kind, groups);
  }
  const siblings = new Map<string | undefined, TreeRow[]>();
  for (const row of rows) siblings.set(row.parent, [...(siblings.get(row.parent) ?? []), row]);
  const selected = visibleSelection(view, rows);
  const current = rows.find((r) => r.path === selected);
  const tree = useRef<HTMLDivElement>(null);
  const grep = useRef<HTMLInputElement>(null);
  const activeBranches = useRef(new Set<string>());
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [scanAsked, setScanAsked] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const overlay = useUI((s) => s.overlay);
  const menu = overlay?.kind === "relationshipMenu" && overlay.pane === pane.id ? overlay : undefined;
  const requests = useRef(new Set<string>());
  const alive = useRef(true);
  const update = (f: (v: RelationshipView) => RelationshipView) => setUI((s) => S.updatePane(s, pane.id, (p) => p.relationships?.id === view.id ? { ...p, relationships: f(p.relationships) } : p));
  const latest = () => useUI.getState().panes[pane.id]?.relationships;
  const select = (path: string) => update((v) => ({ ...v, selected: path }));
  const toTree = () => setUI((s) => s.focus === "filter" ? { ...s, focus: "table" } : s);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const id of requests.current) void bridge().cancelRelationship(id).catch(() => {});
      requests.current.clear();
    };
  }, [view.id]);
  async function request<T>(f: (id: string) => Promise<T>): Promise<T> {
    const id = crypto.randomUUID();
    requests.current.add(id);
    try { return await f(id); } finally { requests.current.delete(id); }
  }

  useLayoutEffect(() => { if (tree.current) tree.current.scrollTop = view.scroll; }, [view.id]);
  useEffect(() => {
    const input = grep.current;
    // As in the table header: shortcuts select the text, a click keeps its caret.
    if (filterField === "grep" && input && document.activeElement !== input) { input.focus(); input.select(); }
    else if (!filterField && document.activeElement === input) input?.blur();
  }, [filterField]);
  useEffect(() => {
    if (!focused || menu) return;
    const focus = () => tree.current?.focus({ preventScroll: true });
    focus();
    const release = claimFocus(focus);
    // A dismissing header click can focus the dock container after this effect.
    const frame = requestAnimationFrame(focus);
    return () => { cancelAnimationFrame(frame); release(); };
  }, [focused, !!menu, view.id]);
  useEffect(() => {
    tree.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  async function load(row: TreeRow, more = false) {
    const g = row.group, key = row.cacheKey;
    if (!g || !key || activeBranches.current.has(key) || refreshing) return;
    if (activeBranches.current.size >= 4) return flash(pane.id, "Four branches are loading; expand this one when they finish.");
    if (g.scan && !g.scan.namespace && scanAsked !== key) { setScanAsked(key); return; }
    setScanAsked(undefined);
    activeBranches.current.add(key);
    setLoading((s) => new Set(s).add(key));
    setErrors((s) => ({ ...s, [key]: "" }));
    update((v) => ({ ...v, expanded: { ...v.expanded, [row.more ? row.parent! : row.path]: true } }));
    try {
      const cursor = more ? latest()?.pages[key]?.next ?? "" : "";
      const page = await request((id) => bridge().relationshipBranch(pane.serverId!, g, cursor, id));
      if (!alive.current) return;
      update((v) => ({ ...v, pages: { ...v.pages, [key]: more ? mergePage(v.pages[key], page) : page } }));
    } catch (e) {
      if (alive.current) setErrors((s) => ({ ...s, [key]: String((e as Error).message ?? e) }));
    } finally { activeBranches.current.delete(key); if (alive.current) setLoading((s) => { const n = new Set(s); n.delete(key); return n; }); }
  }

  function expand(row: TreeRow, toggle = false) {
    if (row.cycle) { select(row.cycle); return; }
    if (row.empty) return;
    if (row.more) { void load(row, true); return; }
    if (row.group && row.cacheKey && (!view.pages[row.cacheKey] || errors[row.cacheKey])) { void load(row); return; }
    const open = !!view.expanded[row.path];
    if (open && !toggle) {
      const child = rows.find((r) => r.parent === row.path);
      if (child) select(child.path);
    } else update((v) => ({ ...v, expanded: { ...v.expanded, [row.path]: !open } }));
  }

  function makeRoot(row: TreeRow) {
    if (!row.node || row.node.error) return;
    const next = newTree(row.node);
    setUI((s) => S.updatePane(S.pushHistory(s, pane.id, view.sourceKey), pane.id, (p) => ({ ...p, relationships: next })));
  }

  function showRBAC(node: RelationshipNode) {
    setUI((s) => {
      const x = S.pushHistory(S.closeOverlay(s), pane.id, view.sourceKey);
      if (node === view.root) return S.updatePane(x, pane.id, (p) => ({ ...p, relationships: { ...view, mode: "rbac" } }));
      return S.updatePane(x, pane.id, (p) => ({ ...p, relationships: { ...newTree(node), mode: "rbac" } }));
    });
  }

  function tables(row: TreeRow): { label: string; target: JumpTarget }[] {
    if (row.group?.target) return [{ label: row.group.kind ?? row.group.target.resource, target: row.group.target }];
    const refs = row.group?.references?.map((r) => r.object) ?? (row.node ? [row.node.object] : []);
    const byType = new Map<string, typeof refs>();
    for (const r of refs) { if (!r.resource) continue; const key = r.resource + "/" + (r.namespace ?? ""); byType.set(key, [...(byType.get(key) ?? []), r]); }
    return [...byType.values()].map((list) => ({ label: list[0]!.kind + (list[0]!.namespace ? " · " + list[0]!.namespace : ""), target: {
      resource: list[0]!.resource, namespace: list[0]!.namespace,
      filter: list.map((r) => "(o.metadata.name == " + JSON.stringify(r.name) + (r.uid ? " && o.metadata.uid == " + JSON.stringify(r.uid) : "") + ")").join(" || "),
    } }));
  }
  const tableOptions = current ? tables(current) : [];
  const openTable = (target: JumpTarget) => { void jumpTo(pane.id, target, true, view.sourceKey, "row"); };

  function actions(row: TreeRow): RelationshipAction[] {
    const items: RelationshipAction[] = [];
    const node = row.node;
    if (node) {
      items.push({ id: "yaml", label: "view YAML", group: "view", command: "detail.open", splitCommand: "detail.openSplit", disabled: node.error, run: () => void openRelationshipObject(pane.id, node), split: () => void openRelationshipObject(pane.id, node, "pane") });
      items.push({ id: "actions", label: "object actions…", group: "view", disabled: node.error, run: () => void openRelationshipObject(pane.id, node, "here", "object.menu") });
      if (supportsRBAC(node.object)) items.push({ id: "rbac", label: rbacLabel(node.object.kind) + "…", group: "view", disabled: node.error, run: () => showRBAC(node) });
      if (row.path !== "root") items.push({ id: "root", label: "make root", group: "navigate", command: "relationships.root", disabled: node.error, run: () => makeRoot(row) });
    }
    const targets = tables(row);
    for (const t of targets) items.push({ id: "table:" + t.label, label: "open as table" + (targets.length > 1 ? " · " + t.label : ""), group: "navigate", command: targets.length === 1 ? "relationships.table" : undefined, run: () => openTable(t.target) });
    return items;
  }
  function openMenu(row: TreeRow, at?: { x: number; y: number }) {
    select(row.path);
    const index = Math.max(0, actions(row).findIndex((a) => !a.disabled));
    setUI((s) => S.openOverlay(S.focusPane(S.closeOverlay(s), pane.id), { kind: "relationshipMenu", pane: pane.id, key: row.path, index, at }));
  }
  const menuRow = menu ? rows.find((r) => r.path === menu.key) : undefined;
  const menuItems = menuRow ? actions(menuRow) : [];
  function runMenu(index: number, split = false) {
    const item = menuItems[index];
    const run = split ? item?.split : item?.run;
    if (!run || item?.disabled) return;
    setUI(S.closeOverlay);
    run();
  }

  async function refresh() {
    if (refreshing || activeBranches.current.size) return;
    setRefreshing(true); setErrors({});
    // Rebuild only previously loaded groups using fresh descriptors, including
    // changed selectors/references. Keep enough pages to cover the old view.
    const old = new Map(treeRows(view, true).filter((r) => r.group && r.owner && r.cacheKey && view.pages[r.cacheKey]).map((r) => [identity(r.owner!.object) + "/" + r.group!.id, view.pages[r.cacheKey!]!]));
    try {
      const root = view.root.recorded ? view.root : await request((id) => bridge().relationshipRefresh(pane.serverId!, view.root.object, id));
      const pages: Record<string, RelationshipPage> = {};
      const seen = new Set<string>();
      const queue: { n: RelationshipNode; g: RelationshipGroup }[] = [];
      const enqueue = (n: RelationshipNode) => { for (const g of n.groups) if (old.has(identity(n.object) + "/" + g.id)) queue.push({ n, g }); };
      enqueue(root);
      while (queue.length && alive.current) {
        const batch = queue.splice(0, 4);
        await Promise.all(batch.map(async ({ n, g }) => {
          const key = branchKey(n, g); if (seen.has(key)) return; seen.add(key);
          try {
            const prev = old.get(identity(n.object) + "/" + g.id)!;
            let page = await request((id) => bridge().relationshipBranch(pane.serverId!, g, "", id));
            pages[key] = page;
            while (page.next && (page.loadedPages ?? 1) < (prev.loadedPages ?? 1) && alive.current) {
              page = mergePage(page, await request((id) => bridge().relationshipBranch(pane.serverId!, g, page.next!, id)));
              pages[key] = page;
            }
            for (const child of page.items) enqueue(child);
            for (const child of page.groups ?? []) if (old.has(identity(n.object) + "/" + child.id)) queue.push({ n, g: child });
          } catch (e) { if (alive.current) setErrors((s) => ({ ...s, [key]: String((e as Error).message ?? e) })); }
        }));
      }
      if (alive.current) update((v) => ({ ...v, root, pages }));
    } catch (e) { if (alive.current) flash(pane.id, String(e), true); }
    finally { if (alive.current) setRefreshing(false); }
  }

  function command(cmd: CommandId): boolean {
    if (menu) {
      switch (cmd) {
        case "row.down":
        case "row.up": {
          const index = S.wrapIndex(menuItems, menu.index ?? 0, cmd === "row.down" ? 1 : -1, (a) => !a.disabled);
          if (index !== undefined) setUI((s) => s.overlay === menu ? { ...s, overlay: { ...menu, index } } : s);
          return true;
        }
        case "menu.run": runMenu(menu.index ?? 0); return true;
        case "menu.runSplit": runMenu(menu.index ?? 0, true); return true;
        case "source.refresh": setUI(S.closeOverlay); void refresh(); return true;
        case "detail.close":
        case "object.menu": setUI(S.closeOverlay); return true;
      }
      return false;
    }
    if (cmd === "filter.focus") { setUI((s) => ({ ...S.focusPane(s, pane.id), focus: "filter", filterField: "grep" })); return true; }
    if (cmd === "filter.blur") { toTree(); return true; }
    if (cmd === "source.refresh") { void refresh(); return true; }
    if (cmd === "detail.close") {
      if (pane.back?.length) void moveHistory("back", pane.id);
      else setUI((s) => S.closePane(s, pane.id));
      return true;
    }
    if (!current) return false;
    const index = rows.indexOf(current);
    switch (cmd) {
      case "row.down": select(rows[Math.min(rows.length - 1, index + 1)]!.path); return true;
      case "row.up": select(rows[Math.max(0, index - 1)]!.path); return true;
      case "row.first": select(rows[0]!.path); return true;
      case "row.last": select(rows.at(-1)!.path); return true;
      case "relationships.expand": expand(current); return true;
      case "relationships.collapse":
        if (view.expanded[current.path]) update((v) => ({ ...v, expanded: { ...v.expanded, [current.path]: false } }));
        else if (current.parent) select(current.parent);
        return true;
      case "relationships.root": makeRoot(current); return true;
      case "relationships.table": if (tableOptions.length === 1) openTable(tableOptions[0]!.target); else openMenu(current); return true;
      case "detail.open":
      case "detail.openSplit":
        if (current.cycle) select(current.cycle);
        else if (current.node) void openRelationshipObject(pane.id, current.node, cmd === "detail.openSplit" ? "pane" : "here");
        else expand(current, true);
        return true;
      case "object.menu": openMenu(current); return true;
      case "object.rbac": if (current.node && !current.node.error && supportsRBAC(current.node.object)) showRBAC(current.node); return true;
      case "object.jump":
      case "object.events":
        if (current.node) void openRelationshipObject(pane.id, current.node, "here", cmd);
        return true;
    }
    return false;
  }
  const control = useRef(command); control.current = command;
  useEffect(() => {
    const run = (cmd: CommandId) => control.current(cmd);
    relationshipControls.set(pane.id, run);
    return () => { if (relationshipControls.get(pane.id) === run) relationshipControls.delete(pane.id); };
  }, [pane.id]);

  const explanation = current?.node?.error ?? current?.node?.reasons?.join("; ") ?? current?.group?.reason ?? "";
  const selectedPage = current?.cacheKey ? view.pages[current.cacheKey] : undefined;
  const fetched = selectedPage?.fetchedAt ?? current?.node?.fetchedAt;
  const parentNode = current?.parent ? rows.find((r) => r.path === current.parent)?.owner : undefined;
  return <>
    <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-bg-elev px-2 py-1">
      <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <HistoryButtons pane={pane} />
        <PaneWhere pane={{ ...pane, spec: { ...pane.spec, namespace: view.root.object.namespace ?? "" }, type: view.root.object.resource, kind: view.root.object.kind }} rule={rule} />
        <span className="font-semibold text-accent">Relationship tree</span>
        <span className="min-w-0 truncate" title={label(view.root)}>{label(view.root)}</span>
      </div>
      {view.query || filterField === "grep" ? (
        <GrepField ref={grep} applied={view.query} focused={filterField === "grep"} onApply={(query) => update((v) => ({ ...v, query }))}
          onFocus={() => command("filter.focus")} onDone={toTree} onBlur={toTree} scope="Loaded relationships only: kind, name, namespace and status"
          box={`${filterField === "grep" && !view.query ? "kw-filter-in " : ""}order-last w-full min-w-0 @3xl/pane:order-none @3xl/pane:w-48 @3xl/pane:shrink-0`} />
      ) : <SearchButton onOpen={() => command("filter.focus")} />}
    </header>
    {view.root.recorded ? <div role="note" className="border-b border-border px-2 py-1 text-warn">Root from recorded/deleted state; related objects use current cluster data.</div> : null}
    <div ref={tree} role="tree" aria-label="relationship tree" aria-busy={refreshing || undefined} aria-activedescendant={rows.length ? pane.id + ":" + selected : undefined} tabIndex={0} className="min-h-0 flex-1 overflow-auto py-1 outline-none" onScroll={(e) => { const scroll = e.currentTarget.scrollTop; update((v) => v.scroll === scroll ? v : { ...v, scroll }); }}>
      {rows.map((row) => {
        const n = row.node, g = row.group;
        const ranges = n ? grepRanges(relationshipCells(n), terms) : [];
        const page = row.cacheKey ? view.pages[row.cacheKey] : undefined;
        const busy = !!row.cacheKey && loading.has(row.cacheKey);
        const error = row.cacheKey ? errors[row.cacheKey] : undefined;
        const expandable = !row.cycle && !row.more && !row.empty && (!!g || !!n?.groups.length);
        const text = row.empty ? "No related objects" : row.more ? "Load more…" : n ? label(n) : g!.label;
        return <div key={row.path} id={pane.id + ":" + row.path} role="treeitem" aria-label={[text, n?.object.namespace, n?.status, row.cycle ? "already above" : ""].filter(Boolean).join(" · ")} aria-level={row.depth} aria-setsize={siblings.get(row.parent)!.length} aria-posinset={siblings.get(row.parent)!.indexOf(row) + 1} aria-selected={row.path === selected} aria-expanded={expandable ? !!view.expanded[row.path] : undefined} aria-busy={busy || undefined} data-selected={row.path === selected || undefined} title={[text, n?.error, n?.reasons?.join("; "), g?.reason].filter(Boolean).join(" · ")}
          className={"relative flex min-h-6 cursor-default items-baseline gap-2 pr-2 " + (row.path === selected ? "bg-bg-hover " : "") + (g || row.empty || row.more ? "text-fg-muted" : "text-fg")}
          style={{ paddingLeft: (row.depth - 1) * 14 + 8 }}
          onClick={() => { select(row.path); tree.current?.focus(); if (row.more) void load(row, true); }} onDoubleClick={() => { if (n && !row.cycle) void openRelationshipObject(pane.id, n); else expand(row, true); }}
          onContextMenu={(e) => { e.preventDefault(); openMenu(row, { x: e.clientX, y: e.clientY }); }}>
          {Array.from({ length: row.depth - 1 }, (_, i) => <span key={i} aria-hidden className="pointer-events-none absolute inset-y-0 border-l border-border opacity-50" style={{ left: 13 + i * 14 }} />)}
          <button tabIndex={-1} aria-label={expandable ? (view.expanded[row.path] ? "collapse " : "expand ") + text : row.cycle ? "go to ancestor" : row.more ? "load more" : undefined} className="w-3 shrink-0 text-fg-muted" disabled={!expandable && !row.cycle && !row.more} onClick={(e) => { e.stopPropagation(); select(row.path); expand(row, true); }}>{row.cycle ? "↩" : row.more ? "+" : expandable ? view.expanded[row.path] ? "▾" : "▸" : ""}</button>
          <span className="min-w-0 flex-1 truncate">{n ? <><span className="text-accent">{highlight(n.object.kind.toLowerCase(), ranges[0])}{(kinds.get(n.object.kind)?.size ?? 0) > 1 ? " (" + (n.object.apiVersion.includes("/") ? n.object.apiVersion.split("/")[0] : "core") + ")" : ""}</span> {highlight(n.object.name, ranges[1])}{n.object.namespace !== view.root.object.namespace && n.object.namespace ? <span className="text-fg-muted"> · {highlight(n.object.namespace, ranges[2])}</span> : null}</> : text}{row.cycle ? " · already above" : ""}{n?.reasons && n.reasons.length > 1 ? " · " + n.reasons.length + "×" : ""}</span>
          <span className={"shrink-0 text-small " + (n?.tone === "bad" ? "text-bad" : n?.tone === "warn" ? "text-warn" : "text-fg-muted")}>{busy ? "…" : error ? "Failed · retry" : n?.status ? highlight(n.status, ranges[3]) : (page && !row.more ? page.groups?.length ? page.groups.length + " types" : page.items.length + (page.next ? "+" : "") : "")}</span>
        </div>;
      })}
      {!rows.length ? <div className="px-2 text-fg-muted">No matching loaded objects</div> : null}
    </div>
    {scanAsked ? <div role="alert" className="flex flex-wrap items-center gap-2 border-t border-border px-2 py-1 text-warn">This scan lists every type in all namespaces.
      <button className={button} onClick={() => { const row = rows.find((r) => r.cacheKey === scanAsked); if (row) void load(row); }}>Scan all namespaces and cluster types</button>
      <button className={button} onClick={() => setScanAsked(undefined)}>Cancel</button>
    </div> : null}
    {menu && menuRow ? <RelationshipMenu key={menu.key} paneId={pane.id} row={menuRow} menu={menu} items={menuItems} tree={tree} onRun={runMenu} /> : null}
    <footer className="border-t border-border bg-bg-elev px-2 py-1 text-small text-fg-muted">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-all select-text">{current?.node ? label(current.node) + (explanation ? " · " : "") : ""}{explanation}</span>
        {parentNode && current?.node?.line !== undefined ? <button className={button} onClick={() => void openRelationshipObject(pane.id, parentNode, "pane", undefined, current.node!.line)}>Show referring field</button> : null}
        {current?.cacheKey && errors[current.cacheKey] ? <button className={button} onClick={() => void load(current)}>Retry</button> : null}
        {tableOptions.length === 1 ? <button className={button} onClick={() => openTable(tableOptions[0]!.target)}>Open as table</button> : null}
        {current?.node && !current.node.error && current.path !== "root" ? <button className={button} onClick={() => makeRoot(current)}>Make root</button> : null}
        {current?.node && !current.node.error && supportsRBAC(current.node.object) ? <button className={button} onClick={() => showRBAC(current.node!)}>{rbacLabel(current.node.object.kind)}…</button> : null}
      </div>
      {current?.cacheKey && errors[current.cacheKey] ? <div role="alert" className="text-warn">{errors[current.cacheKey]}</div> : null}
      {selectedPage?.note ? <div>{selectedPage.note}</div> : null}
      <div>{refreshing ? <span role="status">Refreshing… · </span> : fetched ? "Fetched " + new Date(fetched).toLocaleTimeString() + " · " : ""}↑↓ move · ←→ expand/fold · ⏎ YAML · ⇧⏎ split · ⌘⏎ actions · / grep (loaded only){refreshKey ? " · " + prettyKey(refreshKey) + " refresh" : ""}</div>
      <StatusMessage pane={pane} className="block" />
    </footer>
  </>;
}
