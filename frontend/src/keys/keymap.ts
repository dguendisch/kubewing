/**
 * Keymap resolution: (key chord, focus context) → command id. Pure.
 *
 * Every key path (JS keydown, native menu accelerator) resolves through
 * resolve() into the single command dispatcher (src/commands.ts).
 */
export const focusContexts = ["table", "relationships", "rbac", "rbacnamespace", "access", "accessform", "filter", "detail", "palette", "dialog", "switcher", "confirm", "terminal", "ended", "termfind", "logs", "logsfilter", "logsfind", "forwards", "menu", "help", "helpfind", "edit", "editpreview", "travel", "changelog"] as const;
export type FocusContext = (typeof focusContexts)[number];

export type CommandId =
  | "pane.splitRight"
  | "pane.splitDown"
  | "pane.close"
  | "pane.focusNext"
  | "pane.focusPrev"
  | "pane.focusLeft"
  | "pane.focusRight"
  | "pane.focusUp"
  | "pane.focusDown"
  | "pane.resizeLeft"
  | "pane.resizeRight"
  | "pane.resizeUp"
  | "pane.resizeDown"
  | "pane.toggleMaximize"
  | "pane.rename"
  | "tab.new"
  | "tab.newTopLevel"
  | "tab.rename"
  | "tab.close"
  | "tab.next"
  | "tab.prev"
  | `tab.goto${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | `tab.groupGoto${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "tab.mruNext"
  | "tab.mruPrev"
  | "tab.switcherCommit"
  | "tab.switcherCancel"
  | "tab.newGroup"
  | "tab.renameGroup"
  | "tab.ungroup"
  | "tab.closeGroup"
  | "tab.moveBack"
  | "tab.moveForward"
  | "window.new"
  | "filter.focus"
  | "filter.focusFind"
  | "filter.focusLabels"
  | "filter.focusCel"
  | "filter.toggleHealthy"
  | "filter.blur"
  | "filter.fromDetail"
  | "filter.fromDetailNot"
  | "detail.nextHit"
  | "detail.prevHit"
  | "row.down"
  | "mark.toggle"
  | "mark.down"
  | "mark.up"
  | "mark.pageDown"
  | "mark.pageUp"
  | "mark.first"
  | "mark.last"
  | "mark.all"
  | "row.up"
  | "row.pageDown"
  | "row.pageUp"
  | "row.first"
  | "row.last"
  | "detail.open"
  | "detail.openSplit"
  | "detail.close"
  | "detail.toggleDiff"
  | "detail.showYaml"
  | "detail.refresh"
  | "detail.toggleWrap"
  | "detail.toggleFreeze"
  | "detail.toggleBlame"
  | "detail.decode"
  | "edit.decode"
  | "diff.next"
  | "diff.prev"
  | "diff.older"
  | "diff.newer"
  | "source.open"
  | "cluster.open"
  | "cluster.otherPlane"
  | "cluster.favorite"
  | "config.reload"
  | "config.edit"
  | "config.editKeys"
  | "source.reconnect"
  | "source.connection"
  | "source.refresh"
  | "object.delete"
  | "object.diff"
  | "object.copyName"
  | "table.copy"
  | "table.clearSelection"
  | "object.copyCell"
  | "object.menu"
  | "object.jump"
  | "object.relationships"
  | "object.relationshipsSplit"
  | "object.rbac"
  | "object.rbacSplit"
  | "object.access"
  | "object.accessSplit"
  | "view.checkAccess"
  | "relationships.expand"
  | "relationships.collapse"
  | "relationships.root"
  | "relationships.table"
  | "rbac.tree"
  | "rbac.root"
  | "rbac.rootSplit"
  | "rbac.rootTab"
  | "rbac.openTab"
  | "rbac.toggleClusterWide"
  | "object.events"
  | "object.eventsSplit"
  | "object.rollout"
  | "object.rolloutSplit"
  | "menu.run"
  | "menu.runSplit"
  | "menu.runTab"
  | "history.back"
  | "history.forward"
  | "object.describe"
  | "object.describeSplit"
  | "object.exec"
  | "object.edit"
  | "object.editSplit"
  | "object.debug"
  | "object.opsPod"
  | "terminal.splitDown"
  | "terminal.splitRight"
  | "object.portForward"
  | "object.label"
  | "object.annotate"
  | "object.scale"
  | "object.restart"
  | "object.cordon"
  | "object.drain"
  | "object.logs"
  | "view.logs"
  | "logs.focusFilter"
  | "logs.blurFilter"
  | "logs.toggleTimestamps"
  | "logs.toggleFollow"
  | "logs.toggleWrap"
  | "logs.containers"
  | "logs.clear"
  | "logs.find"
  | "logs.findNext"
  | "logs.findPrev"
  | "logs.findClose"
  | "logs.lineDown"
  | "logs.lineUp"
  | "logs.pageDown"
  | "logs.pageUp"
  | "logs.top"
  | "logs.bottom"
  | "logs.scrollLeft"
  | "logs.scrollRight"
  | "portforward.list"
  | "portforward.stop"
  | "portforward.retry"
  | "confirm.accept"
  | "confirm.cancel"
  | "help.toggle"
  | "palette.open"
  | "help.find"
  | "help.findNext"
  | "help.findPrev"
  | "help.findClose"
  | "update.check"
  | "edit.submit"
  | "edit.back"
  | "apply.open"
  | "apply.force"
  | "term.find"
  | "term.findNext"
  | "term.findPrev"
  | "term.findClose"
  | "term.clear"
  | "term.selectAll"
  | "term.toggleTimes"
  | "view.columns"
  | "view.toggleMetrics"
  | "view.toggleAllocation"
  | "view.toggleChanges"
  | "view.zoomIn"
  | "view.zoomOut"
  | "view.zoomReset"
  | "history.toggleRecording"
  | "history.discardRecording"
  | "changelog.toggle"
  | "changelog.go"
  | "changelog.only"
  | "changelog.close"
  | "travel.toggle"
  | "travel.prev"
  | "travel.next"
  | "travel.prevRow"
  | "travel.nextRow"
  | "travel.back"
  | "travel.forward"
  | "travel.start"
  | "travel.live"
  | "travel.field";

/** Every command id, for validating user keybindings. */
export const commandIds: readonly CommandId[] = [
  "pane.splitRight", "pane.splitDown", "pane.close", "pane.focusNext", "pane.focusPrev",
  "pane.focusLeft", "pane.focusRight", "pane.focusUp", "pane.focusDown",
  "pane.resizeLeft", "pane.resizeRight", "pane.resizeUp", "pane.resizeDown", "pane.toggleMaximize", "pane.rename",
  "tab.new", "tab.newTopLevel", "tab.rename", "tab.close", "tab.next", "tab.prev",
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => `tab.goto${n}` as const),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => `tab.groupGoto${n}` as const),
  "tab.mruNext", "tab.mruPrev", "tab.switcherCommit", "tab.switcherCancel",
  "tab.newGroup", "tab.renameGroup", "tab.ungroup", "tab.closeGroup", "tab.moveBack", "tab.moveForward", "window.new",
  "filter.focus", "filter.focusFind", "filter.focusLabels", "filter.focusCel", "filter.toggleHealthy", "filter.blur", "filter.fromDetail", "filter.fromDetailNot",
  "row.down", "row.up", "row.pageDown", "row.pageUp", "row.first", "row.last",
  "mark.toggle", "mark.down", "mark.up", "mark.pageDown", "mark.pageUp", "mark.first", "mark.last", "mark.all",
  "detail.open", "detail.openSplit", "detail.close", "detail.toggleDiff", "detail.showYaml", "detail.refresh", "detail.toggleWrap", "detail.toggleFreeze", "detail.toggleBlame", "detail.decode", "detail.nextHit", "detail.prevHit", "diff.next", "diff.prev", "diff.older", "diff.newer",
  "source.open", "cluster.open", "cluster.otherPlane", "cluster.favorite", "config.reload", "config.edit", "config.editKeys", "source.reconnect", "source.connection", "source.refresh",
  "object.delete", "object.diff", "object.copyName", "table.copy", "table.clearSelection", "object.copyCell", "object.menu", "object.jump", "object.relationships", "object.relationshipsSplit", "object.rbac", "object.rbacSplit", "object.access", "object.accessSplit", "view.checkAccess", "relationships.expand", "relationships.collapse", "relationships.root", "relationships.table", "object.events", "object.eventsSplit", "object.rollout", "object.rolloutSplit", "menu.run", "menu.runSplit", "menu.runTab", "history.back", "history.forward", "object.describe", "object.describeSplit", "object.exec", "object.edit", "object.editSplit", "object.debug", "object.opsPod", "terminal.splitDown", "terminal.splitRight", "object.portForward", "object.label", "object.annotate", "object.scale", "object.restart", "object.cordon", "object.drain", "object.logs", "view.logs",
  "rbac.tree", "rbac.root", "rbac.rootSplit", "rbac.rootTab", "rbac.openTab", "rbac.toggleClusterWide",
  "logs.focusFilter", "logs.blurFilter", "logs.toggleTimestamps", "logs.toggleFollow", "logs.toggleWrap", "logs.containers", "logs.clear", "logs.find", "logs.findNext", "logs.findPrev", "logs.findClose",
  "logs.lineDown", "logs.lineUp", "logs.pageDown", "logs.pageUp", "logs.top", "logs.bottom", "logs.scrollLeft", "logs.scrollRight",
  "portforward.list", "portforward.stop", "portforward.retry", "confirm.accept", "confirm.cancel", "help.toggle", "palette.open", "help.find", "help.findNext", "help.findPrev", "help.findClose", "update.check", "edit.submit", "edit.back", "edit.decode", "apply.open", "apply.force",
  "term.find", "term.findNext", "term.findPrev", "term.findClose", "term.clear", "term.selectAll", "term.toggleTimes",
  "view.columns", "view.toggleMetrics", "view.toggleAllocation", "view.toggleChanges", "view.zoomIn", "view.zoomOut", "view.zoomReset", "history.toggleRecording", "history.discardRecording",
  "changelog.toggle", "changelog.go", "changelog.only", "changelog.close",
  "travel.toggle", "travel.prev", "travel.next", "travel.prevRow", "travel.nextRow", "travel.back", "travel.forward", "travel.start", "travel.live", "travel.field",
];

