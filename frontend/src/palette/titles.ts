/**
 * The command palette's (⌘P) commands: a title per command, the words it is
 * also found by, and where it applies when its keys don't say so. Pure.
 *
 * Row actions take their titles from the row menu (actions/registry.ts), so
 * the palette and ⌘⏎ name them alike. A unit test fails for any command id
 * that is neither titled here nor excluded: a new command shows up in the
 * palette, or is left out on purpose.
 */
import { rowActions } from "../actions/registry";
import { cheatsheetLayout } from "../keys/cheatsheet";
import type { CommandId, FocusContext } from "../keys/keymap";

/** A stage a command continues with once picked (see grammar.ts). */
export type ListStage = "jump" | "clusters" | "tabs" | "panes" | "back" | "forward" | "forwards";

export interface PaletteCommand {
  /** The command id, or `list:<stage>` for an entry that only lists (go to tab…). */
  id: string;
  /** What runs: on its own (⏎ with nothing picked from its list), or before the pick. Unset: a list only. */
  command?: CommandId;
  title: string;
  /** Other words it's found by (kubectl verbs, short forms). */
  verbs?: string[];
  /** The cheat sheet's section: the list groups by it. */
  group: string;
  /** A row action: needs a row (the cursor's, or a typed target). */
  row?: boolean;
  /** Where it applies when it has no default keys to tell (unset: everywhere). */
  when?: FocusContext[];
  /** Picking it lists these next instead of running it. */
  list?: ListStage;
  /** Takes a typed target object (`describe po etcd-0`) instead of the cursor row. */
  target?: boolean;
}

/** Commands left out: keystroke mechanics, the internals of other lists and dialogs, and those a stage covers (go to tab…). */
export const excluded: ReadonlySet<CommandId> = new Set<CommandId>([
  "row.down", "row.up", "row.pageDown", "row.pageUp", "row.first", "row.last",
  "mark.down", "mark.up", "mark.pageDown", "mark.pageUp", "mark.first", "mark.last",
  "confirm.accept", "confirm.cancel",
  "tab.mruNext", "tab.mruPrev", "tab.switcherCommit", "tab.switcherCancel",
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).flatMap((n): CommandId[] => [`tab.goto${n}`, `tab.groupGoto${n}`]),
  "help.find", "help.findNext", "help.findPrev", "help.findClose",
  "term.findNext", "term.findPrev", "term.findClose",
  "logs.findNext", "logs.findPrev", "logs.findClose",
  "logs.lineDown", "logs.lineUp", "logs.pageDown", "logs.pageUp", "logs.top", "logs.bottom", "logs.scrollLeft", "logs.scrollRight",
  "detail.nextHit", "detail.prevHit", "detail.close", "diff.next", "diff.prev",
  "edit.submit", "edit.back", "filter.blur", "logs.blurFilter",
  "relationships.expand", "relationships.collapse",
  "menu.run", "menu.runSplit", "menu.runTab",
  "portforward.stop", "portforward.retry",
  "palette.open",
]);

type Own = Omit<PaletteCommand, "id" | "command" | "group"> & { group?: string };

