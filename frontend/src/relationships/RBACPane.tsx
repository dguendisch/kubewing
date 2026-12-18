import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flash, moveHistory, openRelationshipObject } from "../commands";
import { GrepField } from "../components/GrepField";
import { SearchButton } from "../components/FilterBar";
import { HistoryButtons } from "../components/HistoryNav";
import { useKey } from "../components/Travel";
import { PaneWhere } from "../components/Pane";
import { StatusMessage } from "../components/ErrorDetail";
import { grepRanges, matchGrep, parseGrep, type Range } from "../components/grep";
import { highlightGrep } from "../components/grepHighlight";
import { Combobox } from "../complete/Combobox";
import { namespaceCandidates } from "../complete/complete";
import { useCatalog } from "../complete/useCatalog";
import { claimFocus } from "../editor/focus";
import { prettyKey, type CommandId } from "../keys/keymap";
import { bridge, setUI, useUI } from "../store/store";
import * as S from "../store/state";
import type { RBACSubject, RelationshipIdentity, SafetyRule } from "../transport/types";
import { newTree, relationshipControls, type RelationshipView } from "./model";
import { grantScope, objectLabel, permissionsKind, rbacLabel, rbacRows, ruleCells, subjectLabel } from "./rbac";

const button = "shrink-0 rounded px-1 text-accent hover:bg-bg-hover disabled:opacity-40";
const cell = "border-b border-border px-2 py-1 text-left align-top";
const clickTarget = (e: { metaKey: boolean; shiftKey: boolean }): S.ClusterTarget => e.metaKey ? "tab" : e.shiftKey ? "pane" : "here";