export interface Binding {
  key: string; // canonical chord, e.g. "Meta+Shift+D"
  command: CommandId;
  /** Contexts the binding is active in; empty = global. */
  when?: FocusContext[];
}

export const defaultBindings: Binding[] = [
  { key: "ArrowRight", command: "relationships.expand", when: ["relationships"] },
  { key: "ArrowLeft", command: "relationships.collapse", when: ["relationships"] },
  { key: "Enter", command: "detail.open", when: ["relationships", "rbac"] },
  { key: "Shift+Enter", command: "detail.openSplit", when: ["relationships", "rbac"] },
  { key: "ArrowDown", command: "row.down", when: ["relationships", "rbac", "access"] },
  { key: "J", command: "row.down", when: ["relationships", "rbac", "access"] },
  { key: "ArrowUp", command: "row.up", when: ["relationships", "rbac", "access"] },
  { key: "K", command: "row.up", when: ["relationships", "rbac", "access"] },
  { key: "Home", command: "row.first", when: ["relationships", "rbac", "access"] },
  { key: "End", command: "row.last", when: ["relationships", "rbac", "access"] },
  { key: "Escape", command: "detail.close", when: ["relationships", "rbac", "access"] },
  { key: "Meta+J", command: "object.jump", when: ["relationships", "rbac"] },
  { key: "Meta+Enter", command: "object.menu", when: ["relationships"] },
  { key: "V", command: "object.events", when: ["relationships"] },
  { key: "Meta+ArrowLeft", command: "history.back", when: ["relationships", "rbac", "access"] },
  { key: "Meta+ArrowRight", command: "history.forward", when: ["relationships", "rbac", "access"] },
  { key: "Meta+R", command: "source.refresh", when: ["relationships", "rbac", "access", "accessform"] },

  { key: "T", command: "rbac.tree", when: ["rbac"] },
  { key: "H", command: "rbac.toggleClusterWide", when: ["rbac"] },
  { key: "Y", command: "rbac.root", when: ["rbac"] },
  { key: "Shift+Y", command: "rbac.rootSplit", when: ["rbac"] },
  { key: "Meta+Y", command: "rbac.rootTab", when: ["rbac"] },
  { key: "Meta+Enter", command: "rbac.openTab", when: ["rbac"] },

  // deliberately swapped vs. iTerm: ⌘D stacks, ⌘⇧D goes side by side
  { key: "Meta+D", command: "pane.splitDown" },
  { key: "Meta+Shift+D", command: "pane.splitRight" },
  // not global: ⌃D is forward-delete in text fields, and the shell's EOF in a terminal
  // (once the shell has ended, "ended", there is no shell left to want it)
  { key: "Ctrl+D", command: "pane.close", when: ["table", "detail", "menu", "help", "ended", "logs"] },
  // the same in every pane kind, and the escape hatch from a shell that ignores ⌃D
  { key: "Ctrl+Shift+D", command: "pane.close", when: ["table", "detail", "menu", "help", "ended", "terminal", "logs"] },
  { key: "Meta+]", command: "pane.focusNext" },
  { key: "Meta+[", command: "pane.focusPrev" },
  { key: "Alt+Meta+ArrowLeft", command: "pane.focusLeft" },
  { key: "Alt+Meta+ArrowRight", command: "pane.focusRight" },
  { key: "Alt+Meta+ArrowUp", command: "pane.focusUp" },
  { key: "Alt+Meta+ArrowDown", command: "pane.focusDown" },
  // as in iTerm: the focused pane's divider moves in the arrow's direction
  { key: "Ctrl+Meta+ArrowLeft", command: "pane.resizeLeft" },
  { key: "Ctrl+Meta+ArrowRight", command: "pane.resizeRight" },
  { key: "Ctrl+Meta+ArrowUp", command: "pane.resizeUp" },
  { key: "Ctrl+Meta+ArrowDown", command: "pane.resizeDown" },
  // iTerm's "maximize active pane"; global, so it works from a shell and the YAML editor too
  { key: "Meta+Shift+Enter", command: "pane.toggleMaximize" },
  // iTerm's "Edit Tab Title" (⌘⇧I) and "Edit Session" (⌘I) name tabs and panes; a double-click does too.
  // Global, so a shell's pane can be named as well
  { key: "Meta+I", command: "pane.rename" },
  { key: "Meta+Shift+I", command: "tab.rename" },
  { key: "Meta+T", command: "tab.new" },
  // ⌘T opens a tab in the current tab's group; this one outside any
  { key: "Alt+Meta+T", command: "tab.newTopLevel" },
  // as ⌘T, in a window of its own
  { key: "Meta+N", command: "window.new" },
  // more than one pane in the tab: the dispatcher asks first
  { key: "Meta+W", command: "tab.close" },
  // the macOS tab keys (Safari, Terminal, iTerm); ⌘←/⌘→ are the jump history
  { key: "Meta+Shift+]", command: "tab.next" },
  { key: "Meta+Shift+[", command: "tab.prev" },
  // ⌘1–⌘8 go to that tab, ⌘9 to the last one (browser/iTerm convention)
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n): Binding => ({ key: `Meta+${n}`, command: `tab.goto${n}` })),
  // MRU switching; releasing Ctrl commits (handled on keyup in useKeys)
  { key: "Ctrl+Tab", command: "tab.mruNext" },
  { key: "Ctrl+Shift+Tab", command: "tab.mruPrev" },
  // ⌃ is usually still held while browsing the switcher
  { key: "Escape", command: "tab.switcherCancel", when: ["switcher"] },
  { key: "Ctrl+Escape", command: "tab.switcherCancel", when: ["switcher"] },
  { key: "Enter", command: "tab.switcherCommit", when: ["switcher"] },
  { key: "Ctrl+Enter", command: "tab.switcherCommit", when: ["switcher"] },
  // tab groups (ungroup: the menu bar)
  { key: "Alt+Meta+G", command: "tab.newGroup" },
  // next to ⌘I (the pane's name) and ⌘⇧I (the tab's); also a double-click on the group
  { key: "Alt+Meta+I", command: "tab.renameGroup" },
  { key: "Alt+Meta+W", command: "tab.closeGroup" },
  // ⌥⌘1–⌥⌘8 go to that tab of the tab's group, ⌥⌘9 to its last; plain ⌥ digits type characters ([ ] | { } on German layouts)
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n): Binding => ({ key: `Alt+Meta+${n}`, command: `tab.groupGoto${n}` })),
  // moving the tab, into and out of groups at their edges (as Chrome's keys do)
  { key: "Alt+Meta+[", command: "tab.moveBack" },
  { key: "Alt+Meta+]", command: "tab.moveForward" },
  { key: "Meta+O", command: "source.open" },
  // every command by name, with its arguments completed; from everywhere but the form dialogs (the logs
  // dialog's ⌘P is "previous") and the modal YAML editors; in the palette it closes it
  // (Meta+P stays in suppressedDefaults: the webview's print must never fire)
  { key: "Meta+P", command: "palette.open", when: focusContexts.filter((c) => c !== "dialog" && c !== "edit" && c !== "editpreview") },
  // a layer above ⌘O: a cluster from recent ones, gardenctl, a dashboard URL (⌘P stays suppressed: the webview's print)
  { key: "Meta+Shift+O", command: "cluster.open" },
  // the focused pane from a shoot to its control plane (the seed, in the shoot's namespace) and back;
  // in ⌘O too (only there of the dialogs): a cluster just opened has it open over it
  { key: "Alt+Meta+O", command: "cluster.otherPlane", when: ["table", "detail", "dialog"] },
  // star the pane's cluster (then name it in ⌘⇧O); in ⌘⇧O the highlighted line, on a favorite its nickname.
  // Not global: ⌘B is the editor's blame
  { key: "Meta+B", command: "cluster.favorite", when: ["table", "detail", "dialog"] },
  { key: "Meta+Shift+,", command: "config.reload" },
  // the macOS settings key: config.yaml in an editor, the reference beside it
  { key: "Meta+,", command: "config.edit" },
  // its sibling in the app menu's Settings: keybindings.yaml, every default binding beside it
  { key: "Alt+Meta+,", command: "config.editKeys" },
  // the font of every pane and tab, for the session (font.size stays as configured); ⌘+ is ⌘⇧= on most layouts
  { key: "Meta+=", command: "view.zoomIn" },
  { key: "Meta+Shift+=", command: "view.zoomIn" },
  { key: "Meta+-", command: "view.zoomOut" },
  { key: "Meta+0", command: "view.zoomReset" },
  // the focused pane's context: a fresh connection and fresh lists (after the network was down, a stuck watch);
  // global, as the browser's hard reload (and ⌘R is the webview's, suppressed)
  { key: "Meta+Shift+R", command: "source.reconnect" },
  { key: "Ctrl+Shift+?", command: "source.connection" },
  // a listing (everything in a namespace) lists again: it isn't watched; what changed since is marked
  { key: "Meta+R", command: "source.refresh", when: ["table", "detail"] },
  // / opens the filter bar; its mode chip reaches the other modes (filter.focusLabels / filter.focusCel: unbound, in the menu bar)
  { key: "/", command: "filter.focus", when: ["table", "relationships", "rbac"] },
  // grep over the whole objects (their YAML): its filter bar field, added when missing
  { key: "Alt+/", command: "filter.focusFind", when: ["table", "filter"] },
  { key: "H", command: "filter.toggleHealthy", when: ["table"] },
  // as in kubectl get -o wide
  { key: "O", command: "view.columns", when: ["table"] },
  // kubectl top: CPU/memory columns of pods and nodes (for the type, like -o wide)
  { key: "M", command: "view.toggleMetrics", when: ["table"] },
  // kubectl describe node's allocated resources: requests/limits of each node's pods (lists all pods first)
  { key: "Shift+M", command: "view.toggleAllocation", when: ["table"] },
  // the CHANGES column: how often each object changed (starts recording)
  { key: "C", command: "view.toggleChanges", when: ["table"] },
  // record changes for the source (off by default: it costs per event)
  { key: "Shift+R", command: "history.toggleRecording", when: ["table", "changelog"] },
  { key: "Ctrl+Shift+R", command: "history.discardRecording", when: ["table", "changelog"] },
  // the table's change log, a pane of its own: what changed, newest first; ⏎ takes the table there. Open, ⇧C goes there and back
  { key: "Shift+C", command: "changelog.toggle", when: ["table", "changelog"] },
  { key: "Enter", command: "changelog.go", when: ["changelog"] },
  { key: "O", command: "changelog.only", when: ["changelog"] },
  { key: "Escape", command: "changelog.close", when: ["changelog"] },
  // time-travel: t in the table; while in the past ("travel": the table keys still apply) the arrows move in time
  { key: "T", command: "travel.toggle", when: ["table", "travel", "changelog"] },
  { key: "ArrowLeft", command: "travel.prev", when: ["travel"] },
  { key: "ArrowRight", command: "travel.next", when: ["travel"] },
  // ⌥: only the selected row's changes
  { key: "Alt+ArrowLeft", command: "travel.prevRow", when: ["travel"] },
  { key: "Alt+ArrowRight", command: "travel.nextRow", when: ["travel"] },
  { key: "Shift+ArrowLeft", command: "travel.back", when: ["travel"] },
  { key: "Shift+ArrowRight", command: "travel.forward", when: ["travel"] },
  { key: "Home", command: "travel.start", when: ["travel"] },
  { key: "End", command: "travel.live", when: ["travel"] },
  { key: "Escape", command: "travel.live", when: ["travel"] },
  // in the YAML: the history of the field under the cursor
  { key: "Shift+H", command: "travel.field", when: ["detail"] },
  // in the detail view ⌘F is Monaco's find
  { key: "Meta+F", command: "filter.focus", when: ["table", "relationships", "rbac", "filter", "rbacnamespace"] },
  { key: "Escape", command: "filter.blur", when: ["filter", "rbacnamespace", "accessform"] },
  // in an object view: a decoded level up; at the top, back to the table (or a split closes)
  { key: "Escape", command: "detail.close", when: ["detail"] },
  { key: "J", command: "row.down", when: ["table", "changelog"] },
  { key: "ArrowDown", command: "row.down", when: ["table", "changelog"] },
  { key: "K", command: "row.up", when: ["table", "changelog"] },
  { key: "ArrowUp", command: "row.up", when: ["table", "changelog"] },
  { key: "PageDown", command: "row.pageDown", when: ["table", "changelog"] },
  { key: "PageUp", command: "row.pageUp", when: ["table", "changelog"] },
  { key: "G", command: "row.first", when: ["table", "changelog"] },
  { key: "Alt+ArrowUp", command: "row.first", when: ["table", "changelog"] },
  { key: "Shift+G", command: "row.last", when: ["table", "changelog"] },
  { key: "Alt+ArrowDown", command: "row.last", when: ["table", "changelog"] },
  // marking rows for an action on many (delete, label, debug …): ⇧ with a move extends from the anchor, as in a file list
  { key: "Space", command: "mark.toggle", when: ["table"] },
  { key: "Shift+J", command: "mark.down", when: ["table"] },
  { key: "Shift+ArrowDown", command: "mark.down", when: ["table"] },
  { key: "Shift+K", command: "mark.up", when: ["table"] },
  { key: "Shift+ArrowUp", command: "mark.up", when: ["table"] },
  { key: "Shift+PageDown", command: "mark.pageDown", when: ["table"] },
  { key: "Shift+PageUp", command: "mark.pageUp", when: ["table"] },
  { key: "Alt+Shift+ArrowUp", command: "mark.first", when: ["table"] },
  { key: "Alt+Shift+ArrowDown", command: "mark.last", when: ["table"] },
  { key: "Meta+A", command: "mark.all", when: ["table"] },
  // the row's YAML in place of the table (Esc or ⌘← back to it); ⇧⏎ in a split to the right, to compare
  { key: "Enter", command: "detail.open", when: ["table"] },
  { key: "Y", command: "detail.open", when: ["table"] },
  { key: "Shift+Enter", command: "detail.openSplit", when: ["table", "detail"] },
  { key: "D", command: "detail.toggleDiff", when: ["detail"] },
  { key: "Y", command: "detail.showYaml", when: ["detail"] },
  { key: "R", command: "detail.refresh", when: ["detail"] },
  // wrap, in the viewer and the editor alike: ⌃W in the editor (w is text there)
  { key: "W", command: "detail.toggleWrap", when: ["detail"] },
  { key: "Ctrl+W", command: "detail.toggleWrap", when: ["edit"] },
  { key: "F", command: "detail.toggleFreeze", when: ["detail"] },
  // who set each line (kubectl-blame): the field manager owning it, in the gutter; ⌘B in the editor (b is text there)
  { key: "B", command: "detail.toggleBlame", when: ["detail"] },
  { key: "Meta+B", command: "detail.toggleBlame", when: ["edit"] },
  // next/previous change in a diff (vim-like, as in the table); no-ops elsewhere
  { key: "J", command: "diff.next", when: ["detail", "editpreview"] },
  { key: "K", command: "diff.prev", when: ["detail", "editpreview"] },
  // older/newer version of the object in its diff (the shared watch's history)
  { key: "[", command: "diff.older", when: ["detail"] },
  { key: "]", command: "diff.newer", when: ["detail"] },
  // the value under the cursor decoded (base64, brotli, JWT, certificates …); again inside it: deeper
  { key: "Enter", command: "detail.decode", when: ["detail"] },
  // the YAML line under the cursor becomes the pane's CEL filter
  { key: "=", command: "filter.fromDetail", when: ["detail"] },
  // the full-YAML search's hits in the YAML, as less does
  { key: "N", command: "detail.nextHit", when: ["detail"] },
  { key: "Shift+N", command: "detail.prevHit", when: ["detail"] },
  { key: "!", command: "filter.fromDetailNot", when: ["detail"] },
  // k9s binds ⌃D, but that's the pane/shell key here; ⌘⌫ is the macOS "move to trash" idiom
  { key: "Meta+Backspace", command: "object.delete", when: ["table"] },
  { key: "Delete", command: "object.delete", when: ["table"] },
  // context menu of the selected row (also right-click): every row action, generated from actions/registry.ts
  { key: "Meta+Enter", command: "object.menu", when: ["table"] },
  // table only: in fields, Monaco and terminals ⌘C stays the native copy. The text selected
  // in a cell (double-click a word, triple-click the cell, drag), else the row's name
  { key: "Meta+C", command: "table.copy", when: ["table"] },
  { key: "Escape", command: "table.clearSelection", when: ["table"] },
  // any other cell: a picker of the row's columns (right-click a cell: that one is highlighted)
  { key: "Meta+Shift+C", command: "object.copyCell", when: ["table"] },
  { key: "Escape", command: "detail.close", when: ["menu"] },
  { key: "J", command: "row.down", when: ["menu"] },
  { key: "ArrowDown", command: "row.down", when: ["menu"] },
  { key: "K", command: "row.up", when: ["menu"] },
  { key: "ArrowUp", command: "row.up", when: ["menu"] },
  { key: "Enter", command: "menu.run", when: ["menu"] },
  // jump menu: ⇧⏎ opens the target in a split below instead of in place
  { key: "Shift+Enter", command: "menu.runSplit", when: ["menu"] },
  // jump menu: ⌘⏎ opens the target in a new tab
  { key: "Meta+Enter", command: "menu.runTab", when: ["menu"] },
  // ⌘J: where this row leads (namespace, owners, owned); jumps in place are a browser-like history:
  // ⌘← back, ⌘→ forward again (table only: in the YAML viewer, the editor and text fields they're start/end of line)
  // in an object's YAML (the editor too): the references at the cursor first
  { key: "Meta+J", command: "object.jump", when: ["table", "detail", "edit"] },
  { key: "Meta+ArrowLeft", command: "history.back", when: ["table"] },
  { key: "Meta+ArrowRight", command: "history.forward", when: ["table"] },
  // the row's events: a jump to the events about it (⌘← back to the row)
  { key: "V", command: "object.events", when: ["table", "detail"] },
  // the events in a split to the right, like ⇧⏎ / ⇧E / ⇧D
  { key: "Shift+V", command: "object.eventsSplit", when: ["table", "detail"] },
  { key: "D", command: "object.describe", when: ["table"] },
  // describe in a split to the right, like ⇧⏎ / ⇧E; in the detail view d is the diff toggle, so ⇧D is describe there
  { key: "Shift+D", command: "object.describeSplit", when: ["table"] },
  { key: "Shift+D", command: "object.describe", when: ["detail"] },
  // e edits (as kubectl edit, also from the YAML view); exec is x (k9s' "s" is the shell there, x for eXec)
  { key: "E", command: "object.edit", when: ["table", "detail"] },
  // the editor in a split to the right: the table (or the object) stays as it is
  { key: "Shift+E", command: "object.editSplit", when: ["table", "detail"] },
  { key: "X", command: "object.exec", when: ["table"] },
  // the editor: ⌘S / ⌘⏎ dry-run into the diff preview; there ⏎ (or ⌘S / ⌘⏎ again) writes, esc goes back to the editor
  { key: "Meta+S", command: "edit.submit", when: ["edit", "editpreview"] },
  { key: "Meta+Enter", command: "edit.submit", when: ["edit", "editpreview"] },
  { key: "Enter", command: "edit.submit", when: ["editpreview"] },
  { key: "Escape", command: "edit.back", when: ["edit", "editpreview"] },
  // the value at the cursor decoded, edited in a level of its own; esc encodes it back (⏎ is a newline here)
  { key: "Meta+E", command: "edit.decode", when: ["edit"] },
  { key: "W", command: "detail.toggleWrap", when: ["editpreview"] },
  // kubectl apply: YAML pasted, typed or read from files, in an editor to the right, applied to the pane's cluster
  // (its namespace for objects naming none); ⌘S previews and ⏎ applies there, as in the object editor
  { key: "A", command: "apply.open", when: ["table", "detail"] },
  // in an apply's preview: take over the fields other field managers own (kubectl apply --force-conflicts)
  { key: "F", command: "apply.force", when: ["editpreview"] },
  { key: "B", command: "object.debug", when: ["table"] },
  // the node is prefilled from the selected row (a node, or a pod's node), if any
  { key: "N", command: "object.opsPod", when: ["table"] },
  // a local shell with the focused pane's kubeconfig context and namespace, in a split below / to the right.
  // Not in a running shell (⌃T is its own there: transpose, fzf's file picker), nor in text fields
  { key: "Ctrl+T", command: "terminal.splitDown", when: ["table", "detail", "ended", "logs"] },
  { key: "Ctrl+Shift+T", command: "terminal.splitRight", when: ["table", "detail", "ended", "logs"] },
  { key: "F", command: "object.portForward", when: ["table"] },
  // kubectl label / annotate / scale (l is the label filter, a free)
  { key: "Shift+L", command: "object.label", when: ["table"] },
  { key: "Shift+A", command: "object.annotate", when: ["table"] },
  { key: "S", command: "object.scale", when: ["table"] },
  // kubectl rollout restart (always confirmed: every pod is replaced); r is the YAML view's refresh, not bound in the table
  { key: "R", command: "object.restart", when: ["table"] },
  // logs (stern-like): l tails the selected row's pods, ⌥L every pod the pods pane shows
  { key: "L", command: "object.logs", when: ["table"] },
  { key: "Alt+L", command: "view.logs", when: ["table"] },
  // in a log pane: / focuses the filter, f toggles follow, t timestamps, ⌘K clears, ⌘F finds
  { key: "/", command: "logs.focusFilter", when: ["logs"] },
  { key: "Escape", command: "logs.blurFilter", when: ["logsfilter"] },
  { key: "Enter", command: "logs.blurFilter", when: ["logsfilter"] },
  { key: "T", command: "logs.toggleTimestamps", when: ["logs"] },
  { key: "F", command: "logs.toggleFollow", when: ["logs"] },
  { key: "W", command: "logs.toggleWrap", when: ["logs"] },
  { key: "C", command: "logs.containers", when: ["logs"] },
  { key: "Meta+K", command: "logs.clear", when: ["logs"] },
  { key: "Meta+F", command: "logs.find", when: ["logs", "logsfilter", "logsfind"] },
  { key: "Meta+G", command: "logs.findNext", when: ["logs", "logsfilter", "logsfind"] },
  { key: "Meta+Shift+G", command: "logs.findPrev", when: ["logs", "logsfilter", "logsfind"] },
  { key: "Enter", command: "logs.findNext", when: ["logsfind"] },
  { key: "Shift+Enter", command: "logs.findPrev", when: ["logsfind"] },
  { key: "Escape", command: "logs.findClose", when: ["logsfind"] },
  // scrolling the log view: the usual keys; ⏎ jumps back to the latest line (and keeps following)
  { key: "ArrowDown", command: "logs.lineDown", when: ["logs"] },
  { key: "ArrowUp", command: "logs.lineUp", when: ["logs"] },
  { key: "PageDown", command: "logs.pageDown", when: ["logs"] },
  { key: "PageUp", command: "logs.pageUp", when: ["logs"] },
  { key: "Home", command: "logs.top", when: ["logs"] },
  { key: "Alt+ArrowUp", command: "logs.top", when: ["logs"] },
  { key: "End", command: "logs.bottom", when: ["logs"] },
  { key: "Alt+ArrowDown", command: "logs.bottom", when: ["logs"] },
  { key: "Enter", command: "logs.bottom", when: ["logs"] },
  // sideways, while long lines aren't wrapped
  { key: "ArrowLeft", command: "logs.scrollLeft", when: ["logs"] },
  { key: "ArrowRight", command: "logs.scrollRight", when: ["logs"] },
  { key: "Alt+Meta+P", command: "portforward.list" },
  // the same keys as the running forwards in the f dialog: ↑/↓ pick, x or ⌫ stops, r reconnects
  { key: "X", command: "portforward.stop", when: ["forwards"] },
  { key: "Backspace", command: "portforward.stop", when: ["forwards"] },
  { key: "R", command: "portforward.retry", when: ["forwards"] },
  { key: "Escape", command: "detail.close", when: ["forwards"] },
  { key: "ArrowDown", command: "row.down", when: ["forwards"] },
  { key: "ArrowUp", command: "row.up", when: ["forwards"] },
  { key: "Escape", command: "confirm.cancel", when: ["confirm"] },
  // not global: in the filter bar and the dialogs "?" is text being typed
  { key: "?", command: "help.toggle", when: ["table", "detail", "ended", "forwards", "menu", "help"] },
  { key: "Escape", command: "detail.close", when: ["help"] },
  // find in the cheat sheet (as the terminal's): ⌘F opens the box, ⌘G / ⌘⇧G step the matches, Esc closes find (the sheet stays)
  { key: "Meta+F", command: "help.find", when: ["help", "helpfind"] },
  { key: "Meta+G", command: "help.findNext", when: ["help", "helpfind"] },
  { key: "Meta+Shift+G", command: "help.findPrev", when: ["help", "helpfind"] },
  { key: "Enter", command: "help.findNext", when: ["helpfind"] },
  { key: "Shift+Enter", command: "help.findPrev", when: ["helpfind"] },
  { key: "Escape", command: "help.findClose", when: ["helpfind"] },
  // find in a terminal (as Monaco's): ⌘F opens the bar, ⌘G / ⌘⇧G step, Esc closes back to the shell
  { key: "Meta+F", command: "term.find", when: ["terminal", "ended", "termfind"] },
  { key: "Meta+G", command: "term.findNext", when: ["terminal", "ended", "termfind"] },
  { key: "Meta+Shift+G", command: "term.findPrev", when: ["terminal", "ended", "termfind"] },
  { key: "Enter", command: "term.findNext", when: ["termfind"] },
  { key: "Shift+Enter", command: "term.findPrev", when: ["termfind"] },
  { key: "Escape", command: "term.findClose", when: ["termfind"] },
  // as in Terminal, iTerm and Ghostty (and ⌘K in a log pane): the scrollback and the screen above the prompt go
  { key: "Meta+K", command: "term.clear", when: ["terminal", "ended", "termfind"] },
  // as iTerm's Show Timestamps, for commands instead of every line
  { key: "Meta+Shift+E", command: "term.toggleTimes", when: ["terminal", "ended", "termfind"] },
  // the whole scrollback and screen; with copy on select it's copied too (not in the find bars: their text)
  { key: "Meta+A", command: "term.selectAll", when: ["terminal", "ended", "logs"] },
];

