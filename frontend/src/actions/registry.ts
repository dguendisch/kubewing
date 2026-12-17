import { create } from "zustand";
import { defaultBindings, prettyKey, type Binding, type CommandId } from "../keys/keymap";
import type { MarkedRow, RowInfo, SafetyRule } from "../transport/types";
import { rbacLabel } from "../relationships/rbac";

/**
 * Every operation on a table row, in menu order. The context menu (⌘⏎,
 * right-click) is generated from this list, and its shortcuts come from the
 * live keymap, so a new row action only needs an entry here (a unit test
 * fails for object.* commands that have none). Places the pane switches
 * to are in the jump menu instead (jump to…), except events, which also
 * gets an entry of its own.
 *
 * `applies` and `available` only drive the display: Go re-checks everything
 * (safety policy, object identity) when the command runs.
 */
export interface RowAction {
  command: CommandId;
  /** Or per row (the diff says how many changes it steps through). */
  label: string | ((row: RowInfo) => string);
  group: "view" | "navigate" | "connect" | "modify" | "danger";
  /** Whether the row's kind has it at all (exec on a pod); false hides the entry. Default: every kind. */
  applies?: (row: RowInfo) => boolean;
  /** true, or why it's unavailable for this row now (deleted, paused …): shown disabled. */
  available: (row: RowInfo, rule: SafetyRule | undefined) => true | string;
  /** Mutations: refused on read-only contexts. */
  mutates?: boolean;
  /** The same in a split to the right: not an entry of its own, its shortcut is a hint on this one (and ⇧⏎ in the menu runs it). */
  split?: CommandId;
  /** With rows marked, it acts on them (else on the cursor row). The rest always act on the cursor row. */
  multi?: true | ((r: MarkedRow) => boolean);
  /** What a multi action says with marks ("delete 5…"); n = the rows it applies to. */
  multiLabel?: (n: number) => string;
  /** A multi action for exactly this many fitting marked rows; with any other number it acts on the cursor row. */
  exactly?: number;
}

const live = (r: RowInfo) => (r.deleted ? "deleted" : true);
const restartable = (r: RowInfo) => (r.deleted ? "deleted" : r.restart ?? true);

export const rowActions: RowAction[] = [
  { command: "detail.open", label: "view YAML", group: "view", available: () => true, split: "detail.openSplit" },
  { command: "object.edit", label: "edit YAML", group: "view", available: live, mutates: true, split: "object.editSplit" },
  { command: "object.describe", label: "describe", group: "view", available: live, split: "object.describeSplit" },
  // also on tombstones: events outlive their object for a while
  { command: "object.events", label: "events", group: "view", available: () => true, split: "object.eventsSplit" },
  // the revisions of the row's workload; also on tombstones (a deleted pod's deployment still has them)
  { command: "object.rollout", label: "rollout history", group: "view", applies: (r) => !!r.history, available: () => true, split: "object.rolloutSplit" },
  {
    command: "object.diff",
    // with recorded history the diff steps through every kept change ([ / ]); in a rollout history, through the revisions
    label: (r) => (r.revisions ? "diff previous revision" : r.changes && r.changes > 1 ? `diff changes (${r.changes})` : "diff last change"),
    group: "view",
    available: (r) => (r.hasPrev ? true : r.revisions ? "the oldest revision kept" : "no change seen yet"),
    // two marked revisions of a rollout history: those two against each other
    multi: (r) => !!r.revision, exactly: 2, multiLabel: () => "diff the 2 marked revisions",
  },
  { command: "object.copyName", label: "copy name", group: "view", available: () => true, multi: true, multiLabel: (n) => `copy ${n} names` },
  { command: "object.copyCell", label: "copy cell(s)…", group: "view", available: () => true, multi: true, multiLabel: (n) => `copy cells of ${n}…` },
  // read-only and metadata only: also on tombstones (the last state still has its owners)
  { command: "object.relationships", label: "relationship tree…", group: "navigate", available: () => true, split: "object.relationshipsSplit" },
  { command: "object.rbac", label: (r) => rbacLabel(r.kind) + "…", group: "navigate", applies: (r) => !!r.rbac, available: () => true, split: "object.rbacSplit" },
  { command: "object.access", label: "check access…", group: "navigate", available: () => true, split: "object.accessSplit" },
  { command: "object.jump", label: "jump to…", group: "navigate", available: () => true },
  { command: "object.exec", label: "exec shell", group: "connect", applies: (r) => !!r.pod, available: live, mutates: true },
  { command: "object.debug", label: "debug container…", group: "connect", applies: (r) => !!r.pod, available: live, mutates: true, multi: (r) => r.kind === "Pod", multiLabel: (n) => `debug containers in ${n} pods…` },
  { command: "object.opsPod", label: "node shell…", group: "connect", applies: (r) => !!r.pod || r.kind === "Node", available: live, mutates: true },
  { command: "object.portForward", label: "port-forward…", group: "connect", applies: (r) => !!r.pod || !!r.service, available: live },
  { command: "object.logs", label: "logs…", group: "connect", applies: (r) => !!r.logs, available: live, multi: (r) => !!r.logs, multiLabel: (n) => `logs of ${n}…` },
  { command: "object.label", label: "label…", group: "modify", available: live, mutates: true, multi: true, multiLabel: (n) => `label ${n}…` },
  { command: "object.annotate", label: "annotate…", group: "modify", available: live, mutates: true, multi: true, multiLabel: (n) => `annotate ${n}…` },
  {
    command: "object.scale", label: (r) => (r.replicas !== undefined ? `scale… (${r.replicas})` : "scale…"), group: "modify",
    applies: (r) => r.replicas !== undefined, available: live, mutates: true, multi: (r) => r.replicas !== undefined, multiLabel: (n) => `scale ${n}…`,
  },
  {
    command: "object.restart", label: "rollout restart…", group: "modify", applies: (r) => !!r.rollout, available: restartable, mutates: true,
    multi: (r) => !r.restart, multiLabel: (n) => `rollout restart ${n}…`,
  },
  // one entry: what the node needs (cordoned: uncordon)
  { command: "object.cordon", label: (r) => (r.cordoned ? "uncordon" : "cordon"), group: "modify", applies: (r) => !!r.node, available: live, mutates: true },
  { command: "object.drain", label: "drain…", group: "modify", applies: (r) => !!r.node, available: live, mutates: true },
  { command: "object.delete", label: "delete…", group: "danger", available: live, mutates: true, multi: true, multiLabel: (n) => `delete ${n}…` },
];

