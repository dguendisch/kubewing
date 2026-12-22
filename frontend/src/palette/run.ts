/**
 * Runs what a palette line says: a command as its key would (the focus it
 * was opened from put back first), a list entry, pipeline stages on the
 * focused pane, or a command on a typed target: the pane (or a split, a new
 * tab) lands on that object first, as a jump does (⌘← goes back), then the
 * command runs on its row.
 */
import { dispatch, flash, openSource } from "../commands";
import { findResource } from "../complete/complete";
import { bridge, paneData, setUI, useUI } from "../store/store";
import * as S from "../store/state";
import type { ResourceType } from "../transport/types";
import type { Action, Chip, Pipe } from "./grammar";
import type { ListState } from "./lists";

/** Palette ids run in this session, the latest first. */
const recentIds: string[] = [];
export const recent = (): readonly string[] => recentIds;
export function remember(id: string) {
  const i = recentIds.indexOf(id);
  if (i >= 0) recentIds.splice(i, 1);
  recentIds.unshift(id);
  recentIds.length = Math.min(recentIds.length, 8);
}

export interface RunContext {
  paneId: string;
  where: S.ClusterTarget;
  list: ListState;
  types: ResourceType[];
}

export async function run(a: Action, c: RunContext) {
  switch (a.kind) {
    case "dispatch":
      setUI(S.closeOverlay);
      return dispatch(a.command);
    case "item":
      return c.list.pick(a.value, c.where);
    case "pipes": {
      const pane = useUI.getState().panes[c.paneId];
      setUI(S.closeOverlay);
      if (!pane || pane.term || pane.logs || pane.changeLog) return pane && flash(pane.id, "pipeline stages apply to a table", true);
      return openSource(pane.id, withPipes(pane.spec, a.pipes));
    }
    case "target":
      return runOnTarget(a, c);
  }
}

/** The pane's spec with the stages applied over it (a stage given again replaces the pane's). */
export function withPipes(spec: S.PaneSpec, pipes: Pipe[]): S.PaneSpec {
  let out: S.PaneSpec = { ...spec };
  for (const p of pipes) {
    switch (p.stage) {
      case "grep":
        out = { ...out, grep: p.arg };
        break;
      case "find":
        out = { ...out, find: p.arg || undefined };
        break;
      case "labels":
        out = { ...out, labelSelector: p.arg };
        break;
      case "where":
        out = { ...out, filter: p.arg, jumpFilter: undefined };
        break;
      case "fields":
        out = { ...out, fieldSelector: p.arg || undefined };
        break;
      case "unhealthy":
        out = { ...out, hideHealthy: true };
        break;
      case "sort":
        out = { ...out, sort: p.arg || undefined };
        break;
    }
  }
  return out;
}

/** CEL selecting one object by name (JSON's quoting is CEL's). */
export const nameFilter = (name: string) => `o.metadata.name == ${JSON.stringify(name)}`;

/** The spec a target names, from the pane's: its type, namespace, context; one object if named. */
export function targetSpec(from: S.PaneSpec, a: Extract<Action, { kind: "target" }>, types: ResourceType[]): S.PaneSpec {
  const resource = a.type ?? from.resource;
  // a name from an all-namespaces list carries its namespace
  const slash = a.name?.indexOf("/") ?? -1;
  const name = a.name && slash > 0 ? a.name.slice(slash + 1) : a.name;
  const nameNs = a.name && slash > 0 ? a.name.slice(0, slash) : undefined;
  const { kubeconfig } = S.splitCluster(from.context);
  const context = a.context ? (kubeconfig ? `${kubeconfig}/${a.context}` : a.context) : from.context;
  const clusterScoped = findResource(types, resource)?.namespaced === false;
  const namespace = clusterScoped || a.allNamespaces ? "" : (a.namespace ?? nameNs ?? (a.context ? "" : from.namespace));
  const filter = name ? nameFilter(name) : "";
  const base: S.PaneSpec = { context, resource, namespace, labelSelector: "", grep: "", filter, ...(filter ? { jumpFilter: filter } : {}) };
  // open … keeps the pane's other filters only for the same type
  const same = a.type === undefined || a.type === from.resource;
  return withPipes(same && !name && a.entry.id === "source.open" ? { ...from, context, namespace } : base, a.pipes);
}