export function RBACPane({ pane, rule, focused, filterField }: { pane: S.PaneState; rule?: SafetyRule; focused: boolean; filterField?: S.FilterField }) {
  const view = pane.relationships!;
  const root = view.root.object;
  const state = view.rbac ?? { namespace: root.kind === "Role" ? root.namespace ?? "" : "", query: "", selected: 0, scroll: 0 };
  const report = state.report;
  const permissions = permissionsKind(root.kind);
  const treeKey = useKey("rbac.tree"), rootKey = useKey("rbac.root"), tabKey = useKey("rbac.openTab");
  const hideKey = useKey("rbac.toggleClusterWide");
  const catalog = useCatalog(pane.spec.context, root.kind !== "Role");
  const [namespace, setNamespace] = useState(state.namespace);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const grep = useRef<HTMLInputElement>(null);
  const filters = useRef<HTMLDivElement>(null);
  const requests = useRef(new Set<string>());
  const alive = useRef(true);
  const update = (f: (v: RelationshipView) => RelationshipView) => setUI((s) => S.updatePane(s, pane.id, (p) => p.relationships?.id === view.id ? { ...p, relationships: f(p.relationships) } : p));
  const save = (change: Partial<NonNullable<RelationshipView["rbac"]>>) => update((v) => ({ ...v, rbac: { ...state, ...v.rbac, ...change } }));
  const terms = useMemo(() => parseGrep(state.query), [state.query]);
  const rows = useMemo(() => report ? rbacRows(report).filter((r) => (!state.hideClusterWide || r.grant.binding.kind === "RoleBinding") && matchGrep(terms, r.cells)) : [], [report, terms, state.hideClusterWide]);
  const selected = Math.min(state.selected, Math.max(0, rows.length - 1));
  const current = rows[selected];
  const toBody = () => setUI((s) => ({ ...S.focusPane(s, pane.id), focus: "rbac" }));
  const withinFilters = (target: EventTarget | null) => target instanceof Node && !!filters.current?.contains(target);
  const applyNamespace = (value: string) => {
    const namespace = value.trim() === "*" ? "" : value.trim();
    setNamespace(namespace);
    if (namespace !== state.namespace) save({ namespace, report: undefined, selected: 0, scroll: 0 });
    toBody();
  };

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; for (const id of requests.current) void bridge().cancelRelationship(id).catch(() => {}); };
  }, [view.id]);
  useEffect(() => {
    if (report && !refresh) return; // history restores the fetched snapshot
    const id = crypto.randomUUID();
    let active = true;
    requests.current.add(id);
    setLoading(true); setError("");
    void bridge().rbac(pane.serverId!, root, state.namespace, id).then((result) => {
      if (active) save({ report: result });
    }, (e) => { if (active) setError(String((e as Error).message ?? e)); }).finally(() => {
      requests.current.delete(id);
      if (active) setLoading(false);
    });
    return () => { active = false; void bridge().cancelRelationship(id).catch(() => {}); };
  }, [view.id, state.namespace, refresh]);
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = state.scroll; }, [view.id, state.hideClusterWide]);
  useLayoutEffect(() => {
    if (filterField === "grep" && grep.current && document.activeElement !== grep.current) { grep.current.focus(); grep.current.select(); }
  }, [filterField]);
  useEffect(() => {
    if (!focused) return;
    const focus = () => body.current?.focus({ preventScroll: true });
    focus(); return claimFocus(focus);
  }, [focused, view.id]);
  useEffect(() => { body.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [selected]);

  const open = (ref: RelationshipIdentity, where: S.ClusterTarget = "here") => {
    if (!ref.resource) return;
    void openRelationshipObject(pane.id, { object: ref, groups: [], fetchedAt: report?.fetchedAt ?? view.root.fetchedAt }, where);
  };
  async function account(subject: RBACSubject, where: S.ClusterTarget) {
    const id = crypto.randomUUID();
    requests.current.add(id);
    try {
      const node = await bridge().relationshipRefresh(pane.serverId!, { resource: "", apiVersion: "v1", kind: "ServiceAccount", namespace: subject.namespace, name: subject.name }, id);
      if (!alive.current || useUI.getState().panes[pane.id]?.relationships?.id !== view.id) return;
      if (node.error) return flash(pane.id, node.error, true);
      setUI((s) => {
        let x = S.focusPane(s, pane.id), target = pane.id;
        if (where === "pane") {
          x = S.openObjectSplit(x, { key: view.sourceKey ?? root.uid ?? root.name, view: "yaml" }, pane.id);
          target = S.focusedPane(x).id;
        } else if (where === "tab") {
          x = S.launchTab(x, pane.spec.context, pane.spec.namespace, pane.spec);
          target = S.focusedPane(x).id;
          x = S.updatePane(x, target, (p) => ({ ...p, serverId: pane.serverId, leased: true, context: pane.context, kind: pane.kind, type: pane.type }));
        } else x = S.pushHistory(x, target, view.sourceKey);
        return S.updatePane(x, target, (p) => ({ ...p, object: undefined, relationships: { ...newTree(node), mode: "rbac" } }));
      });
    } catch (e) { if (alive.current) flash(pane.id, String((e as Error).message ?? e), true); }
    finally { requests.current.delete(id); }
  }
  function command(cmd: CommandId): boolean {
    switch (cmd) {
      case "rbac.toggleClusterWide":
        save({ hideClusterWide: !state.hideClusterWide, selected: 0, scroll: 0 });
        toBody(); body.current?.focus({ preventScroll: true }); return true;
      case "rbac.tree":
        setUI((s) => S.updatePane(S.pushHistory(s, pane.id, view.sourceKey), pane.id, (p) => ({ ...p, relationships: { ...view, mode: undefined } })));
        toBody(); return true;
      case "rbac.root": open(report?.root ?? root); return true;
      case "rbac.rootSplit": open(report?.root ?? root, "pane"); return true;
      case "rbac.rootTab": open(report?.root ?? root, "tab"); return true;
      case "source.refresh": setRefresh((n) => n + 1); return true;
      case "filter.focus": setUI((s) => ({ ...S.focusPane(s, pane.id), focus: "filter", filterField: "grep" })); return true;
      case "filter.blur": setNamespace(state.namespace); toBody(); return true;
      case "detail.close":
        if (pane.back?.length) void moveHistory("back", pane.id);
        else setUI((s) => S.closePane(s, pane.id));
        return true;
      case "row.down": save({ selected: Math.max(0, Math.min(rows.length - 1, selected + 1)) }); return true;
      case "row.up": save({ selected: Math.max(0, selected - 1) }); return true;
      case "row.first": save({ selected: 0 }); return true;
      case "row.last": save({ selected: Math.max(0, rows.length - 1) }); return true;
      case "detail.open":
      case "detail.openSplit":
      case "rbac.openTab": if (current) open(current.grant.binding, cmd === "rbac.openTab" ? "tab" : cmd === "detail.openSplit" ? "pane" : "here"); return true;
      case "object.jump":
      case "object.menu": if (current) void openRelationshipObject(pane.id, { object: current.grant.binding, groups: [], fetchedAt: report!.fetchedAt }, "here", cmd); return true;
    }
    return false;
  }
  const control = useRef(command); control.current = command;
  useEffect(() => {
    const run = (cmd: CommandId) => control.current(cmd);
    relationshipControls.set(pane.id, run);
    return () => { if (relationshipControls.get(pane.id) === run) relationshipControls.delete(pane.id); };
  }, [pane.id]);

  const link = (ref: RelationshipIdentity, ranges?: Range[]) => <button className={button + " text-left"} disabled={!ref.resource} title="Open YAML · Shift-click opens a split · ⌘-click opens a new tab" onClick={(e) => { e.stopPropagation(); open(ref, clickTarget(e)); }}>{highlightGrep(objectLabel(ref), ranges)}</button>;
  const headers = permissions ? ["API groups", "Resources / URLs", "Verbs", "Names", "Scope", "Via subject", "Role", "Binding"] : ["Subject", "Scope", "Binding"];
  return <>
    <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-bg-elev px-2 py-1">
      <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <HistoryButtons pane={pane} />
        <PaneWhere pane={{ ...pane, spec: { ...pane.spec, namespace: root.namespace ?? "" }, type: root.resource, kind: root.kind }} rule={rule} />
        <span className="shrink-0 whitespace-nowrap font-semibold text-accent">{rbacLabel(root.kind)}</span>
        {root.kind !== "Pod" ? <span className="min-w-0 truncate" title={objectLabel(root)}>{root.name}</span> : null}
      </div>
      <div className="ml-auto flex w-full min-w-0 items-center gap-2 @3xl/pane:w-auto @3xl/pane:shrink-0">
        <div ref={filters} role="group" aria-label="RBAC filters" className="flex min-w-0 flex-1 items-center gap-2 @3xl/pane:w-[clamp(14rem,calc(100cqw-40rem),26rem)] @3xl/pane:flex-none">
          {state.query || filterField === "grep" ? (
            <GrepField ref={grep} applied={state.query} focused={filterField === "grep"} onApply={(query) => save({ query, selected: 0 })} onFocus={() => command("filter.focus")} onDone={toBody}
              onBlur={(e) => { if (!withinFilters(e.relatedTarget)) toBody(); }} withinFilter={withinFilters} scope="RBAC grants: rules, subjects, roles and bindings" box={`${filterField === "grep" && !state.query ? "kw-filter-in " : ""}min-w-0 flex-1`} />
          ) : <SearchButton onOpen={() => command("filter.focus")} />}
          <div className="min-w-0 flex-1" title="Filter RoleBindings by namespace (empty = all) · ⏎ apply · Esc revert. Use hide cluster-wide to exclude ClusterRoleBindings."
            onFocus={() => setUI((s) => ({ ...S.focusPane(s, pane.id), focus: "rbacnamespace" }))}>
            <Combobox label="binding namespace" value={namespace} disabled={root.kind === "Role"} placeholder="⇥ namespace"
              className="w-full rounded border border-border bg-bg px-2 py-0.5 text-fg placeholder:text-fg-muted outline-none focus:border-accent disabled:text-fg-muted"
              candidates={namespaceCandidates(catalog.namespaces)} onChange={setNamespace} onSubmit={applyNamespace}
              hint={catalog.errors?.namespaces ? "namespaces: " + catalog.errors.namespaces : catalog.loading ? "loading…" : undefined} />
          </div>
        </div>
        <label className="flex shrink-0 cursor-pointer items-center gap-1 text-fg-muted" title={"Hide grants from ClusterRoleBindings; keep namespace-scoped RoleBindings" + (hideKey ? " (" + prettyKey(hideKey) + ")" : "")}>
          <input type="checkbox" aria-label="hide cluster-wide" aria-keyshortcuts={hideKey} checked={!!state.hideClusterWide}
            onChange={() => command("rbac.toggleClusterWide")} className="accent-(--color-accent)" />
          hide cluster-wide
        </label>
      </div>
    </header>
    {root.kind === "Pod" ? <div className="shrink-0 border-b border-border px-2 py-1 text-small break-words select-text">
      Pod {root.name}
      {report?.serviceAccount ? <> · Grants for <span className="text-accent">{objectLabel(report.serviceAccount)}</span> · the pod’s account, shared by all containers.</> : null}
    </div> : null}
    {view.root.recorded ? <div role="note" className="px-2 py-1 text-warn">Opened from recorded state; grants use current data and the same object UID.</div> : null}
    {error ? <div role="alert" className="shrink-0 px-2 py-1 text-warn">{error}</div> : null}
    {report?.issues.length ? <details open className="max-h-32 shrink-0 overflow-auto border-b border-border px-2 py-1 text-warn"><summary>Incomplete results · {report.issues.length} {report.issues.length === 1 ? "issue" : "issues"}</summary>{report.issues.map((issue, i) => <div key={i} className="break-words select-text">{issue}</div>)}</details> : null}
    <div ref={body} role="region" aria-label={rbacLabel(root.kind)} aria-busy={loading || undefined} tabIndex={0} className="min-h-0 flex-1 overflow-auto outline-none" onFocus={(e) => { if (e.target === e.currentTarget && !focused) toBody(); }} onScroll={(e) => save({ scroll: e.currentTarget.scrollTop })}>
      {!permissions && report ? <>
        <div className="px-2 py-1 font-semibold">Role rules {report.aggregated ? <span className="font-normal text-fg-muted">· aggregated; showing the rules currently stored by the controller</span> : null}</div>
        <table aria-label="role rules" className="w-full border-collapse text-small"><thead><tr>{["API groups", "Resources / URLs", "Verbs", "Names"].map((h) => <th className={cell} key={h}>{h}</th>)}</tr></thead><tbody>{report.rules.map((r, i) => {
          const cells = ruleCells(r), ranges = grepRanges(cells, terms);
          return <tr key={i}>{cells.map((v, j) => <td className={cell} key={j}>{highlightGrep(v, ranges[j])}</td>)}</tr>;
        })}</tbody></table>
        {!report.rules.length ? <div className="px-2 py-1 text-fg-muted">This role has no rules.</div> : null}
        <div className="px-2 py-1 font-semibold">Granted to</div>
      </> : null}
      {report ? <table aria-label={permissions ? "RBAC grants" : "RBAC subjects"} className="w-full border-collapse text-small">
        <thead className="sticky top-0 bg-bg-elev"><tr>{headers.map((h) => <th className={cell} key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => {
          const ranges = grepRanges(r.cells, terms);
          const text = (column: number) => highlightGrep(r.cells[column]!, ranges[column]);
          return <tr key={i} data-selected={i === selected || undefined} aria-selected={i === selected} className={i === selected ? "bg-bg-hover" : ""} onClick={(e) => { save({ selected: i }); if (e.metaKey) open(r.grant.binding, "tab"); else body.current?.focus(); }} onDoubleClick={() => open(r.grant.binding)}>
            {permissions ? <>
              {r.cells.slice(0, 4).map((_, j) => <td className={cell} key={j}>{text(j)}</td>)}
              <td className={cell}>{text(4)}</td>
              <td className={cell}>{text(5)}</td>
              <td className={cell}>{link(r.grant.role, ranges[6])}{r.grant.aggregated ? <span className="text-fg-muted"> (aggregated)</span> : null}</td>
            </> : <>
              <td className={cell}>{r.subject?.kind === "ServiceAccount" ? <button className={button} title="Open RBAC permissions · Shift-click opens a split · ⌘-click opens a new tab" onClick={(e) => { e.stopPropagation(); void account(r.subject!, clickTarget(e)); }}>{text(0)}</button> : text(0)}</td>
              <td className={cell}>{text(1)}</td>
            </>}
            <td className={cell}>{link(r.grant.binding, ranges.at(-1))}</td>
          </tr>;
        })}</tbody>
      </table> : null}
      {!loading && report && !rows.length ? <div className="px-2 py-2 text-fg-muted">{state.query || state.hideClusterWide ? "No matching grants" : report.issues.length ? "No grants found in the available data; results are incomplete." : "No RBAC grants found in this scope."}</div> : null}
    </div>
    <footer className="shrink-0 border-t border-border bg-bg-elev px-2 py-1 text-small text-fg-muted">
      {current ? <div className="break-words select-text">{current.grant.error ? <span className="text-warn">{current.grant.error}</span> : <>{permissions ? report?.serviceAccount?.name ?? root.name : subjectLabel(current.subject!)} receives {permissions ? current.rule?.verbs.join(", ") ?? "no resource rules" : "this role’s rules"} through {objectLabel(current.grant.binding)} → {objectLabel(current.grant.role)} · {grantScope(current.grant)}</>}</div> : null}
      <div>{loading ? "Loading… · " : report ? "Fetched " + new Date(report.fetchedAt).toLocaleTimeString() + " · " : ""}{rows.length} rows · ↑↓ move · ⏎ binding YAML · ⇧⏎ / Shift-click split · {tabKey ? prettyKey(tabKey) + " / " : ""}⌘-click new tab · {rootKey ? prettyKey(rootKey) + " " : ""}root YAML · {treeKey ? prettyKey(treeKey) + " " : ""}relationship tree · / grep · ⌘R refresh</div>
      <StatusMessage pane={pane} className="block" />
    </footer>
  </>;
}
