import type { CommandId } from "../keys/keymap";
import * as S from "../store/state";

export interface TabMenuItem {
  label: string;
  /** Its key, shown when it acts on the same tab or group (the active one). */
  command?: CommandId;
  group: "edit" | "group" | "danger";
  disabled?: string;
  run: (s: S.UIState) => S.UIState;
}

/**
 * A right-clicked tab's or group's actions (the tabMenu overlay's target);
 * none once it's gone. Each acts on that tab or group, not on the active one.
 */
export function tabMenuItems(s: S.UIState): TabMenuItem[] {
  const o = s.overlay;
  if (o?.kind !== "tabMenu") return [];
  if (o.groupId) {
    const id = o.groupId;
    const g = s.groups?.[id];
    if (!g) return [];
    return [
      { label: "rename group…", command: "tab.renameGroup", group: "edit", run: (x) => S.renameGroup(x, id) },
      { label: g.collapsed ? "expand" : "collapse", command: "tab.toggleGroup", group: "edit", run: (x) => S.toggleGroup(x, id) },
      { label: "new tab in group", command: "tab.new", group: "edit", run: (x) => S.newTab({ ...x, activeTab: S.groupTab(x, id) }, { group: id }) },
      { label: "ungroup", command: "tab.ungroup", group: "group", run: (x) => S.ungroup(x, id) },
      { label: "close group", command: "tab.closeGroup", group: "danger", run: (x) => S.requestCloseGroup(x, id) },
    ];
  }
  const i = s.tabs.findIndex((t) => t.id === o.tabId);
  const t = s.tabs[i];
  if (!t) return [];
  const r = t.group ? S.groupRange(s.tabs, t.group) : undefined;
  return [
    { label: "rename tab…", command: "tab.rename", group: "edit", run: (x) => S.renameTab(x, t.id) },
    { label: "new tab", command: "tab.new", group: "edit", run: (x) => S.newTab({ ...x, activeTab: i }, { group: t.group }) },
    r
      ? { label: "move to a new group", command: "tab.newGroup", group: "group", disabled: r.first === r.last ? "the group's only tab" : undefined, run: (x) => S.newGroup(x, t.id) }
      : { label: "new group", command: "tab.newGroup", group: "group", run: (x) => S.newGroup(x, t.id) },
    ...(r ? [{ label: "remove from group", group: "group" as const, run: (x: S.UIState) => S.leaveGroup(x, t.id) }] : []),
    { label: "close tab", command: "tab.close", group: "danger", run: (x) => S.requestCloseTab(x, t.id) },
  ];
}

/** Whether the menu's target is what its keys act on: the active tab, or the group holding it. */
export function targetsActive(s: S.UIState): boolean {
  const o = s.overlay;
  const active = s.tabs[s.activeTab];
  return o?.kind === "tabMenu" && !!active && (o.groupId ? active.group === o.groupId : active.id === o.tabId);
}

export function moveTabMenu(s: S.UIState, delta: number): S.UIState {
  const i = S.wrapIndex(tabMenuItems(s), s.overlay?.index ?? 0, delta, (it) => !it.disabled);
  return s.overlay && i !== undefined ? { ...s, overlay: { ...s.overlay, index: i } } : s;
}

/** Runs entry i: the menu closes first, the entry may open a name field or a dialog in its place. */
export function runTabMenu(s: S.UIState, i = s.overlay?.index ?? 0): S.UIState {
  const it = tabMenuItems(s)[i];
  return !it || it.disabled ? s : it.run(S.closeOverlay(s));
}

/** Opens the menu of a tab or group at the pointer. */
export function openTabMenu(s: S.UIState, target: { tabId: string } | { groupId: string }, at: { x: number; y: number }): S.UIState {
  return S.openOverlay(S.closeOverlay(s), { kind: "tabMenu", pane: S.activeTab(s).focused, ...target, at, index: 0 });
}
