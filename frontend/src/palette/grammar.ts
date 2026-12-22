/**
 * The palette's line: chips (what's been picked, stage by stage) and the
 * text being typed for the next stage. Pure: what the next stage is, its
 * candidates, what ⏎ / ⇥ / a space do, and what a finished line runs.
 *
 * A line is a command, then what it takes:
 *   describe [<type> <name>] [-n <ns> | -A] [--context <ctx>]
 *   open <type> [<name>] [flags] [| grep x | where o.x > 1 …]
 *   jump to… <entry>            (the ⌘J entries of the cursor row)
 *   go to tab… <tab>            (a list of its own)
 *   | grep x | labels app=web   (stages on the focused pane)
 * A kubectl-like line typed or pasted in one go becomes the same chips:
 * every complete token that resolves exactly at its stage is taken.
 */
import { allCandidate, hasTerms, resourceCandidates, type Candidate } from "../complete/complete";
import type { CommandId } from "../keys/keymap";
import type { ResourceType } from "../transport/types";
import type { Offer } from "./applies";
import { paletteCommand, type ListStage, type PaletteCommand } from "./titles";

export type ChipKind = "command" | "item" | "type" | "name" | "flag" | "namespace" | "context" | "pipe" | "arg";

export interface Chip {
  kind: ChipKind;
  value: string;
  label: string;
  /** A command chip of a row action the cursor row can't take: it needs a typed target. */
  targetOnly?: boolean;
}

export interface Line {
  chips: Chip[];
  text: string;
}

export interface PaletteCandidate extends Candidate {
  /** The command's key, shown on the right. */
  key?: string;
  /** Section in the list while nothing is typed. */
  group?: string;
  /** A row action only for a typed target (see Offer.targetOnly). */
  targetOnly?: boolean;
}

/** A pipeline stage after `|`, as the pane's spec has them. */
export interface PipeStage {
  name: string;
  detail: string;
  /** What follows the name: free text, a label selector, CEL, a field selector, a column; unset = nothing. */
  arg?: "text" | "labels" | "cel" | "fields" | "column";
}

export const pipeStages: readonly PipeStage[] = [
  { name: "grep", detail: "rows with the text (!x excludes, ^x x$ anchor, a|b either)", arg: "text" },
  { name: "find", detail: "objects whose full YAML has the text", arg: "text" },
  { name: "labels", detail: "label selector (app=web,tier!=db)", arg: "labels" },
  { name: "where", detail: "CEL over the object o (o.spec.replicas > 1)", arg: "cel" },
  { name: "fields", detail: "server-side field selector (spec.nodeName=n1)", arg: "fields" },
  { name: "unhealthy", detail: "hide healthy objects" },
  { name: "sort", detail: "by a column (-name: descending)", arg: "column" },
];

export const pipeOf = (name: string) => pipeStages.find((p) => p.name === name);

export const flagCandidates: readonly PaletteCandidate[] = [
  { value: "-n", label: "-n", detail: "namespace", aliases: ["--namespace"] },
  { value: "-A", label: "-A", detail: "all namespaces", aliases: ["--all-namespaces"] },
  { value: "--context", label: "--context", detail: "another context of the kubeconfig" },
];

export type Stage =
  | { kind: "command" }
  | { kind: "item"; list: ListStage }
  | { kind: "type" }
  | { kind: "name"; type: string }
  | { kind: "flag" }
  | { kind: "namespace" }
  | { kind: "context" }
  | { kind: "more" }
  | { kind: "pipe" }
  | { kind: "arg"; pipe: PipeStage };

/** What a line runs. */
export type Action =
  | { kind: "dispatch"; command: CommandId }
  | { kind: "item"; list: ListStage; value: string }
  | { kind: "target"; entry: PaletteCommand; type?: string; name?: string; namespace?: string; allNamespaces?: boolean; context?: string; pipes: Pipe[] }
  | { kind: "pipes"; pipes: Pipe[] };

export interface Pipe {
  stage: string;
  arg: string;
}

/** What the stages are completed from. */
export interface Sources {
  offers: Offer[];
  /** Palette ids run before, most recent first. */
  recent?: string[];
  /** The cursor row exists (jump to… lists its entries rather than asking for a target). */
  hasRow?: boolean;
  types?: ResourceType[];
  namespaces?: string[];
  contexts?: string[];
  names?: { namespace?: string; name: string }[];
  /** A list stage's entries. */
  items?: PaletteCandidate[];
  /** The pane's columns (sort). */
  columns?: string[];
}