/** Everything that isn't a row action, by command. */
const own: Partial<Record<CommandId, Own>> = {
  "source.open": { title: "open…", verbs: ["get", "ls", "list", "resource", "namespace", "context"], target: true },
  "cluster.open": { title: "open cluster…", verbs: ["cluster", "shoot", "seed", "garden", "kubeconfig"], list: "clusters" },
  "cluster.otherPlane": { title: "shoot ⇄ control plane", verbs: ["seed", "control plane"] },
  "cluster.favorite": { title: "add the cluster to the favorites…", verbs: ["star", "favorite", "bookmark"] },
  "source.reconnect": { title: "reconnect" },
  "source.connection": { title: "connection details" },
  "source.refresh": { title: "refresh the listing" },
  "config.edit": { title: "settings (config.yaml)", verbs: ["preferences", "config"] },
  "config.editKeys": { title: "key bindings (keybindings.yaml)", verbs: ["shortcuts", "keys"] },
  "config.reload": { title: "reload the config" },
  "view.zoomIn": { title: "font bigger", verbs: ["zoom in"] },
  "view.zoomOut": { title: "font smaller", verbs: ["zoom out"] },
  "view.zoomReset": { title: "font as configured", verbs: ["zoom reset", "actual size"] },
  "update.check": { title: "check for updates", verbs: ["update", "version"] },
  "help.toggle": { title: "keyboard shortcuts", verbs: ["help", "cheat sheet"] },

  "pane.splitDown": { title: "split down", verbs: ["split below"] },
  "pane.splitRight": { title: "split right" },
  "terminal.splitDown": { title: "local terminal below", verbs: ["shell", "terminal"] },
  "terminal.splitRight": { title: "local terminal to the right", verbs: ["shell", "terminal"] },
  "pane.close": { title: "close pane" },
  "pane.toggleMaximize": { title: "maximize pane / show all", verbs: ["zoom pane"] },
  "pane.rename": { title: "name the pane", verbs: ["rename pane"] },
  "pane.focusNext": { title: "next pane" },
  "pane.focusPrev": { title: "previous pane" },
  "pane.focusLeft": { title: "pane to the left" },
  "pane.focusRight": { title: "pane to the right" },
  "pane.focusUp": { title: "pane above" },
  "pane.focusDown": { title: "pane below" },
  "pane.resizeLeft": { title: "move the pane's divider left" },
  "pane.resizeRight": { title: "move the pane's divider right" },
  "pane.resizeUp": { title: "move the pane's divider up" },
  "pane.resizeDown": { title: "move the pane's divider down" },

  "tab.new": { title: "new tab" },
  "tab.newTopLevel": { title: "new tab outside the group" },
  "window.new": { title: "new window" },
  "tab.close": { title: "close tab" },
  "tab.rename": { title: "name the tab", verbs: ["rename tab"] },
  "tab.next": { title: "next tab" },
  "tab.prev": { title: "previous tab" },
  "tab.moveBack": { title: "move the tab back" },
  "tab.moveForward": { title: "move the tab on" },
  "tab.newGroup": { title: "group the tab", verbs: ["new group"] },
  "tab.renameGroup": { title: "name the tab's group", verbs: ["rename group"] },
  "tab.ungroup": { title: "ungroup the tabs" },
  "tab.closeGroup": { title: "close the tab's group" },

  "filter.focus": { title: "search / filter", verbs: ["grep", "find"] },
  "filter.focusFind": { title: "search the full YAML of the rows", verbs: ["find yaml"] },
  "filter.focusLabels": { title: "filter by label selector", verbs: ["labels", "selector"], when: ["table"] },
  "filter.focusCel": { title: "filter by CEL", verbs: ["cel", "where", "expression"], when: ["table"] },
  "filter.toggleHealthy": { title: "hide / show healthy", verbs: ["unhealthy", "problems"] },
  "filter.fromDetail": { title: "filter: the field at the cursor == its value" },
  "filter.fromDetailNot": { title: "filter: the field at the cursor != its value" },
  "view.columns": { title: "columns…", verbs: ["wide", "-o wide", "custom columns"] },
  "view.toggleMetrics": { title: "metrics on / off", verbs: ["top", "cpu", "memory"] },
  "view.toggleAllocation": { title: "requests / limits on / off", verbs: ["allocation", "describe node"] },
  "view.toggleChanges": { title: "CHANGES column on / off: how often each object changed", verbs: ["changes", "updates", "churn"] },
  "history.toggleRecording": { title: "record changes on / off", verbs: ["recording"] },
  "history.discardRecording": { title: "drop the recording", verbs: ["discard recording", "delete recording", "clear history"] },
  "changelog.toggle": { title: "change log: what changed, newest first", verbs: ["changes", "log", "what happened"] },
  "changelog.go": { title: "change log: the table at that moment" },
  "changelog.only": { title: "change log: only this object / all rows" },
  "changelog.close": { title: "close the change log" },
  "mark.toggle": { title: "mark / unmark the row" },
  "mark.all": { title: "mark all rows shown", verbs: ["select all"] },
  "table.copy": { title: "copy", verbs: ["copy selection"] },
  "table.clearSelection": { title: "clear the text selection, then the marks", verbs: ["unmark", "deselect"] },
  "object.menu": { title: "all actions for the row…", verbs: ["row menu", "context menu"] },
  "view.logs": { title: "logs of the pane's pods…", verbs: ["logs all", "tail"] },
  "view.checkAccess": { title: "custom access check…", verbs: ["can-i", "auth can-i"], when: ["table", "detail", "relationships", "rbac", "access"] },
  "history.back": { title: "back", verbs: ["previous view"] },
  "history.forward": { title: "forward", verbs: ["next view"] },
  "portforward.list": { title: "port-forwards…", verbs: ["forwards", "stop port-forward"], list: "forwards" },
  "apply.open": { title: "apply YAML…", verbs: ["apply", "create", "kubectl apply"] },
  "apply.force": { title: "apply: take over others' fields (force) on / off" },

  "relationships.root": { title: "make the relationship the root", when: ["relationships"] },
  "relationships.table": { title: "open the related set as a table", when: ["relationships"] },
  "rbac.tree": { title: "RBAC: relationship tree" },
  "rbac.root": { title: "RBAC: the root's YAML" },
  "rbac.rootSplit": { title: "RBAC: the root's YAML in a split" },
  "rbac.rootTab": { title: "RBAC: the root's YAML in a new tab" },
  "rbac.openTab": { title: "RBAC: the binding in a new tab" },
  "rbac.toggleClusterWide": { title: "RBAC: hide / show cluster-wide grants" },

  "travel.toggle": { title: "time travel: into the past / back to live", verbs: ["history", "past"] },
  "travel.prev": { title: "time travel: previous change" },
  "travel.next": { title: "time travel: next change" },
  "travel.prevRow": { title: "time travel: previous change of the row" },
  "travel.nextRow": { title: "time travel: next change of the row" },
  "travel.back": { title: "time travel: one minute back" },
  "travel.forward": { title: "time travel: one minute forward" },
  "travel.start": { title: "time travel: to the start of the recording" },
  "travel.live": { title: "time travel: back to live" },
  "travel.field": { title: "history of the field at the cursor", verbs: ["when did this change"] },

  "detail.showYaml": { title: "back to YAML" },
  "detail.toggleDiff": { title: "diff on / off" },
  "detail.refresh": { title: "re-run describe" },
  "detail.toggleWrap": { title: "wrap long lines on / off" },
  "detail.toggleFreeze": { title: "freeze / unfreeze live updates" },
  "detail.toggleBlame": { title: "blame on / off: who set each line", verbs: ["managed fields", "field manager"] },
  "detail.decode": { title: "decode the value at the cursor", verbs: ["base64", "jwt", "certificate", "gzip"] },
  "edit.decode": { title: "edit the value at the cursor decoded", verbs: ["base64"] },
  "diff.older": { title: "older version (diff)" },
  "diff.newer": { title: "newer version (diff)" },

  "term.find": { title: "find in the terminal" },
  "term.clear": { title: "clear the terminal", verbs: ["clear scrollback"] },
  "term.selectAll": { title: "select all" },
  "term.toggleTimes": { title: "command times on / off: when each command was run", verbs: ["show timestamps", "timeline"] },

  "logs.focusFilter": { title: "filter the log lines", verbs: ["grep logs"] },
  "logs.toggleTimestamps": { title: "timestamps on / off" },
  "logs.toggleFollow": { title: "follow on / off", verbs: ["tail -f"] },
  "logs.toggleWrap": { title: "wrap log lines on / off" },
  "logs.containers": { title: "pick the log containers" },
  "logs.clear": { title: "clear the log buffer" },
  "logs.find": { title: "find in the logs" },
};

