/**
 * The cheat sheet (?): every command of the live keymap with its keys, in
 * reading order. Pure, so the layout is a unit test rather than a screenshot.
 *
 * Sections list commands, not keys: the chords come from the merged bindings,
 * so a user's keybindings.yaml shows up here as it is. A unit test fails for
 * any command id that no section mentions.
 */
import { defaultBindings, prettyKey, type Binding, type CommandId, type FocusContext } from "./keymap";

/** One line of the sheet; several commands share a line when they're a pair (next/previous). */
export interface Row {
  label: string;
  commands: CommandId[];
  /** Show the keys as a range ("⌘1–⌘9") instead of listing all of them. */
  range?: boolean;
  /** Only the keys bound in this context; lets a section repeat a command that works there too. */
  in?: FocusContext;
}

export interface Entry {
  label: string;
  /** Pretty chords, deduplicated and in keymap order. */
  keys: string[];
  /** Where the keys work; empty = everywhere. */
  when: FocusContext[];
}

export interface Section {
  title: string;
  entries: Entry[];
}

const row = (label: string, ...commands: CommandId[]): Row => ({ label, commands });

/** A row for a command listed elsewhere, showing its keys in one context only. */
const rowIn = (context: FocusContext, label: string, ...commands: CommandId[]): Row => ({ label, commands, in: context });

const tabJumps = ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n): CommandId => `tab.goto${n}`);
const groupJumps = ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n): CommandId => `tab.groupGoto${n}`);

