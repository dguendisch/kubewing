/**
 * ⌘⇧O: the clusters dialog's list, pure (unit-tested). What's typed filters the
 * recent clusters, favorites and gardens, preserving recency; a favorite whose
 * nickname matches comes first, a text gardenctl's patterns match (a dashboard
 * URL …) adds its targets on top of the rest, a path a kubeconfig file.
 */
import { rank, score, type Candidate } from "../complete/complete";
import { neverUsed, type ClusterEntry, type ClusterList, type ClusterOpen, type JumpTarget } from "../transport/types";

export interface Item {
  /** What's opened: the line's shoot, its control plane or its Shoot object in the garden, as toggled. */
  entry: ClusterEntry;
  /** The line as listed (Go's entry, the other plane its alt). */
  row: ClusterEntry;
  label: string;
  /** Where and when, in one text: the hover card, the favorite form, typing's matches. */
  detail: string;
  /** Where it lives: a shoot's project @ garden, a seed's or project's garden, a context's kubeconfig files; "" for a garden. */
  where: string;
  /** When it was last opened, short ("now", "5m", "3h", "2d"); "" never. */
  used: string;
  /** A gardenctl session's target. */
  gardenctl: boolean;
  /** The empty field's group it's listed in; none for a pane's cluster listed on top. */
  section?: Section;
  /** Indexes into label to highlight. */
  hits: number[];
  /** Indexes into the row's nickname to highlight (it matched). */
  nickHits?: number[];
  /** Typing: the hidden name it matched by (a control plane's seed, a context name), as shown, with the hits; none when its name or where shows the match. */
  via?: { text: string; hits: number[] };
}

/** The empty field's groups, in their order: each one collapsible. */
export type Section = "recent" | "favorites" | "gardens";
export const sections: Section[] = ["recent", "favorites", "gardens"];

/** A group's header line in the empty field's list. */
export interface Header {
  header: Section;
  count: number;
  collapsed: boolean;
}

/** A line of the list: a cluster, or a group's header. */
export type Line = Item | Header;
export const isHeader = (l: Line | undefined): l is Header => !!l && "header" in l;

/** ⌘⇧O's toggle: a shoot line opens the shoot, its control plane or its Shoot object in the garden. */
export type Plane = "shoot" | "controlPlane" | "garden";

/** The toggle's order, cycled by ⇥ (⇧⇥ back). */
export const planeOrder: Plane[] = ["shoot", "controlPlane", "garden"];

/** The plane d steps from p in the toggle's order. */
export const cyclePlane = (p: Plane, d: 1 | -1): Plane => planeOrder[(planeOrder.indexOf(p) + d + planeOrder.length) % planeOrder.length]!;

/** The shoots narrowed to one (as Go's relations.NameFilter). */
const nameFilter = (name: string) => `o.metadata.name == ${JSON.stringify(name)}`;

/**
 * The entry a line opens on a plane: a shoot's (or control plane's) other
 * plane is its alt, its Shoot object Go's inGarden (made up if missing: the
 * garden in its project, landing on the shoots narrowed to it).
 */
export function onPlane(e: ClusterEntry, plane: Plane): ClusterEntry {
  if (e.shoot && plane === "garden") {
    return e.inGarden ?? { garden: e.garden, project: e.project, namespace: e.namespace, from: e.from, used: neverUsed, rule: { context: "", confirm: [] }, land: { resource: "shoots", filter: nameFilter(e.shoot) } };
  }
  if (!e.shoot || !!e.controlPlane === (plane === "controlPlane")) return e;
  return e.alt ?? { ...e, controlPlane: !e.controlPlane, name: undefined, rule: { context: "", confirm: [] }, used: neverUsed };
}

/** A shoot line as detailed: the latest use of either plane, gardenctl if either is a session's. */
function lineShown(row: ClusterEntry, shown: ClusterEntry): ClusterEntry {
  const alt = row.alt;
  if (!alt) return shown;
  const used = (Date.parse(alt.used) || 0) > (Date.parse(row.used) || 0) ? alt.used : row.used;
  const from = row.from === "gardenctl" || alt.from === "gardenctl" ? "gardenctl" : shown.from;
  return { ...shown, used, from };
}