/** kubectl's words for the row actions (the title is the row menu's label). */
const rowVerbs: Partial<Record<CommandId, string[]>> = {
  "detail.open": ["get -o yaml", "yaml", "show"],
  "object.edit": ["edit"],
  "object.describe": ["describe", "desc"],
  "object.events": ["events"],
  "object.rollout": ["rollout history", "revisions"],
  "object.diff": ["diff"],
  "object.copyName": ["copy name", "yank"],
  "object.relationships": ["tree", "relationships"],
  "object.rbac": ["rbac", "permissions", "who can"],
  "object.access": ["can-i", "access"],
  "object.jump": ["jump", "goto", "owner", "owned", "references"],
  "object.exec": ["exec", "shell", "sh"],
  "object.debug": ["debug", "ephemeral container"],
  "object.opsPod": ["node shell", "ops pod", "ssh"],
  "object.portForward": ["port-forward", "pf", "forward"],
  "object.logs": ["logs", "log", "tail"],
  "object.label": ["label"],
  "object.annotate": ["annotate"],
  "object.scale": ["scale", "replicas"],
  "object.restart": ["rollout restart", "restart"],
  "object.cordon": ["cordon", "uncordon"],
  "object.drain": ["drain"],
  "object.delete": ["delete", "rm", "del"],
};