async function runOnTarget(a: Extract<Action, { kind: "target" }>, c: RunContext) {
  const pane = useUI.getState().panes[c.paneId];
  if (!pane) return;
  const spec = targetSpec(pane.spec, a, c.types);
  setUI(S.closeOverlay);
  // a shell or log tail isn't a source to switch: the target opens beside it
  const where = c.where === "here" && (pane.term || pane.logs || pane.changeLog) ? "pane" : c.where;
  if (where === "here" && S.unsaved(pane)) return flash(pane.id, "unsaved changes in the editor: esc to discard them first", true);
  const before = pane.serverId;
  if (where === "tab") setUI((x) => S.launchTab(x, spec.context, spec.namespace, spec));
  else if (where === "pane") setUI((x) => S.splitWith(S.focusPane(x, pane.id), spec));
  else await openSource(pane.id, spec);
  const landed = S.focusedPane(useUI.getState()).id;
  if (a.entry.id === "source.open" && !a.name) return;
  const label = `${a.type ?? spec.resource} ${a.name ?? ""}`.trim();
  const row = await landedRow(landed, where === "here" ? before : undefined);
  if (row === "gone") return;
  if (row === "none") return flash(landed, `${label}: not found`, true);
  if (row === "late") return flash(landed, `${label}: not loaded yet`, true);
  setUI((x) => S.moveSelection(S.focusPane(x, landed), "first", 1));
  if (a.entry.list === "jump") {
    // jump to… on a target: its entries, once the row is there
    const chips: Chip[] = [{ kind: "command", value: a.entry.id, label: a.entry.title }];
    return setUI((x) => S.openOverlay(S.closeOverlay(x), { kind: "palette", pane: landed, palette: { chips, text: "" } }));
  }
  if (a.entry.command && a.entry.id !== "source.open") dispatch(a.entry.command);
}

/**
 * Waits for the landed pane's first synced frame: its row is there (the
 * name filter leaves only it), none matched, or it took too long. "gone":
 * the pane was closed or moved on meanwhile.
 */
function landedRow(paneId: string, before: string | undefined, timeout = 10_000): Promise<"row" | "none" | "late" | "gone"> {
  return new Promise((resolve) => {
    const started = Date.now();
    const spec = useUI.getState().panes[paneId]?.spec;
    const same = (a: S.PaneSpec, b: S.PaneSpec | undefined) => !!b && a.context === b.context && a.resource === b.resource && a.namespace === b.namespace && a.filter === b.filter;
    const tick = () => {
      const p = useUI.getState().panes[paneId];
      if (!p || !same(p.spec, spec)) return resolve("gone");
      const d = p.serverId && p.serverId !== before ? paneData.get(p.serverId) : undefined;
      if (d?.status.synced) return resolve(d.total > 0 ? "row" : "none");
      if (Date.now() - started > timeout) return resolve("late");
      setTimeout(tick, 40);
    };
    tick();
  });
}

/** Object names for completion, polled while the backend lists them (see bridge.ObjectNames). */
export function pollNames(context: string, resource: string, namespace: string, done: (n: Awaited<ReturnType<ReturnType<typeof bridge>["objectNames"]>>) => void): () => void {
  let stop = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const load = () =>
    bridge()
      .objectNames(context, resource, namespace)
      .then(
        (n) => {
          if (stop) return;
          done(n);
          if (n.loading) timer = setTimeout(load, 200);
        },
        (e: unknown) => !stop && done({ names: [], error: String((e as Error)?.message ?? e) }),
      );
  // typing a type pauses a moment before asking
  timer = setTimeout(load, 120);
  return () => {
    stop = true;
    clearTimeout(timer);
  };
}
