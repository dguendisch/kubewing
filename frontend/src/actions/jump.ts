import { create } from "zustand";
import type { ClusterEntry, JumpTarget, ObservabilityLinks, OwnedScan, Relation, Relations } from "../transport/types";

/**
 * The jump menu (⌘J): where a row leads, as Go computed it (see
 * internal/relations). Each entry carries a pipeline target; the dispatcher
 * applies it in place (⌘← goes back), in a split (⇧⏎) or in a new tab (⌘⏎).
 * A cluster entry (a Gardener shoot's, control plane's, seed's) carries a ⌘⇧O entry instead,
 * opened as a pick there: here, in a split or (⌘⏎) in a new tab.
 * A shoot's row, or any row of a pane on a shoot, has the submenu Observability Links:
 * ⏎ opens it (looked up then), a link opens in the browser.
 */
export type JumpSection = Relation["section"] | "clusters" | "links" | "manager" | "relationships";

export interface JumpItem {
  id: string;
  section: JumpSection;
  label: string;
  /** The start of label naming the resource type: set apart from the name. */
  type?: string;
  /** Right-aligned: owner depth, count, "scan…". */
  detail?: string;
  /** Why it can't be jumped to; undefined = it can. */
  disabled?: string;
  /** Muted remark that doesn't block the jump (not checked, not counted). */
  note?: string;
  target?: Relation["target"];
  /** The "scan for owned…" entry: ⏎ runs the owned scan instead of jumping. */
  scan?: boolean;
  relationships?: boolean;
  /** An owner further up the chain (indented). */
  indent?: number;
  /** A cluster to open (resolved only when chosen: the garden may ask to log in). */
  cluster?: ClusterEntry;
  /** Where that cluster lands (a Shoot in its garden); unset: listing nothing, ⌘O over it. */
  land?: JumpTarget;
  /** Explicitly search for a field manager's controller / pods. */
  managers?: string[];
  /** The Observability Links entry: ⏎ opens or closes its links. */
  toggle?: boolean;
  /** A link to open in the browser. */
  url?: string;
  /** A subsection's header: its label shown whole, then what it's of (or why it's empty). */
  header?: boolean;
}

export const sectionTitle: Record<JumpSection, string> = { field: "at the cursor", clusters: "clusters", links: "links", namespace: "namespace", owner: "owners", owned: "owned", reference: "references", events: "events", candidate: "possible controllers / pods", manager: "field managers", relationships: "explore" };

/** State of the open jump menu (read by the dispatcher for ⏎ / j / k). */
export interface JumpState {
  rel?: Relations;
  /** From an object's YAML: what the field at the cursor refers to (loading: undefined). */
  field?: Relation[];
  managers?: string[];
  items: JumpItem[];
  /** The owner chain, checked (rel has the direct owners unchecked meanwhile), or why it couldn't be. */
  owners?: Relation[];
  ownersError?: string;
  /** The owned scan: running, its result, or what went wrong. */
  scanning?: boolean;
  scanned?: OwnedScan;
  scanError?: string;
  /** A cluster-scoped owner's scan asks once before it lists everything. */
  scanAsked?: boolean;
  /** Runs (or asks for) the scan; set by the open menu. */
  scan?: () => void;
  /** A cluster entry being resolved (its id), or why one couldn't be. */
  resolving?: string;
  clusterError?: { id: string; message: string };
  /** The Observability Links submenu: open, being looked up, its links (once looked up), or why they couldn't be. */
  linksOpen?: boolean;
  linksLoading?: boolean;
  links?: ObservabilityLinks;
  linksError?: string;
  /** Opens or closes the submenu (looking its links up the first time); set by the open menu. */
  toggleLinks?: () => void;
}

export const useJump = create<JumpState>(() => ({ items: [] }));