/** A row action's title without a row (the menu's label may depend on it). */
const staticLabel: Partial<Record<CommandId, string>> = {
  "object.diff": "diff last change",
  "object.scale": "scale…",
  "object.cordon": "cordon / uncordon",
  "object.rbac": "RBAC permissions / granted to…",
};

/** Entries that only list (no command of their own), each in a section of the sheet. */
const lists: (Omit<PaletteCommand, "id" | "command"> & { list: ListStage })[] = [
  { title: "go to tab…", verbs: ["switch tab", "tabs"], group: "tabs", list: "tabs" },
  { title: "go to pane…", verbs: ["focus pane", "panes"], group: "panes", list: "panes" },
  { title: "back to…", verbs: ["history back"], group: "object", list: "back" },
  { title: "forward to…", verbs: ["history forward"], group: "object", list: "forward" },
];

/** Row actions that list something once picked. */
const rowLists: Partial<Record<CommandId, ListStage>> = { "object.jump": "jump" };

/** The cheat sheet's section of each command (its unscoped row). */
const sectionOf = new Map<CommandId, string>(cheatsheetLayout.flatMap((s) => s.rows.filter((r) => !r.in).flatMap((r) => r.commands.map((c) => [c, s.title] as const))));

const rowTitle = (label: string | ((r: never) => string), command: CommandId) => staticLabel[command] ?? (typeof label === "string" ? label : command);

function build(): PaletteCommand[] {
  const out: PaletteCommand[] = [];
  const seen = new Set<string>();
  const add = (c: Omit<PaletteCommand, "id"> & { command: CommandId }) => {
    if (seen.has(c.command) || excluded.has(c.command)) return;
    seen.add(c.command);
    out.push({ id: c.command, ...c });
  };
  for (const a of rowActions) {
    const title = rowTitle(a.label, a.command);
    const verbs = rowVerbs[a.command];
    add({ command: a.command, title, verbs, group: sectionOf.get(a.command) ?? "object", row: true, target: true, list: rowLists[a.command] });
    if (a.split) add({ command: a.split, title: `${title.replace(/…$/, "")} in a split`, group: sectionOf.get(a.split) ?? "object", row: true, target: true });
  }
  for (const [command, o] of Object.entries(own) as [CommandId, Own][]) add({ command, ...o, group: o.group ?? sectionOf.get(command) ?? "global" });
  for (const l of lists) out.push({ id: `list:${l.list}`, ...l });
  return out;
}

/** Every command of the palette, in the cheat sheet's section order. */
export const paletteCommands: readonly PaletteCommand[] = (() => {
  const order = cheatsheetLayout.map((s) => s.title);
  return build()
    .map((c, i) => ({ c, i }))
    .sort((a, b) => order.indexOf(a.c.group) - order.indexOf(b.c.group) || a.i - b.i)
    .map(({ c }) => c);
})();

export const paletteCommand = (id: string) => paletteCommands.find((c) => c.id === id);
