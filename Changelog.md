# Changelog
## [Unreleased]

### Added
- **progress information on cluster connect/auth**: `⌘O` and a pane still opening list the steps (the login with its credential plugin, connecting, resource types, namespaces) with how long they take, and a percentage where the cluster's API groups can be counted
- **command times in shells** (`⌘⇧E`): when each command was run, how long it took and its exit code if it failed, at the right edge of its line, also for commands run before you turn it on; works without any setup (duration and exit code in zsh, bash and fish, not in debug containers)

### Changed
- resource completion in `⌘O` works as soon as the resource types are there, without waiting for the namespaces

### Fixed
- errors when applying YAML can be read in full: click one in the preview (or **details** below the editor) for the whole message, such as every field of a conflict, to select or copy
- node conditions that report a problem (`KernelDeadlock`, `ReadonlyFilesystem`, `ClusterNetworkProblem`, `FrequentKubeletRestart` …) are green when `False` and red when `True`, in describe and in condition columns; it was the other way round

## [1.5.0] - 2026-12-22

### Added
- **debug containers can now mount the pod's volumes**: `mirrored` (the default) mounts them where the target container has them, `organized` mounts every pod volume under `/volumes/<name>`, `none` mounts nothing as before
- **command palette** (`⌘P`): every command by name with its key, and kubectl-style lines with completion: a target (`describe po etcd-0 -n kube-system`, names completed from the cluster), `jump to…` with the row's `⌘J` entries, clusters, tabs, panes, history and port-forwards to pick from, and pipeline stages (`| grep web | where o.spec.replicas > 1`)
- **Recording/Time-Travel improvements**:
  - **CHANGES column** while recording (`c` hides it): how many updates each object got, when they came and, on hover, which fields changed; sort by it to find the rows that change most
  - **change log** (`⇧C`): what changed, displayed in a table; `⏎` takes the "table under recording" to that moment
  - two icons beside **● recording** (or a stopped recording's times): time-travel to go into the past and one to open the change log
  - time travel says what changed at the moment shown (the row, the field with its old and new value), scrolls to that row, and steps through the selected row's changes alone with `⌥←` / `⌥→`
  - recordings now keep deleted objects as long as the history budget allows, not just for a minute: time travel and the change log still show the pods of an earlier rollout
  - **stopping a recording keeps it**: time travel, field history and diff versions still show what was recorded, until it's dropped (`⌃⇧R`) or a new recording replaces it
- an error that disappeared from a pane's status line leaves a **⚠** with the number of errors there; a click lists them with their times, to read again, copy or dismiss

### Changed
- the drain progress dialog focuses its stop button, so `⏎` stops a running drain
- `⌘O` on a cluster-scoped resource (nodes, say) remembers the namespace the pane last used in that cluster and fills it in when you pick a namespaced one again

### Fixed
- recording no longer counts an update as a change when only the server's AGE text moved on (a node's heartbeat, say), and without recording such an update no longer empties the "what changed last" diff
- time travel marks what the change at the moment shown did: going back it marked the change just left, entering it marked nothing, and changes outside the shown columns had no mark
- the label and annotate dialogs are wider and a long key no longer makes their list scroll sideways, which could cut off its last line; a key or value that's cut off shows in full on hover
- closing the last tab of a group no longer leaves the group while it still has tabs

## [1.4.0] - 2026-12-19

### Added
- the label and annotate dialogs can be resized by dragging their edges or corners
- `⌘J` jump menu: from any resource in a shoot's cluster -> the shoot's `Shoot` resource in its garden
- the open cluster dialog (`⌘⇧O`) can open a shoot's `shoot` resource in its garden as a third choice besides shoot and control plane (`⇥` cycles through them, `⇧⇥` goes back)
- **rollout history** in the row menu of a deployment, stateful set or daemon set, also from its pods: shows its revisions and allows to diff them
- replica sets have a REVISION column
- table tooltips can be pinned with the pin at their top left: the pinned card stays open, keeps showing the cell's live text (to watch a shoot's status change, say), can be dragged and resized, and closes with its pin or `Esc`
- **full-YAML search** (`⌥/`): grep over the rows' whole objects (keys and values, `spec` and `status` included); a MATCH column shows where and how many hits there are; the YAML opens on the hits, `n` / `⇧N` stepps through them

