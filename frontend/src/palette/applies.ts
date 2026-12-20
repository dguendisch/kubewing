/**
 * Which palette commands apply where the palette was opened, and how they
 * show there (label, shortcut, why disabled). Pure.
 *
 * The default keys say where a command works: a command bound only in the
 * table isn't offered from a shell. A command without default keys says so
 * itself (PaletteCommand.when), else it's global. The user's keys are only
 * shown, they don't move commands around. Row actions follow the row menu
 * (menuFor): a kind without the action hides it, an unavailable one is shown
 * disabled with why, as in ⌘⏎.
 */
import { menuFor, type MenuItem } from "../actions/registry";
import { defaultBindings, keyContexts, prettyKey, type Binding, type CommandId, type FocusContext } from "../keys/keymap";
import type { MarkedRow, RowInfo, SafetyRule } from "../transport/types";
import { paletteCommands, type PaletteCommand } from "./titles";

export interface Origin {
  /** The focus the palette was opened from (restored before a command runs). */
  focus: FocusContext;
  /** The pane shows the past: the travel keys apply. */
  traveling?: boolean;
  /** The cursor row has a key (a table's or an object view's row). */
  hasRow?: boolean;
  /** The cursor row, as the row menu sees it (loaded after opening; unset meanwhile). */
  row?: RowInfo;
  marked?: MarkedRow[];
  rule?: SafetyRule;
}

export interface Offer {
  entry: PaletteCommand;
  label: string;
  /** The key in the origin's context, for display ("⇧D"). */
  shortcut?: string;
  disabled?: string;
  /** A row action the cursor row can't take (none there, or its kind lacks it): only with a typed target. */
  targetOnly?: boolean;
}

/** Where the row actions work: their keys are bound there. */
const rowContexts: FocusContext[] = ["table", "detail", "relationships", "rbac", "travel"];

/** Contexts each command's default keys work in; [] = global; undefined = no default keys. */
function defaultContexts(bindings: Binding[]): Map<CommandId, FocusContext[]> {
  const out = new Map<CommandId, FocusContext[]>();
  for (const b of bindings) {
    const cur = out.get(b.command);
    if (cur && !cur.length) continue;
    out.set(b.command, b.when?.length ? [...(cur ?? []), ...b.when] : []);
  }
  return out;
}
const defaults = defaultContexts(defaultBindings);

/** The command works in one of the contexts. */
export function appliesIn(entry: PaletteCommand, contexts: FocusContext[]): boolean {
  // a row action takes a typed target from anywhere (the cursor row is only one of its rows)
  if (entry.row || !entry.command) return true;
  const where = defaults.get(entry.command) ?? entry.when;
  return !where?.length || where.some((w) => contexts.includes(w));
}

/** The command's key where the palette was opened, else its first one anywhere. */
export function shortcutOf(command: CommandId | undefined, contexts: FocusContext[], bindings: Binding[]): string | undefined {
  if (!command) return undefined;
  const mine = bindings.filter((b) => b.command === command);
  const b = mine.find((x) => !x.when?.length || x.when.some((w) => contexts.includes(w))) ?? mine[0];
  return b && prettyKey(b.key);
}

/**
 * The palette's commands for an origin, in palette order. Row actions act
 * on the cursor row as their keys do, if it has them (until its details are
 * loaded they show as titled, enabled: the dispatcher checks again); else
 * they're there for a typed target only.
 */
export function offers(origin: Origin, bindings: Binding[] = defaultBindings): Offer[] {
  const contexts = keyContexts(origin.focus, !!origin.traveling);
  const menu: MenuItem[] | undefined = origin.row ? menuFor(origin.row, origin.rule, bindings, origin.marked) : undefined;
  const out: Offer[] = [];
  for (const entry of paletteCommands) {
    if (!appliesIn(entry, contexts)) continue;
    let label = entry.title;
    let disabled: string | undefined;
    let targetOnly = false;
    if (entry.row) {
      const onRow = origin.hasRow && contexts.some((c) => rowContexts.includes(c));
      // a split variant goes with its action's entry
      const item = onRow && menu ? menu.find((m) => m.command === entry.command || m.split === entry.command) : undefined;
      if (!onRow || (menu && !item)) targetOnly = true;
      else if (item) {
        disabled = item.disabled;
        label = item.command === entry.command ? item.label : `${item.label.replace(/…$/, "")} in a split`;
      }
    }
    out.push({ entry, label, shortcut: targetOnly ? undefined : shortcutOf(entry.command, contexts, bindings), disabled, ...(targetOnly ? { targetOnly } : {}) });
  }
  return out;
}