const sections: { title: string; rows: Row[] }[] = [
  {
    // first: the ways into everything else and the app's own keys, from anywhere
    title: "global",
    rows: [
      row("open a resource, namespace or context in the pane's cluster", "source.open"),
      row("open a cluster: recent, gardenctl, dashboard URL, kubeconfig file", "cluster.open"),
      row("switch the pane between a Gardener shoot and its control plane", "cluster.otherPlane"),
      row("star the cluster: nickname, namespace, resource (a pane's; in ⌘⇧O the highlighted one; on a favorite: edit it)", "cluster.favorite"),
      row("reconnect the pane's context (fresh connection and lists)", "source.reconnect"),
      row("connection details and transferred data", "source.connection"),
      row("list everything in a namespace again (open it as resource all)", "source.refresh"),
      row("edit the settings (config.yaml), the reference beside them", "config.edit"),
      row("edit the key bindings (keybindings.yaml), every default beside them", "config.editKeys"),
      row("reload the config", "config.reload"),
      row("font bigger / smaller / as configured, everywhere until kubewing quits", "view.zoomIn", "view.zoomOut", "view.zoomReset"),
      row("check for updates (unbound: the app menu has it)", "update.check"),
      row("command palette: every command by name, its target, jump entry … completed", "palette.open"),
      row("this cheat sheet", "help.toggle"),
      row("find in this cheat sheet", "help.find"),
      row("next / previous match", "help.findNext", "help.findPrev"),
      row("close find", "help.findClose"),
      row("run the prepared action", "confirm.accept"),
      row("cancel the prepared action", "confirm.cancel"),
    ],
  },
  {
    title: "panes",
    rows: [
      row("split down", "pane.splitDown"),
      row("split right", "pane.splitRight"),
      row("local terminal on the pane's context and namespace, below / to the right", "terminal.splitDown", "terminal.splitRight"),
      row("close pane", "pane.close"),
      row("maximize pane / show all again", "pane.toggleMaximize"),
      row("name the pane (also double-click its header; empty = none)", "pane.rename"),
      row("next / previous pane", "pane.focusNext", "pane.focusPrev"),
      row("pane left / right", "pane.focusLeft", "pane.focusRight"),
      row("pane above / below", "pane.focusUp", "pane.focusDown"),
      row("move the pane's divider left / right (at the tab's edge: the other one)", "pane.resizeLeft", "pane.resizeRight"),
      row("move the pane's divider up / down", "pane.resizeUp", "pane.resizeDown"),
    ],
  },
  {
    title: "tabs",
    rows: [
      row("new tab (in the tab's group, if it's in one)", "tab.new"),
      row("new tab outside the group (outside one: the tab becomes a group, the new tab in it)", "tab.newTopLevel"),
      row("new window, its tab showing what the pane shows", "window.new"),
      row("close tab", "tab.close"),
      row("name the tab (also double-click it; empty = none)", "tab.rename"),
      row("next / previous tab", "tab.next", "tab.prev"),
      { label: "go to tab or group 1–9 (9 = last; a group shows the tab used last)", commands: tabJumps, range: true },
      { label: "go to tab 1–9 of the tab's group (9 = last)", commands: groupJumps, range: true },
      row("move the tab back / on (at a group's edge: out of it, or into it)", "tab.moveBack", "tab.moveForward"),
      row("group the tab (a new group; its name field opens)", "tab.newGroup"),
      row("name the tab's group (also double-click the group; empty = none)", "tab.renameGroup"),
      row("ungroup: the tabs stay, without their group (unbound: the menu bar)", "tab.ungroup"),
      row("close the tab's group with all its tabs", "tab.closeGroup"),
      row("switch tabs in MRU order", "tab.mruNext", "tab.mruPrev"),
      row("take the highlighted tab", "tab.switcherCommit"),
      row("cancel the switch", "tab.switcherCancel"),
    ],
  },
  {
    title: "table",
    rows: [
      row("search / filter (⇧⇥ to the mode chip: grep, full YAML, labels, CEL; ⇥ to + adds a field)", "filter.focus"),
      row("search the full YAML of the rows (keys and values, grep syntax)", "filter.focusFind"),
      row("filter by label selector (unbound: the mode chip, or the menu bar)", "filter.focusLabels"),
      row("filter by CEL expression (unbound: the mode chip, or the menu bar)", "filter.focusCel"),
      row("hide / show healthy pods and workloads", "filter.toggleHealthy"),
      row("columns: -o wide, custom ones (also right-click the header)", "view.columns"),
      row("metrics on / off: CPU and memory; node-exporter load averages on nodes", "view.toggleMetrics"),
      row("requests / limits of the pods on each node on / off (kubectl describe node)", "view.toggleAllocation"),
      row("CHANGES column on / off, while recording: how often each object changed, and when (starts recording)", "view.toggleChanges"),
      row("record changes on / off (what was recorded is kept until it's switched on again)", "history.toggleRecording"),
      row("drop the recording (also ✕ in the status line, once stopped)", "history.discardRecording"),
      row("leave the filter bar (the field's previous value comes back)", "filter.blur"),
      row("next / previous row", "row.down", "row.up"),
      row("page down / up", "row.pageDown", "row.pageUp"),
      row("first / last row", "row.first", "row.last"),
      row("mark / unmark the row (also ⌘-click)", "mark.toggle"),
      row("mark from the anchor down / up (also ⇧-click)", "mark.down", "mark.up"),
      row("mark a page down / up", "mark.pageDown", "mark.pageUp"),
      row("mark to the first / last row", "mark.first", "mark.last"),
      row("mark all rows shown", "mark.all"),
    ],
  },
  {
    title: "object",
    rows: [
      row("view YAML (in place: esc back to the table)", "detail.open"),
      row("view YAML in a split to the right (to compare; esc closes it)", "detail.openSplit"),
      row("diff last change", "object.diff"),
      row("copy the text selected in a cell, else the name", "table.copy"),
      row("clear the cell's text selection, then the marks", "table.clearSelection"),
      row("copy name (unbound by default: ⌘C without a selection, or the row menu)", "object.copyName"),
      row("copy cell(s)… (right-click: the cell clicked)", "object.copyCell"),
      row("describe", "object.describe"),
      row("describe in a split to the right", "object.describeSplit"),
      row("edit YAML", "object.edit"),
      row("edit YAML in a split to the right", "object.editSplit"),
      row("logs of the row's pods… (⌥ for the whole pane)", "object.logs", "view.logs"),
      row("exec shell", "object.exec"),
      row("debug container…", "object.debug"),
      row("node shell… (the row's node, or any)", "object.opsPod"),
      row("port-forward…", "object.portForward"),
      row("label… / annotate… (key=value sets, key- removes)", "object.label", "object.annotate"),
      row("scale…", "object.scale"),
      row("rollout restart…", "object.restart"),
      row("cordon / uncordon a node (unbound by default: the row menu)", "object.cordon"),
      row("drain a node… (unbound by default: the row menu)", "object.drain"),
      row("delete…", "object.delete"),
      row("all actions for the row", "object.menu"),
      row("run the highlighted action", "menu.run"),
      row("jump to cluster / namespace / owner / owned", "object.jump"),
      row("relationship tree… / in split", "object.relationships", "object.relationshipsSplit"),
      row("RBAC permissions / granted to… / in split", "object.rbac", "object.rbacSplit"),
      row("check current connection’s access / in split", "object.access", "object.accessSplit"),
      row("custom access check (also without a selected row)", "view.checkAccess"),
      row("RBAC: open the selected binding in a new tab (also ⌘-click a link)", "rbac.openTab"),
      row("RBAC: root YAML / in split / in new tab", "rbac.root", "rbac.rootSplit", "rbac.rootTab"),
      row("RBAC: relationship tree", "rbac.tree"),
      row("RBAC: hide / show cluster-wide grants", "rbac.toggleClusterWide"),
      row("expand / collapse relationship", "relationships.expand", "relationships.collapse"),
      rowIn("relationships", "grep loaded relationships", "filter.focus"),
      row("make relationship root", "relationships.root"),
      row("open related set as table", "relationships.table"),
      row("events of the row (⌘← back)", "object.events"),
      row("events of the row in a split to the right", "object.eventsSplit"),
      row("rollout history of the row's deployment, stateful set or daemon set (row menu; ⌘← back)", "object.rollout"),
      row("rollout history in a split to the right (row menu: ⇧⏎ or ⇧-click on its entry)", "object.rolloutSplit"),
      row("jump (or open a ⌘⇧O cluster) into a split below", "menu.runSplit"),
      row("jump (or open a ⌘⇧O cluster) into a new tab", "menu.runTab"),
      row("back / forward (jumps, ⌘O)", "history.back", "history.forward"),
    ],
  },
  {
    title: "time-travel",
    rows: [
      row("into the past / back to live (starts recording)", "travel.toggle"),
      row("previous / next change of the pane's rows", "travel.prev", "travel.next"),
      row("previous / next change of the selected row", "travel.prevRow", "travel.nextRow"),
      row("one minute back / forward", "travel.back", "travel.forward"),
      row("to the start of the recording", "travel.start"),
      row("back to live", "travel.live"),
      row("history of the field under the cursor (YAML)", "travel.field"),
    ],
  },
  {
    title: "change log",
    rows: [
      row("the table's change log in a pane below (starts recording); open: there and back", "changelog.toggle"),
      rowIn("changelog", "next / previous change", "row.down", "row.up"),
      row("the table at the moment of the change, its row selected", "changelog.go"),
      row("only the changes of this object / of all rows", "changelog.only"),
      row("close the change log", "changelog.close"),
    ],
  },
  {
    title: "detail view",
    rows: [
      row("back to YAML", "detail.showYaml"),
      row("toggle diff", "detail.toggleDiff"),
      row("re-run describe", "detail.refresh"),
      rowIn("detail", "edit YAML", "object.edit"),
      rowIn("detail", "jump: what the field at the cursor refers to, then namespace / owner / owned (⌘-click a marked value: straight there; ⌘-click a URL: opens it in the browser)", "object.jump"),
      rowIn("detail", "events of the object", "object.events"),
      rowIn("detail", "events of the object in a split to the right", "object.eventsSplit"),
      rowIn("detail", "wrap long lines on / off, in the editor too", "detail.toggleWrap"),
      row("freeze / unfreeze live YAML and diff updates", "detail.toggleFreeze"),
      row("blame on / off: who set each line (its field manager), beside the YAML; also in the editor", "detail.toggleBlame"),
      row("next / previous change (diff)", "diff.next", "diff.prev"),
      row("older / newer version (diff)", "diff.older", "diff.newer"),
      row("filter: field under cursor == / != its value", "filter.fromDetail", "filter.fromDetailNot"),
      row("next / previous hit of the full-YAML search", "detail.nextHit", "detail.prevHit"),
      row("decode the value under the cursor (base64, brotli, gzip, JWT, certificate…); in it: deeper", "detail.decode"),
      row("up a decoded level; at the top back to the table, or close the split", "detail.close"),
    ],
  },
  {
    title: "edit",
    rows: [
      row("preview the change (server dry run), then apply", "edit.submit"),
      row("back to editing / close; in a decoded value: encode it back, up a level", "edit.back"),
      row("edit the value at the cursor decoded (base64, brotli, gzip …); in it: deeper", "edit.decode"),
      rowIn("edit", "wrap long lines on / off, in the YAML view too", "detail.toggleWrap"),
      rowIn("edit", "jump from the field at the cursor (into a split to the right; ⌘-click a marked value too)", "object.jump"),
    ],
  },
  {
    title: "apply",
    rows: [
      row("apply YAML (paste, type or open files) to the pane's cluster, in an editor to the right", "apply.open"),
      rowIn("editpreview", "in the preview: take over fields other field managers own (force), or no longer", "apply.force"),
    ],
  },
  {
    title: "terminal",
    rows: [
      row("find", "term.find"),
      row("next / previous match", "term.findNext", "term.findPrev"),
      row("close find", "term.findClose"),
      row("clear the scrollback and the screen above the prompt", "term.clear"),
      row("select all (copied with copy on select)", "term.selectAll"),
      row("show when commands were run on / off", "term.toggleTimes"),
    ],
  },
  {
    title: "logs",
    rows: [
      row("scroll down / up a line", "logs.lineDown", "logs.lineUp"),
      row("page down / up", "logs.pageDown", "logs.pageUp"),
      row("first / latest line", "logs.top", "logs.bottom"),
      row("scroll left / right (long lines not wrapped)", "logs.scrollLeft", "logs.scrollRight"),
      row("filter the lines (fzf-like; !x excludes, ^x / x$ anchor, a | b either)", "logs.focusFilter"),
      row("leave the filter", "logs.blurFilter"),
      row("timestamps on / off", "logs.toggleTimestamps"),
      row("follow on / off", "logs.toggleFollow"),
      row("wrap long lines on / off", "logs.toggleWrap"),
      row("pick the containers", "logs.containers"),
      row("clear the buffer", "logs.clear"),
      rowIn("logs", "select all (copied with copy on select)", "term.selectAll"),
      row("find", "logs.find"),
      row("next / previous match", "logs.findNext", "logs.findPrev"),
      row("close find", "logs.findClose"),
    ],
  },
  {
    title: "port-forwards",
    rows: [
      row("list port-forwards", "portforward.list"),
      row("stop the highlighted one", "portforward.stop"),
      row("reconnect the highlighted one", "portforward.retry"),
    ],
  },
];

