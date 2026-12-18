import type { FilterField, PaneSpec } from "../store/state";

/**
 * The filter bar's fields: one search button until a filter is in use, then a field per
 * filter in use (grep, full-YAML search, label selector, CEL), in the order they were added.
 * A field's mode chip changes its kind; the add button after them adds a field (grep first).
 */

/** The kinds in the mode list's order. */
export const kinds: readonly FilterField[] = ["grep", "find", "labels", "cel"];
/** Where filters set elsewhere (navigation, a jump, = / ! in the YAML) go when not added by hand. */
const canonical: readonly FilterField[] = ["find", "grep", "labels", "cel"];

export const kindTag: Record<FilterField, string> = { grep: "grep", find: "yaml", labels: "labels", cel: "cel" };
/** What each mode matches, in the mode list and as the empty field's placeholder. */
export const kindHint: Record<FilterField, string> = {
  grep: "the rows' text",
  find: "the objects' full YAML",
  labels: "label selector: app=web, env in (a, b)",
  cel: 'CEL: o.status.phase == "Running"',
};

export type Applied = Record<FilterField, string>;

export const appliedOf = (spec: PaneSpec): Applied => ({
  grep: spec.grep,
  find: spec.find ?? "",
  labels: spec.labelSelector,
  cel: spec.filter,
});

/** The fields shown: those holding a filter, and the focused one, in the order added (others after, canonically). */
export function shownFields(order: readonly FilterField[], applied: Applied, focused?: FilterField): FilterField[] {
  const on = (k: FilterField) => !!applied[k] || k === focused;
  const shown = order.filter(on);
  for (const k of canonical) if (on(k) && !shown.includes(k)) shown.push(k);
  return shown;
}

/** The mode a new field starts in: grep, else the first one not in use; none once all four are. */
export function newFieldKind(shown: readonly FilterField[], applied: Applied): FilterField | undefined {
  return kinds.find((k) => !shown.includes(k) || !applied[k]);
}

/** The order once `field` changed kind to `to` (it keeps its place). */
export function replaceKind(order: readonly FilterField[], shown: readonly FilterField[], field: FilterField, to: FilterField): FilterField[] {
  return shown.map((k) => (k === field ? to : k)).concat(order.filter((k) => !shown.includes(k) && k !== to));
}

/** The order once `added` was added right after `after`. */
export function insertAfter(shown: readonly FilterField[], after: FilterField, added: FilterField): FilterField[] {
  const rest = shown.filter((k) => k !== added);
  const i = rest.indexOf(after);
  return [...rest.slice(0, i + 1), added, ...rest.slice(i + 1)];
}

/** ⌫ in an empty field: the field to go to instead (the one before, else the next), or none (the bar collapses). */
export function onBackspaceEmpty(shown: readonly FilterField[], field: FilterField): FilterField | undefined {
  const i = shown.indexOf(field);
  return shown[i - 1] ?? shown[i + 1];
}

/** The field `/` focuses: the last one used while it's shown, else the last shown, else a new grep. */
export function slashTarget(shown: readonly FilterField[], last?: FilterField): FilterField {
  if (last && shown.includes(last)) return last;
  return shown[shown.length - 1] ?? "grep";
}