export const entryOf = (chips: Chip[]) => (chips[0]?.kind === "command" ? paletteCommand(chips[0].value) : undefined);
const has = (chips: Chip[], kind: ChipKind) => chips.some((c) => c.kind === kind);
const flagged = (chips: Chip[], flag: string) => chips.some((c) => c.kind === "flag" && c.value === flag);
const pipesAllowed = (chips: Chip[]) => chips[0]?.kind === "pipe" || entryOf(chips)?.id === "source.open";

/** The stage the text is typed for. */
export function stageOf(line: Line, hasRow = false): Stage {
  const { chips } = line;
  const t = line.text.trimStart();
  if (!chips.length) return t.startsWith("|") ? { kind: "pipe" } : { kind: "command" };
  const last = chips[chips.length - 1]!;
  if (last.kind === "pipe") {
    const p = pipeOf(last.value);
    if (p?.arg) return { kind: "arg", pipe: p };
  }
  if (last.kind === "flag" && last.value === "-n") return { kind: "namespace" };
  if (last.kind === "flag" && last.value === "--context") return { kind: "context" };
  if (t.startsWith("|") && pipesAllowed(chips)) return { kind: "pipe" };
  if (chips[0]!.kind === "pipe" || has(chips, "pipe")) return { kind: "more" };
  const entry = entryOf(chips);
  if (!entry) return { kind: "more" };
  const onRow = hasRow && !chips[0]!.targetOnly;
  if (entry.list && (!entry.target || (onRow && !has(chips, "type")))) return has(chips, "item") ? { kind: "more" } : { kind: "item", list: entry.list };
  if (!entry.target) return { kind: "more" };
  if (t.startsWith("-")) return { kind: "flag" };
  const type = chips.find((c) => c.kind === "type");
  if (!type) return { kind: "type" };
  if (!has(chips, "name")) return { kind: "name", type: type.value };
  return { kind: "more" };
}

/** The text the stage's candidates are ranked by. */
export function queryOf(line: Line, stage: Stage): string {
  const t = line.text.trim();
  return stage.kind === "pipe" ? t.replace(/^\|\s*/, "") : t;
}

/** The candidates of a stage. Commands run before come first (while nothing is typed: ranking keeps the order). */
export function candidatesFor(line: Line, stage: Stage, src: Sources): PaletteCandidate[] {
  switch (stage.kind) {
    case "command": {
      const all = src.offers.map((o): PaletteCandidate => ({
        value: o.entry.id,
        label: o.label,
        aliases: [...(o.label !== o.entry.title ? [o.entry.title] : []), ...(o.entry.verbs ?? [])],
        disabled: o.disabled,
        key: o.shortcut,
        group: o.entry.group,
        ...(o.targetOnly ? { targetOnly: true, detail: "needs a target: type name" } : {}),
      }));
      const recent = (src.recent ?? []).flatMap((id) => all.filter((c) => c.value === id).map((c) => ({ ...c, group: "recent" })));
      return [...recent, ...all.filter((c) => !src.recent?.includes(c.value))];
    }
    case "item":
      return src.items ?? [];
    case "type": {
      const open = entryOf(line.chips)?.id === "source.open";
      return resourceCandidates(src.types ?? []).filter((c) => open || c.value !== allCandidate.value);
    }
    case "name":
      return (src.names ?? []).map((n) => ({ value: n.namespace ? `${n.namespace}/${n.name}` : n.name, label: n.name, detail: n.namespace }));
    case "flag":
      return flagCandidates.filter((f) => !flagged(line.chips, f.value) && !(f.value === "-A" && flagged(line.chips, "-n")) && !(f.value === "-n" && flagged(line.chips, "-A")));
    case "namespace":
      return (src.namespaces ?? []).map((n) => ({ value: n, label: n }));
    case "context":
      return (src.contexts ?? []).map((c) => ({ value: c, label: c }));
    case "pipe":
      return pipeStages.map((p) => ({ value: p.name, label: p.name, detail: p.detail }));
    case "arg":
      return stage.pipe.arg === "column" ? (src.columns ?? []).flatMap((c) => [{ value: c, label: c }, { value: `-${c}`, label: `-${c}`, detail: "descending" }]) : [];
    case "more": {
      const out: PaletteCandidate[] = [];
      if (pipesAllowed(line.chips)) out.push({ value: "|", label: "| …", detail: "a pipeline stage: grep, where, labels, sort …" });
      if (entryOf(line.chips)?.target && line.chips[0]?.kind !== "pipe" && !has(line.chips, "item")) out.push(...candidatesFor(line, { kind: "flag" }, src));
      return out;
    }
  }
}