/**
 * Webview defaults that must never fire (print, find, reload, zoom...).
 * Checked by keymap.test.ts; the app prevents default for these.
 */
export const suppressedDefaults = ["Meta+P", "Meta+F", "Meta+R", "Meta+Shift+R", "Meta+=", "Meta+-", "Meta+0", "Meta+S"];

const modOrder = ["Ctrl", "Alt", "Meta", "Shift"] as const;

/** Physical key (KeyboardEvent.code) → the key name used in chords. */
const codeKeys: Record<string, string> = {
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`",
};

function fromCode(code: string | undefined): string | undefined {
  if (!code) return undefined;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return codeKeys[code];
}

/**
 * Canonicalizes a KeyboardEvent-like object into a chord string.
 *
 * With a modifier held, letters, digits and punctuation come from the
 * physical key (e.code): on macOS ⌥ changes the character (⌥P types "π"),
 * and ⇧ does too ("}" for ⇧]), but ⌘⌥P must still be Alt+Meta+P. Without
 * modifiers (or with only ⇧) the typed character counts, so "/" and "?" work
 * on any layout. "?" and "!" need ⇧ on every common layout, so ⇧ is dropped
 * for them.
 */
export function chord(e: { key: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }): string {
  // Keep the connection shortcut on the typed question mark across layouts
  // (US Slash, German Minus), preserving its explicit Shift modifier.
  if (e.key === "?" && e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey) return "Ctrl+Shift+?";
  let key = e.key;
  const physical = (e.metaKey || e.ctrlKey || e.altKey) && fromCode(e.code);
  if (physical) key = physical;
  else {
    if (key.length === 1) key = key.toUpperCase();
    // Shift+] arrives as "}" on US layouts (and no e.code in some synthetic events)
    const shifted: Record<string, string> = { "}": "]", "{": "[", "+": "=", _: "-", "<": ",", ">": "." };
    if (e.shiftKey && shifted[key]) key = shifted[key]!;
  }
  if (key === " ") key = "Space";
  const mods = { Ctrl: e.ctrlKey, Alt: e.altKey, Shift: e.shiftKey, Meta: e.metaKey };
  const parts = modOrder.filter((m) => mods[m] && !(m === "Shift" && (key === "?" || key === "!")));
  return [...parts, key].join("+");
}

/**
 * In a terminal every key belongs to the shell (⌃C, ⌃D, Esc, arrows …);
 * only ⌘ chords, ⌃⇥ MRU switching and ⌃⇧D (close a stuck shell's pane;
 * terminals send it as plain ⌃D anyway), and ⌃⇧? connection details reach the app.
 */
export function terminalReserved(key: string): boolean {
  const mods = key.split("+").slice(0, -1);
  return !mods.includes("Meta") && !/^Ctrl(\+Shift)?\+Tab$/.test(key) && key !== "Ctrl+Shift+D" && key !== "Ctrl+Shift+?";
}

/**
 * In Monaco's find field the keys are text being typed (d, j, =, ⌃D …);
 * only ⌘ chords and ⌃⇥ MRU switching reach the app, except ⌘←/⌘→, which
 * jump to the start/end of the field.
 */
export function fieldReserved(key: string): boolean {
  const mods = key.split("+").slice(0, -1);
  if (/^Ctrl(\+Shift)?\+Tab$/.test(key)) return false;
  return !mods.includes("Meta") || key === "Meta+ArrowLeft" || key === "Meta+ArrowRight";
}

/** Resolves a chord in a focus context; context-specific bindings win over global ones. */
/**
 * The contexts a key resolves in, most specific first: a table showing the
 * past ("travel") has the travel keys, then the table's; its change log its
 * own, then the travel keys.
 */
export function keyContexts(focus: FocusContext, traveling: boolean): FocusContext[] {
  if (!traveling) return [focus];
  // a change log keeps its own keys (Esc closes it); the arrows move its table in time
  return focus === "table" ? ["travel", "table"] : focus === "changelog" ? ["changelog", "travel"] : [focus];
}

/** resolve over keyContexts: the first context with a binding for the key wins. */
export function resolveIn(key: string, contexts: FocusContext[], bindings: Binding[] = defaultBindings): CommandId | undefined {
  for (const c of contexts) {
    const cmd = resolveOwn(key, c, bindings);
    if (cmd) return cmd;
  }
  return resolve(key, contexts[contexts.length - 1]!, bindings);
}

/** A binding for key in exactly this context (no global fallback). */
function resolveOwn(key: string, focus: FocusContext, bindings: Binding[]): CommandId | undefined {
  for (const b of bindings) if (b.key === key && b.when?.includes(focus)) return b.command;
  return undefined;
}

/**
 * The YAML editor and its preview are modal: only their own keys (Esc, ⌘S,
 * ⌘⏎ …) reach the app, every other key is Monaco's (⌘D deletes a line
 * there); a stray ⌘W mustn't take an edit along. Moving the focus elsewhere
 * is fine: the editor stays in its pane, as typed, and the focus can come
 * back to it (its pane is marked as holding changes meanwhile).
 */
export const editorModal = (focus: FocusContext) => focus === "edit" || focus === "editpreview";

/**
 * Global commands that only move the focus (or maximize or resize its pane,
 * or zoom the font): they reach the app from the editor too. Not ⌘[ / ⌘] (next/previous pane): they're the
 * editor's indent.
 */
const focusMoves = new Set<CommandId>([
  "pane.toggleMaximize",
  "pane.focusLeft", "pane.focusRight", "pane.focusUp", "pane.focusDown",
  "pane.resizeLeft", "pane.resizeRight", "pane.resizeUp", "pane.resizeDown",
  "tab.next", "tab.prev", "tab.mruNext", "tab.mruPrev",
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => `tab.goto${n}` as const),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => `tab.groupGoto${n}` as const),
  "view.zoomIn", "view.zoomOut", "view.zoomReset",
]);
export const editorMoves = (c: CommandId) => focusMoves.has(c);

export function resolve(key: string, focus: FocusContext, bindings: Binding[] = defaultBindings): CommandId | undefined {
  if (focus === "terminal" && terminalReserved(key)) return undefined;
  // the editor is a text field: keys are text, but for its own (Esc leaves it, ⌃W wraps)
  if (focus === "edit" && fieldReserved(key)) return resolveOwn(key, focus, bindings);
  let global: CommandId | undefined;
  for (const b of bindings) {
    if (b.key !== key) continue;
    if (b.when?.includes(focus)) return b.command;
    if (!b.when?.length && global === undefined) global = b.command;
  }
  return editorModal(focus) && !(global && focusMoves.has(global)) ? undefined : global;
}

/** A keybindings.yaml entry as loaded by Go; command "none" unbinds. */
export interface UserBinding {
  key: string;
  command: string;
  when?: string[];
}

/**
 * Merges user bindings over defaults: a user entry replaces every default
 * binding of the same key in the same contexts ("none" just removes them).
 * Invalid entries are skipped and reported. Pure.
 */
export function mergeBindings(defaults: Binding[], user: UserBinding[]): { bindings: Binding[]; errors: string[] } {
  const errors: string[] = [];
  const known = new Set<string>(commandIds);
  const contexts = new Set<string>(focusContexts);
  let bindings = [...defaults];
  const added: Binding[] = [];
  user.forEach((u, i) => {
    // incomplete: Go reported it already (kept, so the others keep their numbers)
    if (!u.key || !u.command) return;
    const where = `keybindings.yaml[${i}] (${u.key})`;
    const key = canonicalKey(u.key);
    if (!key) return errors.push(`${where}: invalid key`);
    if (u.command !== "none" && !known.has(u.command)) return errors.push(`${where}: unknown command "${u.command}"`);
    const bad = (u.when ?? []).filter((w) => !contexts.has(w));
    if (bad.length) return errors.push(`${where}: unknown context ${bad.map((b) => `"${b}"`).join(", ")}`);
    const when = u.when?.length ? (u.when as FocusContext[]) : undefined;
    // replace in the user's contexts: drop defaults for this key there
    bindings = bindings.flatMap((b) => {
      if (b.key !== key) return [b];
      if (!when) return []; // global user entry replaces the key everywhere
      if (!b.when?.length) return [b]; // keep the global default outside the user's contexts
      const rest = b.when.filter((w) => !when.includes(w));
      return rest.length ? [{ ...b, when: rest }] : [];
    });
    if (u.command !== "none") added.push({ key, command: u.command as CommandId, when });
  });
  const merged = [...added, ...bindings];
  errors.push(...collisions(added).map((c) => `keybindings.yaml: ${c}`));
  return { bindings: merged, errors };
}

/** Canonicalizes a user-written chord ("cmd+shift+d", "Meta+Shift+D"). */
export function canonicalKey(k: string): string | undefined {
  const parts = k.split("+").map((p) => p.trim());
  if (parts.some((p) => !p) && k !== "+") return undefined;
  const key = parts.pop()!;
  const alias: Record<string, (typeof modOrder)[number]> = {
    cmd: "Meta", meta: "Meta", command: "Meta", "⌘": "Meta",
    ctrl: "Ctrl", control: "Ctrl", "⌃": "Ctrl",
    alt: "Alt", opt: "Alt", option: "Alt", "⌥": "Alt",
    shift: "Shift", "⇧": "Shift",
  };
  const mods = new Set<string>();
  for (const p of parts) {
    const m = alias[p.toLowerCase()];
    if (!m) return undefined;
    mods.add(m);
  }
  const named: Record<string, string> = { esc: "Escape", escape: "Escape", enter: "Enter", return: "Enter", tab: "Tab", space: "Space", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End", backspace: "Backspace", delete: "Delete", del: "Delete" };
  const k2 = key.length === 1 ? key.toUpperCase() : (named[key.toLowerCase()] ?? key);
  return [...modOrder.filter((m) => mods.has(m)), k2].join("+");
}

/** Returns duplicate (key, context) pairs; used by tests and config loading. */
export function collisions(bindings: Binding[]): string[] {
  const seen = new Map<string, CommandId>();
  const out: string[] = [];
  for (const b of bindings) {
    for (const ctx of b.when?.length ? b.when : ["*"]) {
      const id = `${b.key}@${ctx}`;
      const prev = seen.get(id);
      if (prev && prev !== b.command) out.push(`${id}: ${prev} vs ${b.command}`);
      seen.set(id, b.command);
    }
  }
  return out;
}

const symbols: Record<string, string> = {
  Meta: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧",
  Enter: "⏎", Escape: "esc", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Space: "␣", Tab: "⇥", Backspace: "⌫", Delete: "⌦",
};

/** The key bound to cmd in a focus context (or globally): the first binding, as in the keymap. */
export function keyFor(bindings: Binding[], cmd: string, focus: FocusContext): string | undefined {
  return bindings.find((b) => b.command === cmd && (!b.when?.length || b.when.includes(focus)))?.key;
}

/** "Shift+D" → "⇧D", "Ctrl+D" → "⌃D", "S" → "s". */
export function prettyKey(key: string): string {
  const parts = key.split("+");
  const k = parts.pop()!;
  const mods = parts.map((m) => symbols[m] ?? m).join("");
  const name = symbols[k] ?? (k.length === 1 && !mods ? k.toLowerCase() : k);
  return mods + name;
}