export const jumpable = (i: JumpItem) => !i.disabled;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Menu rows for a row's relations, plus the owned scan's state. Pure.
 * From an object's YAML, the references at its cursor come first (field),
 * then a Gardener object's clusters (what one opens a shoot row for).
 * Owned entries list the known kinds; the scan entry is replaced by what
 * the scan found (kinds already listed aren't repeated). References and
 * events follow the owned section, scan entries included.
 */
export function jumpItems(rel: Relations, scan: Pick<JumpState, "scanning" | "scanned" | "scanError" | "scanAsked" | "field" | "resolving" | "clusterError" | "managers" | "linksOpen" | "linksLoading" | "links" | "linksError" | "owners" | "ownersError"> = {}): JumpItem[] {
  const field: JumpItem[] = (scan.field ?? []).map((r) => ({
    id: r.id,
    section: "field",
    label: r.label,
    type: r.type,
    target: r.target,
    note: r.note,
    detail: r.places ? `${r.places}×` : undefined,
    disabled: r.gone ?? (r.target ? undefined : "nowhere to go"),
  }));
  // a pick resolves in the garden: resolving… meanwhile, an error stays on its entry (it can be tried again)
  const clusters: JumpItem[] = (rel.clusters ?? []).map((c) => ({
    id: c.id,
    section: "clusters",
    label: c.label,
    type: c.type,
    cluster: c.entry,
    land: c.target,
    detail: scan.resolving === c.id ? "resolving…" : undefined,
    disabled: c.entry.disabled,
    note: scan.clusterError?.id === c.id ? scan.clusterError.message : undefined,
  }));
  const links = observabilityItems(rel, scan);
  const out: JumpItem[] = [];
  const refs: JumpItem[] = [];
  const events: JumpItem[] = [];
  for (const r of withOwners(rel, scan)) {
    const it: JumpItem = { id: r.id, section: r.section, label: r.label, type: r.type, target: r.target, note: r.note };
    if (r.section === "owner") {
      it.indent = (r.depth ?? 1) - 1;
      if (r.controller) it.detail = "controller";
    }
    if (r.count !== undefined) it.detail = String(r.count);
    else if (r.places) it.detail = `${r.places}×`;
    if (r.gone) it.disabled = r.gone;
    else if (!r.target) it.disabled = "nowhere to go";
    // no events yet is still worth watching
    else if (r.count === 0 && r.section !== "events") it.disabled = "none";
    (r.section === "events" ? events : r.section === "reference" ? refs : out).push(it);
  }
  // sections in a fixed order (namespace, owners, owned): the placeholder goes after the namespace entries
  if (!rel.candidates && !rel.items.some((r) => r.section === "owner")) {
    const at = out.findIndex((i) => i.section === "owned");
    out.splice(at < 0 ? out.length : at, 0, { id: "owner:none", section: "owner", label: "no owner", disabled: "no ownerReferences" });
  }

  if (rel.scan) {
    if (scan.scanned) {
      // kinds the known entries already cover aren't repeated
      const known = new Set(rel.items.filter((r) => r.section === "owned" && r.target).map((r) => r.kind ?? r.target!.resource));
      for (const r of scan.scanned.items) {
        if (known.has(r.kind ?? r.target?.resource ?? "")) continue;
        out.push({ id: r.id, section: "owned", label: r.label, type: r.type, detail: String(r.count ?? 0), target: r.target });
      }
      const summary = `scanned ${plural(scan.scanned.scanned, "type")}${scan.scanned.skipped ? `, ${scan.scanned.skipped} skipped (${scan.scanned.skipReason})` : ""}`;
      out.push({ id: "scan:done", section: "owned", label: scan.scanned.items.length ? "scan done" : "nothing else owned", disabled: summary });
    } else if (scan.scanning) {
      out.push({ id: "scan", section: "owned", label: "scanning all types…", disabled: "scanning" });
    } else {
      const ask = rel.scanAll && !scan.scanAsked;
      out.push({
        id: "scan",
        section: "owned",
        label: scan.scanAsked ? "scan all namespaces and cluster types — ⏎ again" : "scan for owned…",
        detail: rel.scanAll ? "all namespaces" : rel.namespace ? `in ${rel.namespace}` : undefined,
        note: scan.scanError ?? (ask ? "lists every type in every namespace" : undefined),
        scan: true,
      });
    }
  } else if (!rel.candidates && !out.some((i) => i.section === "owned")) {
    out.push({ id: "owned:none", section: "owned", label: "nothing known", disabled: "no uid to look for" });
  }
  // after the owned scan's entries
  const managers: JumpItem[] = (scan.managers ?? []).map((m) => ({ id: `manager:${m}`, section: "manager", label: `find controller / pods for ${m}…`, managers: [m] }));
  const explore: JumpItem[] = rel.candidates ? [] : [{ id: "relationships", section: "relationships", label: "Relationship tree…", relationships: true }];
  return [...field, ...managers, ...clusters, ...out, ...refs, ...events, ...links, ...explore];
}

/**
 * rel's items with the owner chain once checked in place of the direct
 * owners; until then those say they're being checked (or why they weren't).
 */
function withOwners(rel: Relations, s: Pick<JumpState, "owners" | "ownersError">): Relation[] {
  if (!rel.ownersPending) return rel.items;
  if (!s.owners) {
    const note = s.ownersError ? `not checked: ${s.ownersError}` : "checking…";
    return rel.items.map((r) => (r.section === "owner" && !r.gone ? { ...r, note } : r));
  }
  const at = rel.items.findIndex((r) => r.section === "owner");
  const rest = rel.items.filter((r) => r.section !== "owner");
  const i = at < 0 ? rest.length : at;
  return [...rest.slice(0, i), ...s.owners, ...rest.slice(i)];
}

/** The Observability Links entry and, open, a subsection per cluster below it: its header, then its links (each its name, then its URL). */
function observabilityItems(rel: Relations, s: Pick<JumpState, "linksOpen" | "linksLoading" | "links" | "linksError">): JumpItem[] {
  if (!rel.observability) return [];
  const out: JumpItem[] = [{ id: "links", section: "links", label: "Observability Links", toggle: true, detail: s.linksLoading ? "looking up…" : s.linksOpen ? "▾" : "▸", note: s.linksError }];
  if (!s.linksOpen || !s.links) return out;
  s.links.groups.forEach((g, gi) => {
    out.push({ id: `links:${gi}`, section: "links", label: g.label, disabled: g.note ?? g.of, header: true, indent: 1 });
    out.push(...g.links.map((l, i) => ({ id: `link:${gi}:${i}`, section: "links" as const, label: `${l.label} ${l.url}`, type: l.label, url: l.url, indent: 2 })));
  });
  return out;
}

/** The first entry that can be run (the highlight's start: the field section's, a cluster, else past the namespace and the links), or 0. */
export function firstJumpable(items: JumpItem[]): number {
  const f = items.findIndex((x) => jumpable(x) && (x.section === "field" || x.section === "clusters" || x.section === "manager"));
  if (f >= 0) return f;
  const i = items.findIndex((x) => jumpable(x) && !x.scan && x.section !== "namespace" && x.section !== "links");
  if (i >= 0) return i;
  const j = items.findIndex(jumpable);
  return j >= 0 ? j : 0;
}