/** Stages whose text is taken as typed when nothing in the list matches it. */
const freeText = (s: Stage) => s.kind === "name" || s.kind === "namespace" || s.kind === "context" || s.kind === "arg";

/** The chip a pick (or the typed text, for a free stage) makes at a stage. */
function chipFor(stage: Stage, value: string, label: string, targetOnly?: boolean): Chip | undefined {
  switch (stage.kind) {
    case "command":
      return { kind: "command", value, label: paletteCommand(value)?.title ?? label, ...(targetOnly ? { targetOnly } : {}) };
    case "item":
      return { kind: "item", value, label };
    case "type":
      return { kind: "type", value, label: value };
    case "name":
      return { kind: "name", value, label: value };
    case "flag":
      return { kind: "flag", value, label: value };
    case "namespace":
      return { kind: "namespace", value, label: value || "all namespaces" };
    case "context":
      return { kind: "context", value, label: value };
    case "pipe":
      return { kind: "pipe", value, label: `| ${value}` };
    case "arg":
      return { kind: "arg", value, label: value };
    case "more":
      return undefined;
  }
}

/** ⇥ (or a click): takes the pick, or the typed text where any is fine, and stays. */
export function accept(line: Line, stage: Stage, pick?: PaletteCandidate): Line {
  if (stage.kind === "more" && pick?.value === "|") return { ...line, text: "| " };
  if (stage.kind === "more" && pick) return accept(line, { kind: "flag" }, pick);
  const text = line.text.trim();
  if (pick?.disabled) return line;
  const value = pick?.value ?? (freeText(stage) && text ? text : undefined);
  if (value === undefined) return line;
  // the all-namespaces entry of a namespace list is -A
  if (stage.kind === "namespace" && value === "") return { chips: [...line.chips.slice(0, -1), { kind: "flag", value: "-A", label: "-A" }], text: "" };
  const chip = chipFor(stage, value, pick?.label ?? value, pick?.targetOnly);
  if (!chip) return line;
  return { chips: stage.kind === "command" ? [chip] : [...line.chips, chip], text: "" };
}

/** ⌫ on an empty text: the last chip goes, its text back for editing where it was typed. */
export function pop(line: Line): Line {
  const last = line.chips[line.chips.length - 1];
  if (!last) return line;
  const back = last.kind === "name" || last.kind === "arg" || last.kind === "namespace" || last.kind === "context" ? last.value : "";
  return { chips: line.chips.slice(0, -1), text: back };
}

/** The line is complete: ⏎ can run it as it is. */
export function complete(line: Line, hasRow = false): boolean {
  const { chips } = line;
  if (!chips.length) return false;
  const stage = stageOf(line, hasRow);
  if (stage.kind === "arg" || stage.kind === "namespace" || stage.kind === "context") return false;
  if (chips[0]!.kind === "pipe") return true;
  const entry = entryOf(chips);
  if (!entry) return false;
  if (entry.list && stage.kind === "item") return !!entry.command;
  if (has(chips, "type") && entry.row) return has(chips, "name");
  // the cursor row can't take it: a target first
  if (entry.row && chips[0]!.targetOnly) return false;
  return true;
}

/** What a complete line runs. */
export function actionOf(line: Line): Action | undefined {
  const { chips } = line;
  const pipes = pipesOf(chips);
  if (chips[0]?.kind === "pipe") return { kind: "pipes", pipes };
  const entry = entryOf(chips);
  if (!entry) return undefined;
  const item = chips.find((c) => c.kind === "item");
  if (item && entry.list) return { kind: "item", list: entry.list, value: item.value };
  const type = chips.find((c) => c.kind === "type")?.value;
  const name = chips.find((c) => c.kind === "name")?.value;
  const namespace = chips.find((c) => c.kind === "namespace")?.value;
  const context = chips.find((c) => c.kind === "context")?.value;
  const allNamespaces = flagged(chips, "-A");
  const targeted = type !== undefined || namespace !== undefined || context !== undefined || allNamespaces || pipes.length > 0;
  if (entry.target && targeted) return { kind: "target", entry, type, name, namespace, allNamespaces, context, pipes };
  if (!entry.command) return undefined;
  return { kind: "dispatch", command: entry.command };
}

