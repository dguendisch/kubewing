import { clusterLabel, type PaneState, type Tab } from "../store/state";
import type { SafetyRule } from "../transport/types";

/**
 * How a pane names its resource type: the plural ("etcds"), with its group
 * only if the plural exists in several groups ("machines" + ".machine.sapcloud.io").
 * full is the qualified name (for a tooltip). Until the server resolved the
 * type, the spec's resource as given.
 */
export function resourceLabel(p: Pick<PaneState, "spec" | "type" | "ambiguous">): { name: string; group: string; full: string } {
  const full = p.type || p.spec.resource;
  // plurals have no dots: the first segment is the plural, the rest its group
  const dot = p.type ? full.indexOf(".") : -1;
  if (dot < 0) return { name: full, group: "", full };
  return { name: full.slice(0, dot), group: p.ambiguous ? full.slice(dot) : "", full };
}

/** A rollout history's name in the header: its workload by kind and name ("rollout history: deployment web"). */
export const rolloutLabel = (spec: { rolloutOf?: { kind: string; name: string } }) =>
  `rollout history${spec.rolloutOf ? `: ${spec.rolloutOf.kind.toLowerCase()} ${spec.rolloutOf.name}` : ""}`;

/**
 * A pane's title: its name exactly as given; else the context label (safety
 * rule), the mark of the Gardener plane it shows (icon: ◉ shoot, ⛭ control
 * plane …), then its resource and namespace.
 */
export const paneTitle = (p: PaneState | undefined, rule?: SafetyRule, icon = "") => {
  if (!p) return "…";
  if (p.name) return p.name;
  const lead = `${rule?.label ? `${rule.label} · ` : ""}${icon ? `${icon} ` : ""}`;
  if (p.changeLog) return `${lead}change log · ${resourceLabel(p).name}${p.spec.namespace ? ` · ${p.spec.namespace}` : ""}`;
  if (p.apply) return `${lead}apply · ${p.apply.namespace}`;
  // ⌘⇧O's pane listing nothing yet: its cluster
  if (!p.spec.resource && !p.term && !p.logs) return `${lead}${clusterLabel(p.spec.context) || "…"}`;
  if (p.relationships && !p.object) return lead + (p.relationships.mode === "access" ? "Access · " : p.relationships.mode === "rbac" ? "RBAC · " : "Relationship tree · ") + (p.relationships.root.object.name || "custom check");
  if (p.spec.revisions) return `${lead}rollout history${p.spec.rolloutOf ? `: ${p.spec.rolloutOf.name}` : ""}`;
  const r = resourceLabel(p);
  return `${lead}${r.name}${r.group}${p.spec.namespace ? ` · ${p.spec.namespace}` : ""}`;
};

/**
 * Tab label: the tab's name exactly as given (a group's goes in its place),
 * else the focused pane's title (led by the context label, so prod stays
 * recognizable, and the plane's mark, unless the pane is named).
 */
export const tabTitle = (t: Tab | undefined, p: PaneState | undefined, rule?: SafetyRule, icon = "") => t?.name ?? paneTitle(p, rule, icon);
