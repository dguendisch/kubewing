import { clusterLabel, type HistoryEntry, type PaneSpec } from "../store/state";

/**
 * A history entry in a line: what it shows (the context only when it's not
 * the pane's current one), and its filters apart.
 */
export function describeView(spec: PaneSpec, context?: string): { label: string; detail: string } {
  const where = spec.namespace ? `-n ${spec.namespace}` : "-A";
  const label = `${spec.context && spec.context !== context ? `${clusterLabel(spec.context)} · ` : ""}${spec.resource} ${where}`;
  const detail = [spec.labelSelector && `-l ${spec.labelSelector}`, spec.fieldSelector, spec.grep && `/${spec.grep}`, spec.find && `yaml/${spec.find}`, spec.filter, spec.hideHealthy && "unhealthy", spec.sort && `sort ${spec.sort.startsWith("-") ? `${spec.sort.slice(1)} ↓` : `${spec.sort} ↑`}`]
    .filter(Boolean)
    .join(" · ");
  return { label, detail };
}

/** Tree roots identify history entries even when several share the source table. */
export function describeHistory(entry: HistoryEntry, context?: string): { label: string; detail: string } {
  const description = describeView(entry.spec, context);
  if (!entry.relationships) return description;
  const r = entry.relationships.root.object;
  return { label: (entry.relationships.mode === "access" ? "Access · " : entry.relationships.mode === "rbac" ? "RBAC · " : "Relationship tree · ") + (r.name ? r.kind.toLowerCase() + " " + r.name : "custom check"), detail: r.namespace ?? "cluster-scoped" };
}