function pipesOf(chips: Chip[]): Pipe[] {
  const out: Pipe[] = [];
  chips.forEach((c, i) => {
    if (c.kind !== "pipe") return;
    const next = chips[i + 1];
    out.push({ stage: c.value, arg: next?.kind === "arg" ? next.value : "" });
  });
  return out;
}

/**
 * ⏎ with pick highlighted (or none): the next line, and what to run if the
 * line is then complete. A command that lists something or takes a target
 * name goes on to that stage; anything else runs.
 */
export function enter(line: Line, pick: PaletteCandidate | undefined, hasRow = false): { line: Line; run?: Action } {
  const stage = stageOf(line, hasRow);
  const text = line.text.trim();
  // nothing picked or typed: run what the line says so far (a command's own dialog, the cursor row)
  if (!pick && !text) {
    if (stage.kind === "item" || stage.kind === "type" || stage.kind === "more" || stage.kind === "name") {
      const entry = entryOf(line.chips);
      if (stage.kind === "name" && entry?.row) return { line };
      if (line.chips.length === 1 && entry?.command && stage.kind !== "more" && !line.chips[0]!.targetOnly) return { line, run: { kind: "dispatch", command: entry.command } };
      if (complete(line, hasRow)) return { line, run: actionOf(line) };
    }
    return { line };
  }
  if (stage.kind === "more" && !pick) return complete(line, hasRow) ? { line, run: actionOf(line) } : { line };
  const next = accept(line, stage, pick);
  if (next === line) return { line };
  if (next.text) return { line: next };
  const after = stageOf(next, hasRow);
  // a pick that only leads on: the command's list, the target's name, a flag's value, a stage's argument
  if (stage.kind === "command" && (after.kind === "item" || after.kind === "more")) {
    return after.kind === "item" ? { line: next } : { line: next, run: actionOf(next) };
  }
  // a row action the cursor row can't take goes on to its target
  if (stage.kind === "command" && pick?.targetOnly) return { line: next };
  if (stage.kind === "command") return { line: next, run: actionOf(next) };
  if (after.kind === "arg" || after.kind === "namespace" || after.kind === "context" || stage.kind === "flag") return { line: next };
  if (after.kind === "name" && entryOf(next.chips)?.row) return { line: next };
  return complete(next, hasRow) ? { line: next, run: actionOf(next) } : { line: next };
}

/**
 * Takes every complete token of the text (followed by a space) that
 * resolves exactly at its stage, so a typed or pasted kubectl line becomes
 * chips. A command waits while the words could still search for another one
 * ("logs " could be "logs all", "describe sp" "describe in a split"), a
 * type after jump to… while they find one of the row's entries.
 */
export function absorb(line: Line, src: Sources): Line {
  let cur = line;
  for (let guard = 0; guard < 32; guard++) {
    const next = absorbOne(cur, src);
    if (!next) return cur;
    cur = next;
  }
  return cur;
}