/** The columns of a line shown as e: where, when, gardenctl, and all of it as one detail. */
function columns(e: ClusterEntry, now: Date): Pick<Item, "detail" | "where" | "used" | "gardenctl"> {
  return { detail: entryDetail(e, now), where: entryWhere(e), used: shortSince(e.used, now), gardenctl: e.from === "gardenctl" };
}

/** Where an entry lives: a shoot's project @ garden, a seed's or project's garden, a context's kubeconfig files; a garden: gardenctl (its config, not a file of its own). */
export function entryWhere(e: ClusterEntry): string {
  if (!e.garden) return e.kubeconfig?.length ? e.kubeconfig.map(shortPath).join(", ") : "kubeconfig";
  if (e.shoot) return projectOf(e) ? `${projectOf(e)} @ ${e.garden}` : e.garden;
  if (e.seed || e.project || e.namespace) return e.garden;
  return "gardenctl";
}

/** What kind of cluster an item opens, in words: as its mark says, a shoot's Shoot resource in the garden its own. */
export function entryKind(it: Pick<Item, "entry" | "row">): string {
  const e = it.entry;
  if (!e.garden) return "kubeconfig context";
  if (it.row.shoot && !e.shoot) return "shoot resource in the garden";
  if (e.shoot) return e.controlPlane ? "control plane" : "shoot";
  if (e.seed) return "seed";
  if (e.project || e.namespace) return "project";
  return "garden";
}

/**
 * A line's hover card: all it knows of the cluster, one "key: value" per line
 * (keys padded so the values line up): its safety label, kind, context name,
 * garden, project, shoot or seed, source (its kubeconfig files, or
 * gardenctl; a terminal's gardenctl target is a session's), nickname,
 * when it was last opened, and why it can't be opened.
 */
export function entryCard(it: Pick<Item, "entry" | "row">, now: Date): string {
  const e = it.entry;
  const rule = e.rule;
  const label = [rule.label, rule.readOnly ? "read-only" : ""].filter(Boolean).join(" · ");
  const source = e.garden ? ([e, it.row, it.row.alt].some((x) => x?.from === "gardenctl") ? "gardenctl, session (a terminal's gardenctl target)" : "gardenctl") : e.kubeconfig?.length ? e.kubeconfig.map(shortPath).join(", ") : "~/.kube/config";
  const used = since(lineShown(it.row, it.row.shoot && !e.shoot ? onPlane(it.row, "shoot") : e).used, now);
  const rows: [string, string][] = [
    ["label", label || "—"],
    ["type", entryKind(it)],
    ["context", e.name || e.context || "(current context)"],
  ];
  if (e.garden) rows.push(["garden", e.garden]);
  if (e.garden && projectOf(e)) rows.push(["project", projectOf(e)]);
  // the name it's listed by (a shoot's Shoot resource in the garden: its shoot's)
  const shoot = e.shoot ?? it.row.shoot;
  if (e.garden && shoot) rows.push(["shoot", shoot]);
  if (e.seed) rows.push(["seed", e.seed]);
  else if (shoot && seedOf(it.row)) rows.push(["seed", seedOf(it.row)!]);
  rows.push(["source", source], ["nickname", it.row.nickname || "—"], ["opened", used || "never"]);
  if (e.disabled) rows.push(["unavailable", e.disabled]);
  const w = Math.max(...rows.map(([k]) => k.length)) + 1;
  return rows.map(([k, v]) => `${`${k}:`.padEnd(w)} ${v}`).join("\n");
}

/** What an entry is called in the list: a shoot (or its control plane), a seed, a project, a garden, a context. */
export function entryLabel(e: ClusterEntry): string {
  if (!e.garden) return e.context || "(current context)";
  if (e.shoot) return `${e.shoot}${e.controlPlane ? " · control plane" : ""}`;
  if (e.seed) return `seed ${e.seed}`;
  if (e.project || e.namespace) return `project ${projectOf(e)}`;
  return e.garden;
}