export interface MenuItem {
  command: CommandId;
  label: string;
  group: RowAction["group"];
  /** Shortcut in the table, for display (e.g. "⇧D"); undefined if unbound. */
  shortcut?: string;
  /** The split variant (RowAction.split) and its shortcut in the table, for the hint. */
  split?: CommandId;
  splitShortcut?: string;
  /** Why it's disabled; undefined = enabled. */
  disabled?: string;
  /** With rows marked: true = acts on them, false = on the cursor row only. */
  multi?: boolean;
}

/** Items of the open context menu (read by the dispatcher for ⏎ / j / k). */
export const useMenu = create<{ items: MenuItem[]; row?: RowInfo; marked?: MarkedRow[] }>(() => ({ items: [] }));

/**
 * The menu for one row, or with rows marked (marked: them) for those: a
 * multi action applies to the marked rows it fits (none: disabled, with
 * why), the others to the cursor row. Entries the row's kind doesn't have
 * are left out (multi ones only when no marked row fits either). Pure.
 */
export function menuFor(row: RowInfo, rule: SafetyRule | undefined, bindings: Binding[] = defaultBindings, marked?: MarkedRow[]): MenuItem[] {
  return rowActions.flatMap((a) => {
    const fitting = marked?.length && a.multi ? marked.filter((r) => a.multi === true || (a.multi as (r: MarkedRow) => boolean)(r)).length : 0;
    const many = !!marked?.length && !!a.multi && (a.exactly === undefined || (fitting === a.exactly && fitting === marked.length));
    const fits = many ? fitting : 0;
    if (a.applies && !a.applies(row) && !fits) return [];
    let ok: true | string = many ? (fits ? true : `none of the ${marked!.length} marked fits`) : a.available(row, rule);
    if (ok === true && a.mutates && rule?.readOnly) ok = "read-only context";
    const key = (c: CommandId) => {
      const b = bindings.find((x) => x.command === c && (!x.when?.length || x.when.includes("table")));
      return b && prettyKey(b.key);
    };
    const label = many && a.multiLabel ? a.multiLabel(fits || marked!.length) : typeof a.label === "function" ? a.label(row) : a.label;
    return [{
      command: a.command, label, group: a.group, shortcut: key(a.command), split: a.split, splitShortcut: a.split && key(a.split), disabled: ok === true ? undefined : ok,
      multi: marked?.length ? many : undefined,
    }];
  });
}