function absorbOne(line: Line, src: Sources): Line | undefined {
  const stage = stageOf(line, !!src.hasRow);
  const text = line.text.replace(/^\s+/, "");
  if (stage.kind === "arg") {
    // an argument runs to a `|` that starts another stage
    const m = /^(.*?)\s+\|\s*(\S+)(\s|$)/.exec(text);
    if (!m || !pipeOf(m[2]!) || !m[1]!.trim()) return undefined;
    const withArg = accept({ ...line, text: m[1]! }, stage);
    return { ...withArg, text: text.slice(m[1]!.length).trimStart() };
  }
  if (stage.kind === "command") return absorbCommand(line.chips, text, src);
  const m = /^(\S+)\s+/.exec(text);
  if (stage.kind === "pipe") {
    const pm = /^\|\s*(\S+)(\s+|$)/.exec(text);
    if (!pm || !pm[2] || !pipeOf(pm[1]!)) return undefined;
    return { chips: [...line.chips, chipFor(stage, pm[1]!, pm[1]!)!], text: text.slice(pm[0].length) };
  }
  if (!m) return undefined;
  const tok = m[1]!;
  const rest = text.slice(m[0].length);
  if (tok.startsWith("|")) return undefined;
  // --namespace=x, --context=x, -nx
  const eq = /^(--namespace|--context|-n)=?(.+)$/.exec(tok);
  if ((stage.kind === "flag" || stage.kind === "more" || stage.kind === "type" || stage.kind === "name") && eq && tok !== "-n") {
    const flag = eq[1] === "--context" ? "--context" : "-n";
    const kind: ChipKind = flag === "-n" ? "namespace" : "context";
    return { chips: [...line.chips, { kind: "flag", value: flag, label: flag }, { kind, value: eq[2]!, label: eq[2]! }], text: rest };
  }
  if (tok.startsWith("-") && stage.kind !== "namespace" && stage.kind !== "context") {
    const f = flagCandidates.find((c) => c.value === tok || c.aliases?.includes(tok));
    if (!f || !entryOf(line.chips)?.target) return undefined;
    return { chips: [...line.chips, { kind: "flag", value: f.value, label: f.value }], text: rest };
  }
  switch (stage.kind) {
    case "type": {
      // type/name, as kubectl takes it
      const [t, n] = tok.includes("/") ? [tok.slice(0, tok.indexOf("/")), tok.slice(tok.indexOf("/") + 1)] : [tok, undefined];
      const c = exactType(t, line, src);
      if (!c) return undefined;
      const chips = [...line.chips, { kind: "type" as const, value: c.value, label: c.value }];
      return { chips: n ? [...chips, { kind: "name", value: n, label: n }] : chips, text: rest };
    }
    case "item": {
      // jump po etcd-0: a target instead of the cursor row's entries
      const entry = entryOf(line.chips);
      const c = entry?.target ? exactType(tok, line, src) : undefined;
      // "replicaset web" may as well search the entries
      if (!c || src.items?.some((it) => !it.disabled && hasTerms(text, it))) return undefined;
      return { chips: [...line.chips, { kind: "type", value: c.value, label: c.value }], text: rest };
    }
    case "name":
    case "namespace":
    case "context":
      return { chips: [...line.chips, chipFor(stage, tok, tok)!], text: rest };
    default:
      return undefined;
  }
}

function exactType(tok: string, line: Line, src: Sources): PaletteCandidate | undefined {
  const t = tok.toLowerCase();
  return candidatesFor(line, { kind: "type" }, src).find((c) => c.value.toLowerCase() === t || c.aliases?.some((a) => a.toLowerCase() === t));
}

/** The longest run of words naming a command exactly, unless the words could still mean another command. */
function absorbCommand(chips: Chip[], text: string, src: Sources): Line | undefined {
  if (chips.length) return undefined;
  const words = text.split(/\s+/);
  // the last word is still being typed unless the text ends in a space
  const done = /\s$/.test(text) ? words.filter(Boolean) : words.slice(0, -1);
  if (!done.length) return undefined;
  const names = (o: Offer) => [o.label, o.entry.title, ...(o.entry.verbs ?? [])].map((n) => n.replace(/…$/, "").toLowerCase());
  const usable = src.offers.filter((o) => !o.disabled && (o.entry.target || o.entry.list));
  for (let k = Math.min(done.length, 4); k >= 1; k--) {
    const phrase = done.slice(0, k).join(" ").toLowerCase();
    const hit = usable.find((o) => names(o).includes(phrase));
    if (!hit) continue;
    const chip: Chip = { kind: "command", value: hit.entry.id, label: hit.entry.title, ...(hit.targetOnly ? { targetOnly: true } : {}) };
    // "logs " could still be "logs all": wait while all that's typed leads to a longer one
    const typed = words.join(" ").toLowerCase();
    if (src.offers.some((o) => names(o).some((n) => n !== phrase && n.startsWith(typed)))) return undefined;
    // "describe sp" could search for "describe in a split": wait while another command has all the words,
    // unless the next one is a type (logs po: kubectl's reading)
    const next = words[k];
    const isType = !!next && !!hit.entry.target && !!exactType(next, { chips: [chip], text: "" }, src);
    if (next && !isType && src.offers.some((o) => o !== hit && names(o).some((n) => hasWords(n, typed)))) return undefined;
    const rest = text.replace(new RegExp(`^\\s*(?:\\S+\\s+){${k}}`), "");
    return { chips: [chip], text: rest };
  }
  return undefined;
}

/** Every word typed starts a word of the name. */
function hasWords(name: string, typed: string): boolean {
  const words = name.split(/\s+/);
  return typed.split(/\s+/).filter(Boolean).every((t) => words.some((w) => w.startsWith(t)));
}