const projectOf = (e: ClusterEntry) => e.project || (e.namespace === "garden" ? "garden" : e.namespace?.replace(/^garden-/, "")) || "";

/** The line's details: project and garden of a target, its kubeconfig file, when it was used. */
export function entryDetail(e: ClusterEntry, now: Date): string {
  const parts: string[] = [];
  if (e.garden) {
    if (e.shoot && projectOf(e)) parts.push(projectOf(e));
    if (e.shoot || e.seed || e.project || e.namespace) parts.push(e.garden);
    else parts.push("garden");
  } else {
    parts.push(e.kubeconfig?.length ? e.kubeconfig.map(shortPath).join(", ") : "kubeconfig");
  }
  if (e.from === "gardenctl") parts.push("gardenctl");
  const ago = since(e.used, now);
  if (ago) parts.push(ago);
  return parts.join(" · ");
}

const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+\//, "~/").replace(/^\/home\/[^/]+\//, "~/");

/** "5m ago", "3h ago", "2d ago"; "" for the zero time (gardens, matches). */
export function since(used: string, now: Date): string {
  const t = Date.parse(used);
  if (!t || t <= 0 || new Date(t).getUTCFullYear() < 2000) return "";
  const s = Math.max(0, (now.getTime() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** since, short for a column: "now", "5m", "3h", "2d"; "" for the zero time. */
export function shortSince(used: string, now: Date): string {
  const s = since(used, now);
  return s === "just now" ? "now" : s.replace(/ ago$/, "");
}

/** The words an entry is found by: shoot, seed, project, garden (and its alias), context, files. */
function aliases(e: ClusterEntry): string[] {
  const out = [e.name, e.alt?.name, e.context, e.shoot, e.seed, e.project, e.namespace, e.garden, projectOf(e), ...(e.kubeconfig ?? [])];
  if (e.shoot) out.push(`shoot--${projectOf(e)}--${e.shoot}`);
  if (e.seed) out.push(`seed--${e.seed}`);
  return out.filter((x): x is string => !!x);
}

/** A typed text that names a kubeconfig file. */
export const isPath = (text: string) => /^(~\/|\/|\.\.?\/)/.test(text.trim());

/** A ClusterEntry for a typed kubeconfig path (at its current context). */
export function pathEntry(text: string): ClusterEntry {
  return { kubeconfig: [text.trim()], used: neverUsed, from: "match", rule: { context: "", confirm: [] } };
}

/**
 * The dialog's list for a text: favorites whose nickname matches first (an
 * exact one, then a prefix, then fuzzily), then pattern matches (they are what
 * was pasted), then a kubeconfig path, then matching recent clusters (latest
 * first), favorites and gardens. Empty text keeps them all, in that order.
 */
export function items(list: ClusterList | undefined, matches: ClusterEntry[], text: string, now: Date, plane: Plane = "shoot"): Item[] {
  const out: Item[] = [];
  const q = text.trim();
  const all = [...(list?.recent ?? []), ...(list?.favorites ?? []), ...(list?.gardens ?? [])];
  const nRecent = list?.recent?.length ?? 0;
  const nFav = nRecent + (list?.favorites?.length ?? 0);
  const sectionOf = (i: number): Section => (i < nRecent ? "recent" : i < nFav ? "favorites" : "gardens");
  const nicked = q ? nicknameMatches(all, q) : [];
  for (const { row, hits } of nicked) out.push({ ...item(row, plane, now), nickHits: hits });
  const listed = (e: ClusterEntry) => nicked.some((n) => sameLine(n.row, e));
  for (const m of matches) if (!listed(m)) out.push(item(m, plane, now));
  if (isPath(q)) {
    const e = pathEntry(q);
    // starred as typed (Go has the home directory expanded)
    const fav = all.find((x) => x.favorite && !x.garden && !x.context && x.kubeconfig?.length === 1 && shortPath(x.kubeconfig[0]!) === shortPath(q));
    if (fav) Object.assign(e, { favorite: true, nickname: fav.nickname, start: fav.start });
    out.push({ entry: e, row: e, label: `kubeconfig ${q}`, detail: "its current context", where: "its current context", used: "", gardenctl: false, hits: [] });
  }
  // a pasted URL offers only its targets (its letters would match everything fuzzily)
  if (matches.length && /[/:]/.test(q)) return out;
  if (isPath(q)) return out;
  const cands: Candidate[] = all.map((e, i) => {
    const it = item(e, plane, now);
    return { value: String(i), label: it.label, detail: it.detail, aliases: aliases(e) };
  });
  // Reuse matching and highlights, but preserve Go's recency order, including paired planes.
  // Go limits the recent list; keep all its entries, pattern matches, favorites and configured gardens.
  const filtered = rank(q, cands, cands.length).sort((a, b) => Number(a.candidate.value) - Number(b.candidate.value));
  const ranked: Item[] = [];
  for (const m of filtered) {
    const row = all[Number(m.candidate.value)]!;
    if (nicked.some((n) => n.row === row)) continue;
    const i = Number(m.candidate.value);
    const it: Item = { ...item(row, plane, now), label: m.candidate.label, hits: m.hits, section: sectionOf(i) };
    if (q && !m.hits.length) it.via = viaOf(row, it.where, q);
    ranked.push(it);
  }
  // a name the text is exactly first (the shoot, seed, garden or context itself), then the rest, latest first
  const exact = (it: Item) => [it.row.shoot, it.row.seed, it.row.garden && !it.row.shoot && !it.row.seed && !it.row.project && !it.row.namespace ? it.row.garden : undefined, it.row.garden ? undefined : it.row.context].some((n) => n?.toLowerCase() === q.toLowerCase());
  out.push(...ranked.filter(exact), ...ranked.filter((it) => !exact(it)));
  return out;
}

/** The seed a shoot's control plane runs on, if its line's context name (that of a control plane once opened: its seed's) says so. */
function seedOf(row: ClusterEntry): string | undefined {
  const cp = [row, row.alt].find((x) => x?.controlPlane);
  return cp?.name?.match(/\/seed--([^/]+)$/)?.[1];
}

/**
 * Why a line matched the text when its name doesn't show it: its best hidden
 * name, as shown in the line (a seed's context name as "seed <name>"), with
 * the hits; none when where already shows the match (its project, garden).
 */
function viaOf(row: ClusterEntry, where: string, q: string): Item["via"] {
  let best: { text: string; hits: number[]; score: number } | undefined;
  for (const a of aliases(row)) {
    const seed = a.match(/\/seed--([^/]+)$/)?.[1];
    const text = seed ? `seed ${seed}` : a;
    const s = score(q, text);
    if (s.score > 0 && (!best || s.score > best.score)) best = { text, hits: s.hits, score: s.score };
  }
  const shown = where.toLowerCase();
  if (!best || shown.includes(q.toLowerCase()) || shown.includes(best.text.toLowerCase())) return undefined;
  return { text: best.text, hits: best.hits };
}

/** The favorites whose nickname the text matches, best first (exact, prefix, word, fuzzy), each line once. */
function nicknameMatches(all: ClusterEntry[], q: string): { row: ClusterEntry; hits: number[] }[] {
  const found: { row: ClusterEntry; hits: number[]; score: number; i: number }[] = [];
  all.forEach((row, i) => {
    if (!row.nickname || found.some((f) => sameLine(f.row, row))) return;
    const s = score(q, row.nickname);
    if (s.score > 0) found.push({ row, hits: s.hits, score: s.score, i });
  });
  return found.sort((a, b) => b.score - a.score || a.i - b.i);
}

/**
 * The same line of the list, as Go's Cluster.Same says: a Gardener target by
 * garden, seed, shoot (either plane) and project (or its namespace), whatever
 * its context name; a kubeconfig's context by its files and name.
 */
export function sameLine(a: ClusterEntry, b: ClusterEntry): boolean {
  if (a.garden || b.garden) {
    const project = ((a.project ?? "") === (b.project ?? "") && (!!a.project || (a.namespace ?? "") === (b.namespace ?? ""))) || (!!a.namespace && a.namespace === b.namespace);
    return a.garden === b.garden && (a.seed ?? "") === (b.seed ?? "") && (a.shoot ?? "") === (b.shoot ?? "") && project;
  }
  return (a.context ?? "") === (b.context ?? "") && (a.kubeconfig ?? []).join("\n") === (b.kubeconfig ?? []).join("\n");
}

/**
 * Where a pick opens: where it lands (a shoot's Shoot object in the garden,
 * in the namespace Go says); a favorite in its start's namespace ("*": all; a
 * control plane always in its shoot's, as Go says), listing its resource
 * right away; else where Go says, listing nothing ("": ⌘O picks).
 */
export function startOf(e: ClusterEntry, o: ClusterOpen): { namespace: string; resource: string | JumpTarget } {
  if (e.land) return { namespace: o.namespace ?? "", resource: e.land };
  const ns = e.start?.namespace && !e.controlPlane ? e.start.namespace : undefined;
  return { namespace: ns === undefined ? (o.namespace ?? "") : ns === "*" ? "" : ns, resource: e.start?.resource ?? "" };
}

/** A line of the list: its row, shown on a plane (a shoot's Shoot object in the garden: named and detailed as the shoot). */
export function item(row: ClusterEntry, plane: Plane, now: Date): Item {
  const entry = onPlane(row, plane);
  if (row.shoot && plane === "garden") {
    const shoot = onPlane(row, "shoot");
    return { entry, row, label: `${row.shoot} · in the garden`, ...columns(lineShown(row, shoot), now), hits: [] };
  }
  return { entry, row, label: entryLabel(entry), ...columns(lineShown(row, entry), now), hits: [] };
}

/**
 * The lines shown: grouped (the empty field), a header above each group that
 * has entries, a collapsed group's entries left out; else the items as they
 * are (typing ranks them as one list). Entries of no group stay on top.
 */
export function lines(its: Item[], grouped: boolean, collapsed: ReadonlySet<Section>): Line[] {
  if (!grouped) return its;
  const out: Line[] = its.filter((it) => !it.section);
  for (const header of sections) {
    const of = its.filter((it) => it.section === header);
    if (!of.length) continue;
    const shut = collapsed.has(header);
    out.push({ header, count: of.length, collapsed: shut });
    if (!shut) out.push(...of);
  }
  return out;
}

/**
 * The highlight after the list changed (or the plane toggled): kept on the
 * same line (a header on its group's) if it's still there, else on the
 * header of its group if that's collapsed, else the first pickable one.
 */
export function keepIndex(prev: Pick<Item, "row" | "section"> | Pick<Header, "header"> | undefined, next: Line[]): number {
  if (prev) {
    const i = next.findIndex((x) => ("header" in prev ? isHeader(x) && x.header === prev.header : !isHeader(x) && sameEntry(x.row, prev.row)));
    if (i >= 0) return i;
    const section = "header" in prev ? undefined : prev.section;
    const h = section ? next.findIndex((x) => isHeader(x) && x.header === section && x.collapsed) : -1;
    if (h >= 0) return h;
  }
  const i = next.findIndex((x) => !isHeader(x) && !x.entry.disabled);
  return Math.max(0, i);
}

export function sameEntry(a: ClusterEntry, b: ClusterEntry): boolean {
  return (
    a.from === b.from &&
    (a.garden ?? "") === (b.garden ?? "") &&
    (a.project ?? "") === (b.project ?? "") &&
    (a.namespace ?? "") === (b.namespace ?? "") &&
    (a.shoot ?? "") === (b.shoot ?? "") &&
    !!a.controlPlane === !!b.controlPlane &&
    (a.seed ?? "") === (b.seed ?? "") &&
    (a.context ?? "") === (b.context ?? "") &&
    (a.kubeconfig ?? []).join("\n") === (b.kubeconfig ?? []).join("\n")
  );
}