/** The sheet's sections and rows as laid out (the keybindings reference follows them). */
export const cheatsheetLayout: readonly { title: string; rows: readonly Row[] }[] = sections;

/** Every command the sheet shows; used by the completeness test. */
export const listedCommands: readonly CommandId[] = sections.flatMap((s) => s.rows.flatMap((r) => r.commands));

/** The commands of the unscoped rows, which must each appear once. */
export const primaryCommands: readonly CommandId[] = sections.flatMap((s) => s.rows.filter((r) => !r.in).flatMap((r) => r.commands));

/** The sheet for a keymap. Unbound commands and empty sections are left out. Pure. */
export function cheatsheet(bindings: Binding[] = defaultBindings): Section[] {
  return sections
    .map((s) => ({ title: s.title, entries: s.rows.map((r) => entry(r, bindings)).filter((e): e is Entry => !!e) }))
    .filter((s) => s.entries.length > 0);
}

function entry(r: Row, bindings: Binding[]): Entry | undefined {
  const keys: string[] = [];
  const when = new Set<FocusContext>();
  let global = false;
  for (const b of bindings) {
    if (!r.commands.includes(b.command)) continue;
    if (r.in && b.when?.length && !b.when.includes(r.in)) continue;
    const k = prettyKey(b.key);
    if (!keys.includes(k)) keys.push(k);
    if (b.when?.length) b.when.forEach((w) => when.add(w));
    else global = true;
  }
  if (!keys.length) return undefined;
  // ⌘1–⌘9: the nine tab jumps are one line, and only its ends are worth printing
  const shown = r.range && keys.length > 2 ? [`${keys[0]}–${keys[keys.length - 1]}`] : keys;
  return { label: r.label, keys: shown, when: global ? [] : r.in ? [r.in] : [...when] };
}