### Changed
- delete confirmations show the names of the objects about to be deleted large and bold
- **one search field instead of four**: the filters now have one search button (`/`) that opens a grep field; its mode chip switches it to full YAML, label selector or CEL (click, or `⇧⇥` and `↓`), the add button (`+`) adds more fields, and an emptied field goes away
- the `⌘J` jump menu opens faster: it no longer waits for the owners up the chain to be checked, the direct owners are listed at once and the chain fills in when looked up
- **reworked the open cluster dialog (`⌘⇧O`)**: it shows each line as kind, name, where it lives, star and nickname, recentness
- new app icon
- the open cluster dialog's **from clipboard** button is now a clipboard icon next to the field
- `⌥⌘T` outside a group makes the current tab a group with a new tab in it (the group's name field open), instead of doing what `⌘T` does
- an empty history field in the log dialog shows all of the log, as `all` does
- exec-plugin allowlist rules no longer skip the trust review for kubeconfigs that set credential-program environment variables, a proxy, or local token, key or certificate files, nor for kubeconfigs opened from the clipboard
- applying YAML leaves out objects whose dry run fails instead of writing them without a preview (except ones waiting for a namespace or CRD created earlier in the same text)
- applying YAML works without permission to read the objects, as `kubectl apply --server-side` does; the preview then says **apply**
- the apply preview marks objects that go to another namespace than the pane's, and the confirmation says when force is on
- custom resource columns holding a timestamp as text (an expiry, a next run) show the timestamp again instead of an age; dates in the future show how long until them (`in 5d`)
- `kw` from another terminal tab or directory reuses the open connections instead of opening new ones
- Reconnect (`⌘⇧R`) on a Gardener target also works while its garden can't be reached, with the kubeconfig it has
- blame (`b`) is no longer remembered across objects: it stays on while the object is open (and in its editor), and the next object opens without it

### Fixed
- the YAML viewer and editor no longer briefly show the `last-applied-configuration` annotation unfolded before collapsing it
- fixed "flickering" on resizing or moving a table column
- in the tab bar, a group's only tab can now also be dragged out of the group even when nothing else is open (by dropping it next to the group)
- removed no-op tab drop target (i.e. tab in a group can't be dragged onto another tab in a group, there are no "sub groups")
- completion in the open dialog (`⌘O`) and other dialogs comes back on its own once the network does, instead of staying empty after a failed load
- a typo in `config.yaml` no longer deletes saved recent clusters beyond the default 100
- a drain no longer fails when a pod is recreated under the same name (a StatefulSet's) while it's being evicted
- find in a shell or log treats `\` literally unless regex is on
- find in a long, busy log no longer slows the app down
- usage columns (`m`) read the metrics-server's stable `metrics.k8s.io/v1` API where it has one, so they keep working once `v1beta1` is gone
- pausing log following no longer leaves a line cut off for good
- drain… on a node already draining from another pane shows that drain instead of starting a second one
- "check access" no longer reports access to a cluster-scoped resource as allowed by a RoleBinding in the namespace given
- the selected row and the row actions act on no longer disagree after a list re-sorts quickly
- kubeconfigs opened from the clipboard and then rejected no longer stay in memory
- more robust handling of expired gcloud authentication (GKE)

## [1.3.0] - 2026-12-14

### Added
- `⌘K` in a shell clears its scrollback and the screen above the prompt (rebindable as `term.clear`)
- `⌘A` in a shell or log pane selects all its text (rebindable as `term.selectAll`)
- `elegant` theme (`theme: elegant`): like the default theme but with slightly rounded panes, raised off a darker window, healthy states in green
- faster finding in a shell or log with a long history
- a few consistency fixes for the config editor
- a new version opens the update dialog by itself, once per version, when you aren't typing or in another dialog
- resizable dialogs: drag the edges or corners of the settings and keyboard shortcuts editors, the drain progress, node shell with its YAML, columns, open cluster, field history and update dialogs
- port-forwards that lose their connection reconnect on their own, on the same local ports; the ⇄ badge and the forward's row show it, and `r` or ↻ reconnects at once (`portForward.reconnect: false` turns the automatic reconnect off)
- `⌘J` jump menu: from any resource in a shoot's controlplane namespace on a seed -> the shoot's `Shoot` resource in its garden

### Changed
- `⌘T`, `⌥⌘T` and tabs opened from a tab (jumps, logs, debug shells) open right after the current tab instead of last (`tabs.newTab: last` restores the old behavior)
- metric gauges above 200% show `++` instead of `+`
- consistent wrapping in the viewer/editor and consistent shortcuts

### Fixed
- clicking a line's blame in the viewer or editor highlights that line, not the one below it
- macOS menu bar in the usual order: File before Edit, Window before Help
- after typing in a log pane's grep field, clicking another pane gives that pane the keyboard again (its shortcuts, e.g. `⌃D`, and focus follows mouse work again)
- a block cursor in a shell no longer hides the character under it
- `⌃D` closes a debug container or node shell that is still starting (e.g. pulling its image)

## [1.2.0] - 2026-12-06

### Added
- **cordon, uncordon and drain** nodes from the row menu: cordon or uncordon, whichever the node needs, and a drain dialog with `kubectl drain`'s flags (`--ignore-daemonsets` and `--delete-emptydir-data` on), its progress shown as it goes, which can be hidden while the drain goes on, or stopped
- **`space` theme** (`theme: space`): brushed metal around the panes, bevelled tabs and buttons, tables, YAML, shells and logs on dark displays with glowing text
- **cyberpunk themes**: `theme: cyberpunk-blue` (cyan on navy) and `theme: cyberpunk-orange` (the default colors), a sci-fi heads-up display with condensed uppercase labels, cut corners, corner brackets, glow, a grid and scanlines, READY as bars and markers before states
- themes can set more than colors: the labels' font, capitals and letter spacing, square or cut corners, corner brackets, glow, a grid and scanlines over the window, READY as bars, markers before states, an edge on the selected row, brushed metal surfaces, display-like panels and a dimmed window behind dialogs
- web addresses in the YAML, describe, decoded values and the editor are links: `⌘`-click opens them in the browser
- `⌥⌘1`–`⌥⌘9` go to the tabs of the group you're in (`⌥⌘9` to its last), from anywhere, also a shell or the editor
- `⌥⌘I` names the tab's group
- **Observability Links** in `⌘J` on a shoot, or on any row of a pane on a shoot: its Plutono, VictoriaLogs and Prometheus, and its managed seed's, opened in the browser
- the delete dialog now offers `kubectl delete`'s cascade (background, the default, foreground or orphan) and force, and, marked with a red warning, removing the object's finalizers first
- context menus on tabs and groups
- `⌘N` opens a new window with a tab showing what the current pane shows, as `⌘T` does for a tab
- copy on select in the YAML, diff, describe and decoded-value views and the editor (`editor.copyOnSelect: true` in `config.yaml`)
- `⌥←`/`⌥→` jump a word back/forward and `⌥⌫` deletes a word in shells, as in Ghostty or resp. configured iTerm
- a log pane's **containers** button (`c`) allows to customize followed containers after log start
- `w` in a log pane turns line wrapping off and on

### Changed
- the row menu (`⌘⏎`, right-click) lists only what the row's kind has (no exec on a config map, no cordon on a pod); entries unavailable just now (a paused deployment, a deleted object) are still shown, disabled with why
- `⌘B` in a pane fills the favorite form with the pane's namespace and resource also when the cluster is already starred or the pane is in the cluster's default namespace
- group's close button `✕` is now on the left, like tab's
- a pane's `←` / `→` history buttons and list content is now styled according to the theme

### Removed
- collapsing tab groups: a group's tabs are always shown

### Fixed
- the selected row no longer slips to another object when objects are added, removed or re-sorted above it
- the row menu (`⌘⏎`, right-click), the jump menu and the copy-cell(s) picker now close on a click elsewhere
- `⌘←` / `⌘→` no longer go to a pane's empty view of a just-opened cluster (before a resource was picked)
- typing right after the scale dialog opens replaces the current replica count instead of appending to it
- Esc closes the open-cluster dialog while a kubeconfig from the clipboard is still being imported

## [1.1.0] - 2026-12-01

### Added
- **favorites** in `⌘⇧O`: `⌘B` opens a form to star a cluster with a nickname, the namespace it starts in and a resource to list right away (from a table pane: filled with where the pane is); a nickname typed in `⌘⇧O` always matches first, and `⌘B` on a favorite edits it. They're kept in `favorites.yaml` in the config directory, to back up or take to another machine
- **apply YAML** (`a`): paste, type, open or drop manifests in an editor beside the pane, preview what each object would do (the server's dry run, conflicts with other field managers listed, `f` to force), then apply them to the pane's cluster as `kubectl apply --server-side` does
- **tab groups**: `⌥⌘G`, or dropping a tab onto another, makes a named group; new tabs opened in a group join it; `⌥⌘.` collapses it, `⌥⌘W` closes it with its tabs, and `⌘1`–`⌘9` go to a group's most recently used tab. A group shows as a chip with its tabs in a second row, and moves with all its tabs, also to another window; `⌥⌘T` in a group opens a top-level tab instead
- `⌥⌘[` / `⌥⌘]` move the tab back or forward, into and out of groups at their edges; `⌥⌘T` opens a tab outside any group
- `tabs.position: left` shows the tabs in a resizable side bar, one row per tab, groups under their headers
- iTerm-style block selection in shell and log panes with Command+Option and mouse drag
- expired gcloud logins for mapped GKE seeds can be renewed in an embedded terminal; successful sign-in automatically retries the cluster connection
- **check access as** supports service accounts and users with explicit groups, with namespace-scoped service account completion and clear errors when the connection cannot review other identities
- **check access…** in the row menu shows the current connection’s Kubernetes authorization for an object, including pod logs/exec and workload scaling and custom checks with resource and namespace completion
- RBAC view for pods and service accounts and “granted to” views for roles, with namespace scopes, group grants, rule restrictions, ...

### Changed
- a named tab (or a named pane as its title) shows the name exactly as typed, without the context label and plane mark in front
- dragging tabs now have a visual indicator of their target placement

### Fixed
- relative times in all date columns, including custom resources’ start times, keep updating while the table is open

## [1.0.0] - 2026-11-29
### Added
- configurable recent cluster list size with `clusters.recentLimit` (default 100)
- Explore an object’s relationships in an expandable tree from the jump or row menu, with lazy loading, YAML/split navigation, cycle links and related tables.
- `⌘⏎` in the jump menu opens any target in a new tab; `⌘`-click does the same
- node-exporter metrics through the Kubernetes pod proxy: `m` on nodes includes `LOAD1`, `LOAD5` and `LOAD15`; Gardener exporters are discovered by labels, with configurable endpoints and additional metric columns
- custom node-exporter columns in the column configurator, with completion for metrics, label filters and collectors; definitions can be edited and stay saved while hidden
- percentage metrics can show segmented gauges (default), circular dials, or text
- import and open a kubeconfig from the clipboard in `⌘⇧O`, kept only for the current app session
- `⌘J` on a managed seed in the seeds list offers both the seed and its shoot's control plane
- map unmanaged Gardener seeds to regional GKE clusters in settings; opening a seed or its shoot control planes uses your gcloud login, and reconnect refreshes the generated kubeconfig
- exec-plugin allowlist command paths support `*` wildcards, so versioned paths such as `/opt/homebrew/Cellar/kubernetes-cli/1.*.0/bin/kubectl` keep matching after minor-version upgrades
- draggable divider for the config editor (between current config and reference)
- color swatches in the settings editor: hover or click a swatch to pick a color, then `⌘S` to save and apply
- click a blame manager name, or use its entry in `⌘J`, to find candidate controllers and pods in the current cluster, with match reasons and verified controller relationships
- column names show their field path, CEL expression or node-exporter metric and label filters in a tooltip
- custom colum edits now allow to edit the path/CEL expression as well
- configurable terminal carets: `terminal.cursorStyle` selects block, bar (pipe), or underline, and `terminal.cursorBlink` toggles blinking; changes apply to open shells

### Changed
- cluster entries in the jump menu omit the kubeconfig context name
- the context field in `⌘O` uses the app's completion list, with fuzzy search and keyboard navigation
- closing the last pane in the last window now opens the cluster dialog with an empty pane

### Fixed
- metric and allocation errors in the status line open full, scrollable, copyable details; ordinary status messages can be expanded too, and long errors no longer squeeze the object count
- resource and namespace completion starts immediately when opening a kubeconfig file, recent kubeconfig context or clipboard import, without first listing a resource
- `⌥⌘O` after jumping into a managed seed opens its own shoot's control plane
- connection failures while switching contexts show the first discovery error in the pane, status line and connection details, with a disconnected state and a reconnect action
- jump menus entries have now tooltips, including candidate namespaces and names, match reasons and unavailable-state explanations; text can be selected or copied
- `⌘Q` quits the app when a terminal pane has focus
- reconnecting a Gardener target (`⌘⇧R`) refreshes its API addresses, CA certificates and seed login configuration without needing to pick the target again or restart the app

## [0.10.0] - 2026-11-28
### Added
- configurable exec-plugin allowlist for exact API server hosts and wildcard subdomains: matching kubeconfigs skip trust review
- `showContextname: false` in a `contexts` rule hides the kubeconfig context name in pane headers
- consistent chip design (configurable) for landscape/cp/resource-name

### Changed
- resource lists now sort numbered names in natural order (e.g. `shoot-2` before `shoot-10`)
- a small spinner replaces the pulsing sync dot and shows during initial loads, reconnects, automatic relists and namespace refreshes, including requests without progress counts
- better shrinking/wrapping of filter fields and breadcrumbs with low horizontal space
- disable native spellchecking, autocorrection and automatic capitalization in text fields

### Fixed
- opening YAML with long values containing Unicode line separators no longer freezes the window
- terminal pastes remove hidden control characters that could bypass the shell's paste protection and run commands before pressing Enter
- recent gardenctl session targets and local terminal targeting use its private per-user temporary directory, including resolved macOS paths; this integration requires gardenctl v2.19.0 or newer (gardenctl remains optional for using kubewing)
- completion keeps the closest match selected even when the typed letters are not consecutive, so `⏎` accepts it in the open resource dialog and other completion fields
- launching from another terminal uses that terminal's cloud credentials and plugin paths for the new tab, including GKE, even when the running app started without working credentials
- credential plugin failures now show their login instructions in the app, including GKE's `gcloud auth login` message when local credentials have expired
- pane dividers no longer appear over the settings editor or other dialogs when hovered

## [0.9.0] - 2026-11-27
### Added
- `terminal.font.family` and `terminal.font.size` in `config.yaml` set a separate font for shell and log output; omitted fields follow the app's font, and changes apply to open panes
- the open cluster dialog (`⌘⇧O`) shows subtle symbols for clusters, shoots, control planes, seeds and gardens, using the pane header's colors
- last operation and error columns show full descriptions, progress, task IDs and timestamps in selectable, copyable tooltips, including every entry when there are multiple errors
- **freeze** / **unfreeze** (`f`) in the YAML and diff viewer's commands pauses live resource updates; unfreezing immediately refreshes the view
- a follow checkbox in the log viewer pauses and resumes incoming logs while keeping the displayed history; `f` toggles it when no text field has focus
- click connected, syncing or disconnected, or press Ctrl+Shift+?, for live TCP byte totals (including HTTP headers, compressed traffic and TLS), uncompressed received size in parentheses, last-received time, the API server, sync progress and errors, and a reconnect button
- double-click a pane divider to center it between its two adjacent panes
- rename any table column in the column configurator
- any resource with status conditions or constraints can show them as columns, including shoots, seeds, managed seeds and managed resources, with reason/message/timestamps in tooltips

### Changed
- shell and log panes moved from xterm to ghostty
- table tooltips appear after a 250ms hover delay, so briefly crossing a cell does not open them
- kubeconfig trust approvals survive changes to the source filename or location, including temporary paths generated by other tools; changed credential or executable references still need review. Existing approvals need one fresh review after upgrading
- describe output uses a consistent kubecolor-style palette: distinct field and label keys, green healthy states, and one color for numbers and CPU/memory quantities, including in describe diffs
- the YAML viewer and editor initially collapse `kubectl.kubernetes.io/last-applied-configuration` when it has foldable content
- log panes append new lines without redrawing their existing history, preserving selection while output arrives; history grows to twice `logs.buffer`
- the kubeconfig trust review highlights the important sections
- table tooltips stay open when hovered, with selectable text, **Copy all**, and scrolling for long details; move away or press `Esc` to dismiss

### Fixed
- resizing a terminal pane with `⌃⌘↓` no longer triggers the macOS text-input beep
- searching in the open cluster dialog (`⌘⇧O`) keeps matching clusters in last-used order, newest first
- live resource updates keep `⌘F` focused in YAML and diff viewers, preserving the search text and selection
- Back and Forward after a jump reuse the loaded tables and their watches instead of fetching every object again
- switching between a shoot and its control plane keeps the resolving message visible until the lookup finishes; failures stay visible until dismissed or retried
- closing a pane expands only adjacent panes, keeping other panes in place even in nested splits

## [0.8.1] - 2026-11-20
### Added
- kubeconfig trust review before connecting: inspect the API server, credential programs and local file references; approvals can be remembered until the settings or embedded credentials change, and local terminals receive only the reviewed context

## [0.8.0] - 2026-11-19
### Added
- `/` selects the text already in the grep field (tables and log panes), so typing replaces it
- the jump menu (`⌘J`) and underlined YAML references now lead from a machine to its machine class, and from a machine deployment to its machine class
- paste on right-click: with `terminal.pasteOnRightClick: true` in `config.yaml`, a right-click in a shell pastes the clipboard (off by default)

### Changed
- a maximized pane (`⌘⇧⏎`) has a dashed frame
- splitting a local terminal (`⌘D`, `⌘⇧D`) opens another local terminal on the same context and namespace instead of a table
- a local terminal's header starts with a neutral **💻 local terminal** label, so it no longer reads like a resource type named "terminal"
- a node shell's header stays on one line: the image without its registry path, shorter settings (`chroot`, `host root`, `host network`), and long text cut off with the rest on hover
- tabs are rounded and float in the tab bar; the active one has a lighter background (theme token `bg-tab`) and the others light up on hover

### Fixed
- a maximized pane's frame now follows the window's rounded bottom corners on macOS
- lists in dialogs and completions (e.g. the open cluster dialog): pressing `↑` on the first entry to wrap to the last no longer lets the pick jump to the entry under a resting mouse

## [0.7.0] - 2026-11-14
### Added
- multi-window support for tabs: drag a tab out of the window to give it a window of its own, or onto another window to move it there, with all its panes as they were
- multi-window support for panes: drag a pane's grip out of the window to give the pane a window of its own, or onto another window to move it there; it keeps its watch, filters, history, a shell's screen and a log pane's lines
- Gardener clusters show where you are in the pane header: the landscape, the seed beneath, and a colored badge for the plane (shoot, control plane, seed, garden), with managed and unmanaged seeds told apart; its parts open the garden, a seed or the other plane, and the tab leads with the plane's mark
- copy on select: with `terminal.copyOnSelect: true` in `config.yaml`, selecting text with the mouse in a shell or log pane copies it (off by default)
- copy & copy cell(s) (`⌘⇧C`) with multiple rows marked, copies all marked rows (instead of only the cursor's row)
- the log dialog can show the logs of each container's previous instance, like `kubectl logs -p` (the **previous** checkbox, or `⌘P` in the dialog): a crashed or restarted container's last run
- status colors: state cells (STATUS, READY, conditions such as AVAILABLE or a shoot's NODES, an event's TYPE) show their text in orange when waiting (`Pending`, `1/2`, `Unknown`) and red when broken (`CrashLoopBackOff`, `False`), like kubecolor; healthy states stay uncolored unless a theme sets the `ok` token. Metric percentages (`%CPU`, `%MEM/L`, `%CPU REQ` …) turn orange from 70% and red from 90%
- the row menu (`⌘⏎`, right-click) now has the **events** command (`v`) (previously it was only visible from the jump menu)
- `safety.chip: false` in `config.yaml` shows the landscape's label (with `safety.label: landscape`) as just its text in the rule's color, without a chip, in the pane header and the clusters dialog
- `safety.label: landscape` in `config.yaml` shows a landscape's safety label (e.g. `Live`) in place of the landscape's name in the pane header instead of as a separate badge; `safety.frame: false` stops coloring the pane frame

### Changed
- the YAML, diff, describe and editor views have the same header as their table
- safety rules also match a Gardener cluster's landscape: a rule for `*-live` now labels and guards every shoot, control plane and seed opened from a live landscape (also gardenctl's kubeconfigs)
- safety labels (`PROD`, `LIVE`) are outlined chips in the rule's color instead of filled blocks
- naming a tab (`⌘⇧I` or double-click) starts with its current title selected, ready to edit, instead of an empty field
- the open cluster dialog (`⌘⇧O`) opens panes/tabs now consistent with the jump menu (`⌘J`): `⏎` in the focused pane, `⇧⏎` in a split below, `⌘⏎` in a new tab. The "open in" toggle and `⌃⇧⏎` are gone

### Fixed
- every menu bar item now shows its shortcut in the menu's shortcut column, the macOS way
- a cluster just opened with `⌘⇧O` or `⌘J` shows its safety label right away, not only once something is listed in it
- an ended log tail now names the key that closes its pane (`⌃D`), not `⌘W`, which closes the whole tab
- marked rows no longer grow pulsing borders around their age and restarts cells a few seconds after they were marked (due to time/age repainting)

## [0.6.0] - 2026-11-11
### Added
- the status line now shows how far it got on huge resource listings (e.g. `syncing 35% (1,500/4,213)`)
- font settings in `config.yaml`: `font.family` (any installed font, e.g. a Nerd Font), `font.size` and `font.ligatures`, for tables, YAML, terminals, logs and menus alike; a font that isn't installed is reported when the settings are saved or loaded
- `⌘+` / `⌘-` / `⌘0` zoom the font of all panes and tabs until kubewing quits (also in the View menu)
- `⌘F` searches the open keyboard cheat sheet by section, description or keys; `⌘G` / `⏎` and `⌘⇧G` / `⇧⏎` step through the matches, which are highlighted
- the log viewer's status bar now shows whether timestamps are on or off and the key that toggles them

### Changed
- shoot ⇄ control plane moved from `⌘⇧P` to `⌥⌘O`, next to `⌘⇧O`'s clusters

### Fixed
- checking for updates no longer fails with "GitHub's rate limit for anonymous requests is used up" behind a company network or VPN
- a custom column's field path can now stop before a leaf: `⌫` on the `.` the completion added (`spec.` → `spec`) closes the suggestions, so `⏎` adds `spec` instead of completing to `spec.` again
- a pane of nodes could now and then stay on **loading requests/limits…** with its requests/limits columns empty, right after it was opened

## [0.5.0] - 2026-11-09
### Added
- hide healthy (`h`) works on more kinds: Gardener managed resources (applied, healthy and not progressing), nodes (Ready and not cordoned), jobs, persistent volume claims, Gardener extension resources, shoots, seeds, machines and etcds
- `health.yaml` in the config directory sets what hide healthy hides per kind, for your own resources too: status conditions, the observed generation or a CEL expression
- the label and annotate dialogs remember the last 20 labels and annotations you set: `↓` in the field lists them, ✕ forgets one

### Changed
- logs moved from `⌘L` to `l` (and from `⌥⌘L` to `⌥L` for the whole pane)
- `l` and `c` no longer jump to the label selector and CEL fields: `/` and then `⇥` gets there (or the menu bar's **View → Filter by Labels / Filter by CEL**)
- the node shell moved from `⌥⌘O` to `n` in a table, like the other row keys; from a terminal pane it's in the menu bar (**Object → Node Shell…**)
- the row menu (`⌘⏎`) is regrouped

## [0.4.0] - 2026-11-09
### Added
- editing decoded values: `⌘E` in the editor opens the value at the cursor decoded (base64, gzip, brotli, also nested: a kubeconfig in a managed resource's manifests), and `Esc` encodes your edit back the way it was encoded; `e` in a decoded value opens it in the editor
- keybinding editor: `⌥⌘,` (**kubewing → Settings → Keyboard Shortcuts…**) edits `keybindings.yaml` in the app: every default binding beside it, unknown commands, keys and contexts shown as you type, `⌘S` saves and applies
- a built-in blue theme (`theme: blue` in `config.yaml`)
- drop shadows below menus and dialogs, in every theme; the `shadow` theme color sets or turns them off

### Changed
- opening a cluster moved from `⌘P` to `⌘⇧O`: `⌘O` opens what's in the pane's cluster, `⌘⇧O` a cluster; the cheat sheet lists both first, as global keys
- the app menu's settings are a **Settings** submenu: **General…** (`⌘,`, `config.yaml`) and **Keyboard Shortcuts…** (`⌥⌘,`, `keybindings.yaml`)
- kubewing now needs macOS 13 Ventura or later (it never ran on older versions; macOS now says so instead of the app failing to start)

### Fixed
- `home` and `end` in `keybindings.yaml` are recognized as keys
- a problem in `keybindings.yaml` after an entry missing its key or command names the right entry

## [0.3.0] - 2026-11-07
### Added
- `⌘,` (**kubewing → Settings…**) edits `config.yaml` in the app: a reference of every setting beside it, problems shown as you type, `⌘S` saves and applies
- `b` in the YAML view (`⌘B` in the editor) shows who set each line, like kubectl-blame: the field manager owning it and how long ago, beside the YAML
- a **?** button at the right end of the tab bar opens the cheat sheet of keyboard shortcuts
- `⌘L` with rows marked tails the logs of all marked pods, workloads, nodes or namespaces together in one log pane
- the log dialog can open a log pane per pod when a tail covers several pods (up to 8): stacked below, or in a new tab

### Changed
- the node shell dialog no longer opens with the node list expanded; type or press `↓` to list the nodes

## [0.2.0] - 2026-11-07
### Added
- auto-updates: kubewing checks for a new version daily (`update.checkDays`, `0` = off), shows its release notes, and installs it on request; also **kubewing → Check for Updates…**

## [0.1.0] - 2026-11-06
### Added
- First release of kubewing: see the [highlights](https://github.com/dguendisch/kubewing#highlights) and the [manual](https://github.com/dguendisch/kubewing/blob/main/Manual.md)
