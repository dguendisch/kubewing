# kubewing manual

kubewing is a keyboard-driven desktop UI for Kubernetes: `kubectl`'s operations, the shell's grep / watch / diff, and a terminal multiplexer's tabs and splits, in one window. This manual covers everything that works today. Press `?` in the app for the live list of shortcuts.

## Contents

1. [Getting started](#1-getting-started)
2. [Basics: tabs, panes, sources](#2-basics-tabs-panes-sources)
3. [The table](#3-the-table)
4. [Filtering](#4-filtering)
5. [Watching changes](#5-watching-changes)
6. [Time travel](#6-time-travel)
7. [Looking at an object](#7-looking-at-an-object)
8. [Decoding values](#8-decoding-values)
9. [Editing](#9-editing)
10. [Navigating between resources](#10-navigating-between-resources)
11. [Row actions](#11-row-actions)
12. [Logs](#12-logs)
13. [Shells: exec, debug containers, node shells, local terminals](#13-shells-exec-debug-containers-node-shells-local-terminals)
14. [Port-forwarding](#14-port-forwarding)
15. [Layout: splits, tabs, names](#15-layout-splits-tabs-names)
16. [Safety](#16-safety)
17. [Configuration](#17-configuration)
18. [Keyboard reference](#18-keyboard-reference)
19. [Troubleshooting](#19-troubleshooting)

Key notation: `⌘` Command, `⌥` Option, `⌃` Control, `⇧` Shift, `⏎` Return, `⇥` Tab, `⌫` Backspace.

---

## 1. Getting started

### Installing

kubewing runs on Macs with Apple silicon (macOS 13 Ventura or later). Download `kubewing-<version>-macos-arm64.zip` from the [releases](https://github.com/dguendisch/kubewing/releases), unpack it (double-click), and move `kubewing.app` to `/Applications`. Releases named `-rc.N` are release candidates: previews of the next version.

kubewing isn't notarized by Apple, so macOS blocks the first launch ("Apple could not verify kubewing…"). Allow it once, either way:

- open it, click **Done**, then **System Settings → Privacy & Security → Open Anyway** (near the bottom), and confirm with your password; or
- in a terminal: `xattr -dr com.apple.quarantine /Applications/kubewing.app`

To check a download, compare `shasum -a 256 kubewing-*.zip` with the `.sha256` file next to it in the release. The version is shown in **kubewing → About kubewing**, and `kubewing -version` prints it.

To start it from a terminal (for the [flags](#command-line-flags)), link it into your `PATH`, e.g. `ln -s /Applications/kubewing.app/Contents/MacOS/kubewing ~/bin/kubewing`.

### Updates

kubewing checks for a new version once a day. When one is out, **⬆ 0.3.0** appears at the right end of the tab bar. The first time kubewing finds a version, the update dialog also opens by itself, showing what's new: the release notes of every version since yours, newest first. That happens once per version: after **later** or `Esc`, only the button remains, and a restart doesn't bring the dialog back. If you're typing (in the editor, a field or a shell) or another dialog is open, it waits until you're back in a table, viewer or log. Click the button to read the notes again. **kubewing → Check for Updates…** checks right away and shows the same notes, or says you're up to date.

- **Update to 0.3.0** downloads the new version, checks that it's an unchanged, signed kubewing release, replaces the app and restarts it. A restart ends terminals, log tails and port-forwards: the dialog says how many and asks first. macOS doesn't ask to allow the new version again.
- **Skip this version** hides the hint until a newer version is out.
- **Later** closes the dialog. The hint stays.

Drag the dialog's edges or corners to resize it; double-click one for the default size.

Where kubewing can't replace itself, the button reads **download…** and opens the release page, and the dialog says why. That happens when the app runs from a folder you can't write to, or wasn't moved out of Downloads (macOS then runs it from a temporary copy). Development builds (built from source) aren't offered updates.

Both settings go in [`config.yaml`](#configyaml), under `update:`:

```yaml
update:
  checkDays: 7        # days between checks; 0 turns automatic checks off (Check for Updates… still works)
  prereleases: true   # offer release candidates too
```

The check asks GitHub for the list of releases and sends nothing about you or your clusters.

### Building from source

kubewing can also be built and started from the repository (see [Development.md](Development.md) for the toolchain):

```sh
make deps   # once
make run    # builds bin/kubewing.app and starts it in the foreground
```

The app opens on your kubeconfig (`$KUBECONFIG`, else `~/.kube/config`) at its current context, on pods. A context that sets a namespace starts in it; one without starts in all namespaces. Without a kubeconfig, or with none of its contexts set as current, it opens with `⌘⇧O` instead, over an empty pane (new tabs start empty too). Other clusters, Gardener shoots included, are a `⌘⇧O` away (see [Opening a cluster](#opening-a-cluster-o)).

### Launching from a terminal

Launched from a terminal, kubewing **detaches**: the prompt comes back right away, and closing the terminal doesn't end it. Its output goes to `kubewing.log` in the state directory (appended; at 10 MiB it moves to `kubewing.log.1`).

- `-wait` (or `launch.wait: true` in `config.yaml`; `-wait=false` overrides it) keeps it in the foreground with the log in the terminal.
- Output redirected to a file or pipe (`kubewing 2>&1 | tee …`) is left as it is, and kubewing doesn't detach.

### Launching from the Dock or Finder

Started from the Dock, Finder or `open`, kubewing first asks your login shell for its environment (`$SHELL -i -l`, like a new Terminal tab, so `.zprofile` and `.zshrc` both count) and uses it. So `PATH` and with it the credential plugins of your kubeconfigs (`kubectl`, `kubectl-gardenlogin`, `kubectl oidc-login`), `KUBECONFIG`, `GCTL_HOME` and `KUBEWING_HOME` are the same as from a terminal. If the shell gives no answer within 10 seconds, kubewing goes on with macOS's minimal environment and says so in the log.

### One kubewing per config directory

Launching kubewing again while one is running **opens a new tab in the running one** and brings its window to the front; the new launch exits (and says so in the terminal). The new tab starts on *that terminal's* kubeconfig, at its current context and namespace, so a `gardenctl` shell's target opens as it is.

- The tab keeps that kubeconfig: splits and `⌘T` from there stay on it, and `⌘O` lists its contexts (the dialog names the files).
- Credential programs and local terminals in that tab inherit the launching terminal's environment, including `PATH` and cloud authentication settings such as `CLOUDSDK_CONFIG` and `CLOUDSDK_AUTH_ACCESS_TOKEN`. Launching again after changing these settings opens a tab with the new values; existing tabs keep theirs.
- The same context name in two terminals' kubeconfigs is two different clusters. Safety rules still match by name.
- The kubeconfig path and environment are handed over encrypted with `instance.key` in the config directory. The environment is kept in memory for that launch and is not saved in recent clusters or kubeconfig files.
- `-new-process` starts a separate kubewing (its own window, watches and shells). A different config directory (`-config`, `$KUBEWING_HOME`) is always a separate kubewing.

### Command line flags

| Flag | Effect |
|---|---|
| `-wait` | Stay in the foreground, logging to the terminal. |
| `-new-process` | Start a separate kubewing instead of opening a tab in the running one. |
| `-config <dir>` | Config directory (default `$KUBEWING_HOME`, else `~/.kubewing`). Also where `favorites.yaml` is written. |
| `-state <dir>` | Where kubewing writes `history.yaml`, `columns.yaml`, `clusters.yaml`, `kubeconfig-trust.json`, `update.json` and `kubewing.log` (default: the config directory). |
| `-garden <dir>` | The directory of the `gardenctl-v2.yaml` to read (default `$GCTL_HOME`, else `~/.garden`). |
| `-headless <addr>` | No window: serve the UI's backend over WebSocket (for development and tests). |
| `-version` | Print the version and exit. |

### Supported Kubernetes versions

kubewing is built against Kubernetes 1.37, and new Kubernetes releases are checked as they come out. It asks each cluster which resources and API versions it serves and uses the version the cluster prefers, so it works with older and newer clusters too, and custom resources need nothing extra. A cluster that lacks something shows that in place: without a metrics-server, for example, usage columns are empty and the status line says why.

Usage metrics (`m`) are read from `metrics.k8s.io/v1` where the cluster's metrics-server serves it, else from `v1beta1`.

Gardener shoots older than Kubernetes 1.20 aren't supported.

---

## 2. Basics: tabs, panes, sources

A window holds **tabs** (which you can put in **groups**); a tab holds **panes** in splits. Every pane shows one **source**: a context, a resource type, a namespace (or all), and optionally a label and field selector. On top of the source, the pane applies its **filters** (grep, CEL, hide healthy), a **sort**, and the resource type's **columns**.

Under the hood each pane is a *pipeline* (`source → stages → render`), which is why filters, jumps and back/forward all compose the same way.

### Opening a source: `⌘O`

`⌘O` opens the dialog for context, resource and namespace. It starts from the focused pane's view.

- **Context completion** searches the pane's kubeconfig contexts by name, with the same ranked suggestions and keyboard controls as the other fields. The list is reread each time the dialog opens. Pick **(current)** (or leave the field empty) to use that kubeconfig's current context.
- **Resource completion** ranks exact > prefix > substring > fuzzy matches over names, short names, singular and kind (`po`, `pdb`, `Deployment`). Suggestions show group, scope and short names, with the typed letters highlighted. A plural served by two groups (`machines`) completes to its qualified name (`machines.cluster.x-k8s.io`).
- **Namespace completion** lists the context's namespaces. Picking a context that sets a namespace prefills it. A cluster-scoped resource (nodes, say) has no namespace field; pick a namespaced one again and the field is back with the namespace the pane last used in that cluster (empty if that was all namespaces).
- Fields open with their value selected; the list opens as you type (or with `↓`). The closest match stays selected even when the typed letters are not consecutive. `⇥` completes, `⏎` completes and opens, `⌥↑`/`⌥↓` first/last suggestion, `Esc` closes the list, then the dialog. Text without a match still opens as typed (any resource, CRDs included).
- A jump's field selector and CEL filter (see [Navigating](#10-navigating-between-resources)) aren't carried into `⌘O`, since they wouldn't apply to another resource.

Resource and namespace completion comes from a per-context **catalog**, fetched in the background when you open a cluster or list a resource. Opening a cluster through `⌘⇧O`, including a recent entry, kubeconfig file or clipboard import, starts completion after any required trust review, before you pick the first resource. Browsing other contexts in `⌘O` does not connect to them or trigger logins. The catalog follows CRD and namespace changes and refreshes every 5 minutes. A partly broken discovery (an aggregated API down) or a forbidden namespace list shows a hint instead of failing.

**While a cluster is still loading**, the dialog lists what it's busy with, below the fields:

- **logging in with …**: the kubeconfig's credential plugin runs (`kubectl-gardenlogin`, `kubectl oidc-login`, `gke-gcloud-auth-plugin` …), with the seconds so far. When it takes long, it may be waiting for a login in your browser. A kubeconfig without a plugin doesn't have this step.
- **connecting to …**: the API server hasn't answered yet.
- **fetching resource types**: with a percentage and the number of API groups (`25% (12/48) API groups`) on clusters that list them one by one (before Kubernetes 1.27). Newer ones send all of them in one answer, whose size isn't known in advance: there it shows how much was received.
- **fetching namespaces**.

Each list completes as soon as it's there. You don't have to wait: `⏎` opens what you typed, short names included. The same steps show in the pane itself after `Esc`, and while a pane opens on a cluster that isn't connected yet; the command palette names the current one while a target's type has no completion yet. A cluster that's there quickly shows none of this.

### Command palette: `⌘P`

`⌘P` lists every command by name, with its key beside it, so you can run one without knowing (or having) a shortcut. It works from a table, a YAML view, a shell, a log tail and the menus, though not in a dialog's form (in the logs dialog, `⌘P` is **previous**) or the YAML editor. What's offered follows where you opened it: the table's commands from a table, the terminal's from a shell, and the row actions with the cursor row's labels and limits, as in the row menu (`⌘⏎`). An action that can't run right now (a delete on a read-only context) is listed greyed out, with the reason. Commands you ran in this session come first. Type to search: names, kubectl words (`desc`, `rm`, `pf`, `get -o yaml`) and the letters you type, fuzzy and highlighted, as in `⌘O`. Several words narrow it down, in any order: `tab close` finds **close tab**, `describe split` **describe in a split**.

A command that takes more continues in the same field. Each part you pick becomes a chip:

- **A target.** A row action acts on the cursor row, like its key, if you press `⏎` right away. Type a type and a name instead to act on any object: `describe po etcd-0`, `logs deploy/web -n shop`, `delete cm cfg --context dev`. Types complete as in `⌘O` (short names, kinds, groups), and names complete from the cluster, listed in the background with their namespaces (the pane's namespace first; `-n` lists one namespace, `-A` every one). The pane goes to that object, then the command runs on its row. `⌘←` goes back. An action the cursor row can't take (scale on a pod) is listed as needing a target. From a shell or log tail, the object opens in a split beside it.
- **A list.** `jump to…` lists the cursor row's `⌘J` entries, the owned scan and Observability Links included. `open cluster…` lists `⌘⇧O`'s clusters, `go to tab…` and `go to pane…` the tabs and panes by title, `back to…` and `forward to…` the pane's history, and `port-forwards…` the forwards to stop or reconnect. Type to narrow the list down, several words in any order here too. `⏎` with nothing typed runs the command itself (`open cluster…` opens its dialog).
- **Pipeline stages.** After `open <type>`, or on their own for the focused pane, `|` starts a stage: `| grep web`, `| find token`, `| labels app=web`, `| where o.spec.replicas > 1`, `| fields spec.nodeName=n1`, `| unhealthy`, `| sort -age`. A selector and CEL complete from the pane's objects, as in the filter bar. `⌘←` undoes the stages, like any other change of view.

Keys: `↑`/`↓` move. `⇥` takes the highlighted entry and stays, and `⏎` takes it and runs the line once nothing is missing. `⇧⏎` runs it in a split below, and `⌘⏎` in a new tab. `⌫` on an empty field takes the last chip back, its text ready to edit. `Esc` (or `⌘P` again) closes the palette. A kubectl line typed or pasted in one go becomes chips word by word. A word that doesn't fit (an unknown type) stays as text, with suggestions for it.

### Opening a cluster: `⌘⇧O`

`⌘⇧O` (File → Open Cluster…) opens another cluster in the focused pane, a split below or a new tab, without going through a terminal. (`⌘O` opens what's in a cluster, `⌘⇧O` a cluster itself.) It has one field and a list:

- **Empty field:** three groups, each under its header: **recent**, the clusters you opened recently (up to `clusters.recentLimit`, default 100, the latest first); **favorites**, your [favorites](#favorites-b) that aren't among them; **gardens**, your gardens. A cluster counts as opened once a pane showed it, whichever way it got there (launch, `⌘O`, `⌘⇧O`). The targets of your gardenctl sessions (each terminal's `gardenctl target`) are listed too, marked `session`, so the list isn't empty on the first day. `✕` forgets a cluster.
- **Collapsing a group:** `←` collapses the highlighted line's group (the highlight goes to its header), `→` expands it again. `⏎` or a click on a header toggles it. Each opening of the dialog starts with all groups expanded.
- **Typing** filters the list by shoot, project, garden, context name and kubeconfig file (`shoot--foo--bar` finds the shoot `bar` of project `foo`). A shoot is also found by its control plane's context name, which is its seed's once you've opened the control plane, so typing a seed's name also lists the shoots whose control planes you opened there. A favorite whose nickname matches always comes first, then a cluster whose name is exactly what you typed, then the rest, the most recently used first. When a line matches by a name it doesn't show, the line shows that name after where it lives, e.g. `· seed cc-ha-eu1`.
- **Pasting a Gardener dashboard URL** (or an API server host, or `garden/shoot--project--name`) shows what gardenctl's patterns make of it: the shoot (see the toggle below for its control plane and its `Shoot` resource in the garden). A dashboard URL of a project (no shoot) is the project in its garden.
- **A path** (`/…`, `~/…`) opens that kubeconfig file at its current context; `⌘O` then lists its other contexts.
- **The clipboard button** next to the field (tooltip "use kubeconfig from clipboard") reads copied kubeconfig YAML or JSON and opens its current context (or its only context if no current context is set). The usual trust review applies. The import stays in memory until kubewing quits; it is not saved to disk or the recent-cluster list. `⇧`-click opens a split, `⌘`-click a new tab. `⌘O` lists the imported config's other contexts.
- Drag its edges or corners to resize it; double-click one for the default size.

Each line reads, from left to right:

- **safety label:** the label of the [safety rule](#cluster-safety-rules) the cluster matches, as in the pane header, never cut short.
- **kind:** `◆` a garden, `◉` a shoot, `⛭` a control plane, `▣` a seed, `○` a context of a kubeconfig file (the line's card names it).
- **name:** the shoot, seed, project, garden or context, followed (dimmed) by
- **where it lives:** a shoot's `project @ garden`, a seed's or project's garden, a context's kubeconfig file (cut short at its start, so the file name stays visible), `gardenctl` for a garden (it comes from gardenctl's configuration, not a file). A gardenctl session's target is marked `session`.
- **★ and nickname:** a favorite's star and its nickname, if it has one.
- **when** you last opened it, at the right edge: `now`, `5m`, `3h`, `2d`, always shown in full.

When a line is short of room, where it lives is cut first, then the name. The highlighted line shows its buttons before the time: `✎` edits a favorite, `☆`/`★` stars or unstars, `✕` forgets.

Set `clusters.recentLimit` in Settings (`⌘,`) to keep and list up to 1–10,000 recent entries (default 100; `0` also uses the default). Saving or reloading applies it immediately; lowering it forgets the oldest saved entries. While `config.yaml` has an error, nothing saved is forgotten. The merged gardenctl targets share the list's limit; configured gardens and pasted target matches remain available separately.

`↑`/`↓` move, `⌥↑`/`⌥↓` first/last, `Esc` closes. Like a jump (`⌘J`), the highlighted cluster opens with:

- `⏎` (or a click) in the focused pane (`⌘←` goes back to what it showed). From a shell or log pane, it opens in a new tab instead.
- `⇧⏎` (or `⇧`-click) in a split below the focused pane (as `⌘D`).
- `⌘⏎` (or `⌘`-click) in a new tab.

The hints at the bottom of the dialog list these keys. The cluster opens with nothing listed and `⌘O` over it, in the cluster's namespace, to pick the resource (a [favorite](#favorites-b) opens in its namespace, and listing its resource right away if it has one). `Esc` there leaves the pane empty (its status line says **nothing listed**), and a click into it (or `⌘O`) picks later.

**Gardener shoot** (`⇥` cycles forward, `⇧⇥` back, or click the toggle at the bottom): a shoot is listed once, and opens as the **shoot**, its **control plane**, or **garden**: its `Shoot` resource in the garden, which opens the garden in the shoot's project namespace, listing `shoots` narrowed to that one shoot (as `⌘J`'s "shoot … in the garden"). Each opening of the dialog starts on the shoot. Recent entries and labels follow the toggle: opening a control plane also lists its shoot; opening the shoot in its garden lists the project in its garden.

Entries that can't be opened (a garden whose kubeconfig is missing) are greyed out, with the reason. Safety labels show already, as far as the name is known. Hovering a line shows a card (with **Copy all**) with everything about the cluster, one `key: value` per line: its safety label, type, context name (the name safety rules match on), garden, project, shoot, seed (for a shoot, once its control plane was opened), source (its kubeconfig file, or `gardenctl`), nickname, when you last opened it, and why it can't be opened. The hints at the bottom show in full the same way when they are cut short. `✕` on a shoot forgets both its shoot and its control plane.

#### Favorites: `⌘B`

Star the clusters you use often, give them a **nickname** (a short word you type in `⌘⇧O` to get there, e.g. `dv` for the dev landscape's garden) and say where they start.

- **Starring:** `⌘B` in the field (or `F2`, or `☆` at the end of the highlighted line) opens the line's favorite form above the list, with three fields:
  - **nickname:** one word of letters, digits, `.`, `_` and `-`, no two favorites with the same one (in any case); empty for none.
  - **namespace:** where it starts, `*` for all namespaces; empty: where the cluster starts anyway. A control plane always starts in its shoot's namespace.
  - **resource:** what it lists right away, e.g. `pods` or `deploy`. Without one, `⌘O` opens over the empty pane as usual, with the favorite's namespace filled in and the cursor in the resource field.

  `⏎` stars it, `Esc` cancels (nothing is starred), `⇥` moves between the fields.
- **Editing:** `⌘B` on a favorite (or `F2`, or `✎` on its line) opens its form again, with its values; `⏎` saves.
- **The list:** a favorite is marked `★` and stays where it is: the list keeps its order. A favorite you haven't opened recently (or whose recent entry you forgot with `✕`) is listed in the **favorites** group, after the recent clusters, before the gardens. A shoot is starred with its control plane: one line, one form, `⇥` in the field toggles as on any shoot.
- **Typing a nickname:** a favorite whose nickname matches comes first, above everything else: an exact nickname, then one starting with what you typed, then one with those letters in order. The highlight is on it, so `dv⏎` opens it.
- **Unstarring:** click `★` at the end of the highlighted line (or **unstar** in its form). The cluster stays among the recent ones; `✕` forgets only that.
- **From a pane:** `⌘B` in a table or YAML view (File → Add to Favorites…) opens `⌘⇧O` on the pane's cluster with its form, filled with where the pane is: its resource and its namespace (`*` when it lists all; not for a control plane). On a cluster already starred, the form keeps its nickname and takes the pane's namespace and resource the same way. A cluster imported from the clipboard can't be starred, as it isn't in a file.

Favorites are kept in `favorites.yaml` in the config directory (`~/.kubewing/`), not with the files kubewing writes for itself, so you can back it up, keep it with your dotfiles or take it to another machine. It holds no credentials, only what names a cluster: a Gardener target by its garden (as in gardenctl's config), project and shoot or seed, or a kubeconfig file and context, with `~/` for your home directory. On a machine without that garden or file, the favorite is greyed out with the reason. kubewing reads the file each time `⌘⇧O` opens, so your edits apply right away, and keeps your comments and order when it writes. A symlinked file is written where the link points. Problems (YAML that doesn't parse, a nickname used twice) show at the top of the dialog; while the file doesn't parse, kubewing doesn't write it.

```yaml
favorites:
  - nickname: dv
    garden: sap-landscape-dev
  - nickname: etcd
    garden: sap-landscape-live
    project: ops
    shoot: monitoring
    start: {namespace: kube-system, resource: pods}   # opens listing pods there
  - nickname: kind
    kubeconfig: [~/.kube/config]
    context: kind-kind
    start: {namespace: "*", resource: deploy}          # "*": all namespaces
```

**Shoot ⇄ control plane: `⌥⌘O`** (File → Shoot ⇄ Control Plane) switches the focused table pane from a shoot to its control plane, or back. The pane keeps its resource and filters. A control plane starts in the shoot's namespace on the seed, a shoot in all namespaces. Like a pick in `⌘⇧O`, it may ask you to log in, and `⌘←` goes back. It works on shoots and control planes opened with `⌘⇧O` or `⌘J`, also right after opening, with `⌘O` still over the empty pane (it then stays open over the other plane). It also works on clusters opened from a terminal with gardenctl's kubeconfigs (`gardenctl target`, then `kubewing`), as their kubeconfig says which shoot or control plane they are. On a seed, the shoot is the one whose namespace the pane shows (`shoot--<project>--<name>`), else the one whose control plane was opened there last (a pane on nodes, or on all namespaces). After opening a managed seed itself, for example by jumping from a seed row, it opens the control plane of the shoot backing that seed. Elsewhere it says so in the status line. The resolving message stays until the lookup finishes. If it fails, the current plane stays open and the error remains: click it for details, dismiss it with `×`, or press `⌥⌘O` to retry.

**Gardener targets.** kubewing reads gardenctl's config, `~/.garden/gardenctl-v2.yaml` (or `$GCTL_HOME/$GCTL_CONFIG_NAME.yaml`; `-garden` names another directory): the gardens, their kubeconfigs and contexts, and the `patterns` that turn a URL or name into a target. It's read anew each time the dialog opens. You need neither gardenctl nor its `target` command, but you do need what gardenctl's kubeconfigs need: `kubectl-gardenlogin` (shoots), and whatever the garden's kubeconfig uses (e.g. `kubectl oidc-login`), on your shell's `PATH` (see [Launching from the Dock or Finder](#launching-from-the-dock-or-finder)).

| Target | Opens | Context name | Namespace |
|---|---|---|---|
| shoot | the shoot, authenticated by gardenlogin | `<garden>/shoot--<project>--<name>` | all |
| shoot's control plane | its seed (a managed seed through its shoot, otherwise a provider mapping or the seed's login secret) | `<garden>/seed--<seed>` | the shoot's, on the seed |
| seed | the seed, as for a control plane | `<garden>/seed--<seed>` | all |
| project | the garden | `<garden>` | the project's |
| garden | the garden | `<garden>` | all |

- Picking one looks it up in the garden, which may ask you to log in (the garden kubeconfig's exec plugin, e.g. a browser for OIDC). The dialog stays open with **resolving…** until it's done; errors (no access, no such shoot) show in it.
- A shoot name without a project is searched in all projects. If it exists in more than one, the dialog lists them to pick from (`Esc` goes back).
- A value that several gardens' patterns match (`shoot--foo--bar` without a garden prefix, two gardens with the same patterns) is listed once per garden, where gardenctl would refuse it.
- The garden is one connection however many of its projects and lookups you open, so you log in once. A shoot's kubeconfig is built in memory and lives as long as kubewing runs: nothing is written to disk.
- A seed is a target of its own when a pattern names one (a `seed` group), a gardenctl session targets one, or `⌘J` opened it from a seed row. A seed and the control planes on it are one connection.

**Unmanaged seeds on GKE.** In `~/.kubewing/config.yaml` (`⌘,`), map a seed to its GKE cluster:

```yaml
gardener:
  unmanagedSeeds:
    - garden: landscape-x
      seed: seed-y
      gke:
        cluster: cluster-a
        region: europe-west1
        project: project-c
```

`garden` is the exact `identity` from `gardenctl-v2.yaml`, and `seed` is the exact Gardener seed name; neither is a pattern. Add one entry per garden/seed pair. GKE regional clusters are supported for now. Managed seeds still resolve through their shoots. Without a mapping, an unmanaged seed uses the kubeconfig in Secret `garden/<seed>.login`, then `garden/<seed>.oidc`.

Install the Google Cloud CLI and `gke-gcloud-auth-plugin` on kubewing's `PATH`. Sign in through the dialog described below, or run `gcloud auth login` in a terminal. The mapping uses the active gcloud account/configuration, including `CLOUDSDK_CONFIG` and `CLOUDSDK_ACTIVE_CONFIG_NAME` inherited when kubewing starts. It runs the equivalent of `gcloud container clusters get-credentials cluster-a --region europe-west1 --project project-c`, importing a private temporary kubeconfig and deleting it afterwards. Your existing kubeconfig and current context stay unchanged. Authentication uses the gcloud login, with automatic refresh by `gke-gcloud-auth-plugin`; no `gcloud auth application-default login` is needed. The usual kubeconfig trust review still applies.

The mapping works when opening the seed itself and when switching to any shoot's control plane on it. Save settings, then open the target or reconnect (`⌘⇧R`) to apply a changed mapping and fetch fresh cluster details. If gcloud asks for a fresh login, kubewing offers **Run gcloud auth login**. This opens an embedded terminal using the same gcloud configuration; complete the browser sign-in or terminal prompts, and kubewing retries the cluster operation once. **Cancel** stops the login and returns to the original error. You can also log in from an external terminal and retry. A failed configured provider lookup is shown as an error; it does not fall back to a login Secret. Garden lookups, including the ManagedSeed check, still require access to the garden.

### Where you are: the pane header

A pane's header names its cluster. On a Gardener cluster, instead of the context name, it shows where you are: the landscape (the garden), the seed beneath, and a colored badge for the **plane** you're looking at, followed by its name:

| Header | You're looking at |
|---|---|
| `live › seed aws-eu1 › ◉ SHOOT foo/bar` | the shoot `bar` of project `foo`, running on seed `aws-eu1` |
| `live › seed aws-eu1 › ⛭ CP foo/bar` | its control plane (CP): the shoot's namespace on the seed |
| `live › ▣ SEED aws-eu1 managed · shoot garden/aws-eu1 on seed root` | the seed itself, a managed seed: a shoot of project `garden`, whose own control plane runs on seed `root` |
| `live › ▣ SEED gke-01 unmanaged` | a seed registered with a kubeconfig of its own |
| `live › seed root › ◉ SHOOT garden/aws-eu1 is seed aws-eu1` | the shoot behind a managed seed |
| `live ◆ GARDEN project foo` | the garden, in project `foo`'s namespace |

- Each plane has a color of its own: shoot blue, control plane violet, seed brown, garden green. They're fixed, so they never clash with a safety rule's label and frame color (see [Safety](#16-safety)). The plane badge has round corners, the safety label (`LIVE`) square ones. A rule for a landscape (`*-live`) labels all its clusters.
- On a seed the pane's namespace decides: a shoot's namespace (`shoot--<project>--<name>`) is that shoot's **control plane**, any other namespace, or all, is the **seed**. Switching the namespace with `⌘O` switches the badge.
- A click on the landscape opens the garden (in the shown project's namespace), a click on a seed opens that seed, a click on a managed seed's shoot opens that shoot, all in the pane (`⌘←` goes back). A click on the **SHOOT** or **CP** badge switches to the other plane, as `⌥⌘O` does.
- In a narrow pane the landscape and seed are cut short first (`sap-l… › seed g… ›`); the badge always stays whole, and the shoot's name keeps as much room as it can.
- Hovering the header shows all of it: landscape, project, shoot, seed and what kind of seed it is, the namespace on the seed, and the context name.
- The YAML, diff, describe and editor views have the same header as their table (safety label, pane name, where you are, resource, namespace), followed by the object's path.
- The tab leads with the plane's mark too (`⛭ pods · shoot--foo--bar`), after the safety label (`LIVE · ◉ pods`).
- Whether a seed is managed or unmanaged shows on the seed itself; it's learned when kubewing opens it (it needs to know that to connect), so it costs no extra login. A shoot's or control plane's header names only the seed, to leave room for the shoot; hovering tells its kind once known.
- This works for clusters opened with `⌘⇧O` or `⌘J`, for gardenctl's kubeconfigs when kubewing was launched from a terminal (`gardenctl target`, then `kubewing`), and for a garden opened from its own kubeconfig. Other clusters show their context name, as before.

### The status line

At the bottom of every table pane: the connection state (a green dot and **connected** once the watch is synced), `N shown / M objects`, errors, why metric columns are empty (see [Metrics](#metrics-m)), the **record changes** toggle and **columns**.

While a pane's first list is still loading, the dot pulses and says **syncing**. For a large resource, listed page by page, it also shows how far the list got: `syncing 35% (1,500/4,213)`. The total is the API server's estimate, which it only gives for lists without a label or field selector, and only once the first 500 objects are in, so a small or filtered list just says **syncing**.

When a synced watch starts failing (the network is down, the API server is unreachable), the state turns red and says **disconnected**. The rows stay as they last were, and the watch keeps retrying with a growing pause (up to 30 s).

If opening a resource or switching contexts fails during API discovery, the first connection error appears directly in the pane and in the status line. The connection state says **disconnected**, and its pop-up shows the full error too. Use **Reconnect** (`⌘⇧R`) to retry after fixing the connection.

Click **connected**, **syncing** or **disconnected**, or press `⌃⇧?` (Ctrl+Shift+?) for the focused pane’s connection pop-up. Press the shortcut again to close it. It shows the context and API server, data received and sent, when data last arrived, and **Connected since**. The **?** button at the right of the last statistics row explains what they include; the **?** aligned below it on the **Reconnect** row explains that action. Each opens a separate help pop-up; clicking its **?** again hides it, and `Esc` closes the help first. Totals update every second while open and count bytes read and written on the current context’s API TCP connections, including discovery, lists, watches and log tails across panes and navigation history. Counting happens below TLS and decompression: HTTP headers, compressed payloads, and TLS handshakes and records are included, so even a read-only GET increases **Sent**. **Received** also shows the uncompressed response body size in parentheses, counted as data is read after decompression; this value excludes headers and protocol overhead. The main totals are TCP stream bytes, without TCP/IP packet headers, acknowledgements or retransmissions. Separate shell/exec and port-forward connections are excluded. Reconnect starts new totals. A source without an API connection (such as a demo tape) says statistics aren't available.

The pop-up also shows initial-list progress and the current error, if any. **Last data received** includes all traffic on those API connections, including watch bookmarks and protocol traffic: an old timestamp can be normal for a quiet cluster and doesn't by itself mean the connection failed. `Esc`, the close button, or a click elsewhere closes the pop-up.

**Reconnect** (`⌘⇧R`, the button in the connection pop-up, or File → Reconnect) doesn't wait for the retry: it drops the connection to the focused pane's context and lists every resource shown from that context again, over a fresh connection. Use it after the network comes back, or when a pane looks stuck while still saying connected. Panes keep their rows, filters and recorded history; whatever changed in the meantime shows as changes. Panes on that context whose open had failed open again. Shells, port-forwards and log tails keep their own connection.

Reconnect also rereads kubeconfig files, including ones opened from another terminal or through `⌘⇧O`. After changing an API server address or credentials in a file, use `⌘⇧R`; no app restart is needed. For Gardener targets opened through `⌘⇧O` or `⌘J`, it fetches current addresses, CA certificates and seed login configuration from the garden or configured seed provider; reconnecting a garden itself rereads its kubeconfig. The status line says **reconnecting…** while this runs, and the garden may ask you to log in. Existing connections don't pick up changes automatically, and changed settings may need a new trust review. A cancelled review leaves the existing connection running. If the refresh fails (the garden can't be reached, say), it reconnects with the kubeconfig it has, whose credentials may still work, and the status line says why the refresh failed.

Errors (a failed list or watch, a CEL filter failing on some objects, an action refused, such as a delete denied by an admission webhook) show their first line, wrapped to at most two lines. Metric and allocation failures have short **metrics issue · details** and **requests/limits issue · details** buttons, so long URLs do not crowd out the object count. Click an error or an ordinary status message to open its full text, with wrapping, scrolling, selection (`⌘C`) and **copy all**. The panel keeps the message while you read, even if the status hint expires. `Esc`, **×**, or a click elsewhere closes it. When client-go only says "the server rejected our request for an unknown reason", kubewing adds what the server actually answered and its HTTP status; metric errors also retain this full explanation.

**Past errors: ⚠.** A refused or failed action's error goes away after a few seconds, a failed list or watch's once it works again. Either leaves a **⚠** with the number of such errors in the status line. Click it to list them, the newest first, each with its time: read them again, select or **copy all**, and dismiss one with its **×** or all with **dismiss all**. Until then the ⚠ stays, also when the pane shows another resource or a YAML view (each pane keeps its last 50). Metrics, requests/limits and CEL filter problems aren't collected: they show as long as they last.

If a local credential plugin fails, connection errors also include the plugin's explanation and login instructions. A failed initial connection shows the full message directly in the pane, with selectable text and scrolling for long output. For example, expired GKE credentials can ask you to run `gcloud auth login` in a terminal. Follow the instructions, then use **Reconnect** (`⌘⇧R`); an existing watch also retries automatically.

If the gcloud login of a cluster that's already open expires (a GKE kubeconfig using `gke-gcloud-auth-plugin`), kubewing offers **Run gcloud auth login** in the window in front, once. After you sign in there, it reconnects the cluster. If you **Cancel**, the panes keep the error; **Reconnect** (`⌘⇧R`) offers the login again. While a login is pending, kubewing tries the credential plugin again only every 30 seconds, so a login in an external terminal takes effect within that time (or at once with **Reconnect**). Approving a kubeconfig's trust review permits its credential program to run, but does not log you in.

### Watches are shared

Every source is one watch (`as=Table;includeObject=Object`), so cells and objects always come from the same resourceVersion. Panes on the same source share that watch; it stops when no pane or navigation-history entry holds it.

### Everything in a namespace: `all`

The resource **`all`** lists every object of a namespace, of every type: config maps, secrets, claims, service accounts, roles and bindings, leases, custom resources … This is what `kubectl api-resources --namespaced -o name | xargs kubectl get` shows, not `kubectl get all` (which only covers pods, services, workloads, jobs and autoscalers). Events are left out: there are many, and they are about the other objects (`v` on a row shows its own).

- **Opening it:** `all` in `⌘O` (the first suggestion), with a namespace, which it needs. Or `⌘J` → **everything in shop**, from any row in a namespace or from a namespace row; `⌘←` goes back.
- **The table:** KIND (with its group where two groups serve the same kind), NAME, OWNER (the controller, else the first owner; `+2` more), AGE, DELETING (since its deletion was requested) and FINALIZERS, sorted by kind. Grep, CEL (on the metadata), sort, columns and splits work as anywhere: `/^Secret$` shows the secrets, `!^ConfigMap$` everything but the config maps, a sort on DELETING what's stuck in deletion longest.
- **Each row is its own type.** `⏎` shows the whole object, read when opened (so secrets are read only when you look at one), describe, edit, delete, events and `⌘J` work as in a pane of that type, logs and exec on pods.

**Listed, not watched.** A watch per type would be a hundred or more per namespace on clusters with many custom resources, so `all` is listed once: every type, at most 8 at a time. The status line says **listing 57/143 types** while it runs, then **listed 2m ago**.

- **Refresh: `⌘R`** (View → Refresh Listing, or a click on **listed …**) lists again, with the types the cluster serves now (a new custom resource is listed too). The rows stay until the new listing is complete, and what was added, removed or changed since the last listing is marked as in any pane. With **record changes** on, every listing is a moment to travel back to. A delete or an edit from the pane lists again on its own. **Reconnect** (`⌘⇧R`) lists again too.
- **Auto refresh:** a click on **auto refresh off** cycles through every 10s, 30s, 1m and 5m (and back to off). It runs while the pane is open.
- **Types it couldn't list** (forbidden, an aggregated API down) are counted in the status line (**3 not listed**); a click shows which and why. The rest is shown.

---

## 3. The table

A live table for any resource type, with kubectl's columns (taken from the server's Table output, so CRDs' printer columns work too).

### Moving around

| Key | Action |
|---|---|
| `j` / `k` (or `↓` / `↑`) | next / previous row |
| `PgDn` / `PgUp` | page down / up |
| `g` / `G`, `⌥↑` / `⌥↓` | first / last row |

The selection stays on its object while the table changes under it: pods coming and going above it, or a live sort value moving it, take the selection along, so a key you press always acts on the row you selected. A deleted object's row stays a few seconds, struck through and still selected; once it's gone, the row now at its place is selected. A new sort or filter starts at the top.

A cell whose text doesn't fit shows it whole as a tooltip. Table tooltips appear after hovering a cell for 100 ms. Move into a table tooltip to select text and copy it with `⌘C`, or click **Copy all**. Long details scroll inside the card. It stays open while the pointer is over the cell or card, or while dragging a selection; moving away closes it after a short delay. `Esc` closes it immediately until you leave and re-enter the cell.

**Pinning a tooltip:** click the pin at the top left of a cell's tooltip to keep it open, to watch a message that changes, such as a shoot's last operation or a condition. The pinned card stays where the tooltip was and follows its cell as the table updates, even when the row moves. Its header names the row and column and shows when the text last changed. It shows **not in view** with the last text it had when the row is scrolled far away or deleted. Drag the header to move it, or its corner to resize it. You can pin several cells at once and still hover other cells as usual. While you select text in a pinned card, its text holds still. Its pin, now filled, unpins and closes it, as does `Esc` while it has focus. Pinned cards hide while their pane's tab isn't shown or an object is open over the table. They close when the pane shows another list.

Last operation and error columns show the full details on hover: operation type, state, progress, descriptions, task IDs, error codes and update timestamps when present. Multiple errors appear as separate blocks. This also works for custom field columns reading `status.lastOperation`, `status.lastError` or `status.lastErrors`, including their subfields.

### Columns

`o` (or a right-click on the header, or **columns** in the status line) opens the column configurator for the pane's resource type.

- It lists every server column, `-o wide` ones too (marked `wide`; the **-o wide** switch shows or hides them all at once).
- `space` shows or hides a column; drag & drop or `⌥↑`/`⌥↓` reorders.
- `F2`, the pencil button or a double-click on a name renames a column. While renaming a custom column, `Tab` edits its field path or CEL expression; `Shift+Tab` returns to the name. Double-clicking the definition edits it directly. `⏎` accepts the current field; `Esc` cancels that edit. **OK** saves the changes.
- **Custom columns** take a field path (completed from the pane's live objects, one key at a time: `⏎` on a key with more below, such as `spec.`, goes on with its keys; `⌫` on that final `.` stops there, so `⏎` adds the key itself) or a CEL expression over `o` (keys with dots, such as labels, need CEL: `o.metadata.labels["app.kubernetes.io/name"]`). Each is typed as text, number, bytes or age. `⏎` in the add fields adds the column. An invalid expression is refused in the dialog.
- On nodes, **node-exporter** adds scalar metrics with completion for metric names, labels and collectors; see [Metrics](#metrics-m-requestslimits-m).
- `⌫` removes a custom column from the list.
- `⏎` saves (in the add fields: once they're empty, e.g. right after adding a column). Columns belong to the **resource type** (`pods`, `deployments.apps`), in every context: every pane of that type follows at once.
- **reset columns** goes back to the server's defaults (so new server columns, e.g. after a CRD upgrade, show again).
- Drag its edges or corners to resize it; double-click one for the default size.

In the table itself:

- **Relative times:** date columns, including custom resources’ start and finish times, update automatically while live and stay fixed at the selected time in history. A date in the future reads as how long until it (`in 5d`). Fixed durations stay unchanged, and so do custom resource columns that hold a timestamp as text (an expiry, a next run): they show the timestamp, as kubectl does. When the server supplies only a rounded age, the ticking value starts with that precision.
- **Sort:** a click on a header sorts by it (ascending, again for descending, a third time back to namespace/name order). Numbers sort as numbers, numbered names naturally (`shoot-2` before `shoot-10`, also in the default namespace/name order), ages by time (youngest first), durations such as `5m` or `2d3h` by length; empty and `<unknown>` cells go last. The sort belongs to the pane (and its back/forward history), not to the type.
- **Move:** dragging a header moves its column (saved for the type).
- **Resize:** dragging a header edge resizes; a double-click fits the column to the visible rows. Widths are saved for the type; **reset widths** goes back to defaults.

Columns and widths are kept in `columns.yaml` across restarts. Changing columns keeps the watch and its diff state.

**Status colors.** Cells that tell a state color their text when it needs attention, like [kubecolor](https://github.com/kubecolor/kubecolor) does for kubectl, but only where the column means a state (`False` in READY, not in SUSPEND):

| Column | Orange (wait) | Red (broken) |
|---|---|---|
| STATUS, PHASE, CONDITION | `Pending`, `ContainerCreating`, `Init:0/2`, `Terminating`, `Unknown`, `NotReady`, `SchedulingDisabled`, `Released`, `Suspended`, `progressing` | `Failed`, `Error`, `CrashLoopBackOff`, `ImagePullBackOff`, `CreateContainerConfigError`, `OOMKilled`, `ExitCode:1`, `Evicted`, `Lost`, `Denied`, `unhealthy` |
| READY | fewer ready than expected (`1/2`, `0/1`: not for completed pods); `Unknown` | `False` |
| AVAILABLE, HEALTHY, APPLIED, SYNCED, ESTABLISHED, a shoot's APISERVER, CONTROL, NODES, SYSTEM, OBSERVABILITY | `Unknown`, `Progressing` | `False` |
| PROGRESSING | `True` | |
| LAST OPERATION (shoots) | `Processing`, `Pending` | `Error`, `Failed`, `Aborted` |
| TYPE (events) | `Warning` | |
| Metric percentages (`%CPU`, `%MEM`, `%CPU/R`, `%MEM/L`, `%CPU REQ`, `%PODS` …, see [Metrics](#metrics-m)) | from 70% | from 90% (also above 100%) |

- A list such as `Ready,SchedulingDisabled` takes its worst part.
- Only the text is colored: the background stays the [keyed diff's](#the-keyed-diff). A pod that just started crash-looping shows red text on the "changed" highlight. A deleted row stays struck through.
- Healthy states (`Running`, `True`, `2/2`) stay in the normal text color. A theme can color them too, with the `ok` token (see [Themes](#themes)); `warn` and `bad` are the orange and the red.

### Metrics: `m`, requests/limits: `⇧M`

`m` shows the CPU and memory usage of pods and nodes as columns, like `kubectl top`, plus node-exporter metrics on nodes, and hides them again. `⇧M` does the same for what the pods on each node request and are limited to, like `kubectl describe node`. Like **-o wide**, it applies to the resource type: every pane of pods (or nodes) shows them, in every context, and they stay across restarts. They're off by default. The first time they're turned on, they're placed right after NAME, as narrow as their numbers. Moved and resized, they keep it: turned off and on again (`m` or the switch), they come back where they were, in their order and widths (right after NAME if the column they followed is hidden by then). Each group keeps its own place. The column configurator lists them marked `metrics` or `requests/limits`, with a **metrics** and a **requests/limits** switch that show or hide a group at once; they can also be shown, hidden and moved one by one.

| Kind | Columns |
|---|---|
| Pods | `CPU` (millicores, as `kubectl top`), `%CPU/R` and `%CPU/L` (of the pod's requests and limits), `MEM`, `%MEM/R`, `%MEM/L` |
| Nodes | `m`: `CPU`, `%CPU` (of the node's allocatable), `MEM`, `%MEM`, `LOAD1`, `LOAD5`, `LOAD15` (node-exporter). `⇧M`: `%CPU REQ`, `%CPU LIM`, `%MEM REQ`, `%MEM LIM`, `%EPH REQ`, `%EPH LIM` (ephemeral storage), what the pods on it request and are limited to, of its allocatable (kubectl describe node's "Allocated resources"); `PODS` and `%PODS`, the pods on it and their share of the pods it allows (a node with room left takes no more pods once that's full); `%<resource> REQ` for extended resources and huge pages (`%nvidia.com/gpu REQ`, `%hugepages-2Mi REQ`), offered only once a node of the context has some (their limits always equal their requests) |

- The usage comes from the cluster's metrics-server (its `v1` API where it has one, else `v1beta1`). It is read every 15 s, and only while a pane shows a usage column; panes on the same source share the reads.
- A pod's requests and limits are counted as the scheduler and kubectl count them: its containers summed, sidecars added, an init container as the larger of it and the rest (it runs alone), pod-level resources and the runtime's overhead included. A node's are the sum over its pods that haven't finished; a pod without a limit adds nothing to the limits, so they can be below what the node may really use (and above 100%: overcommitted).
- The nodes' requests and limits follow the pods live (one watch of the context's pods, while a pane shows such a column), and need no metrics-server. They're separate from `m` because they list every pod of the context first, which takes a few seconds on a big cluster: meanwhile the status line says **loading requests/limits…**. If the pods can't be listed (no permission across namespaces), the status line says why.
- `metrics.gauges` in `config.yaml` selects `segments` (the default: rounded segmented bars), `dial` (a compact circular gauge), or `text` (whole-number percentages). Both gauge styles use green for the lower 70% of the scale, orange from 70–90%, and red from 90–100%, with the unused portion muted. Hover a cell for 250 ms for its whole-number percentage in a tooltip without copy controls; it disappears immediately when the pointer leaves the cell. Values above 100% fill the gauge and add a red `+` (`++` above 200%), with the full value in the tooltip. Absolute CPU and memory values stay as text. Text mode colors percentages orange from 70% and red from 90%. Saving applies to open panes immediately. Use `segments` or `text` in place of the old `true` or `false` settings.
- Percentages are cut off, not rounded, as in kubectl. They sort as numbers in every display mode, and grep and copy use the numeric text. Double-click a gauge to select and copy its percentage. A pod without metrics yet (pending, just started) sorts last. An unavailable percentage shows `—` with gauges enabled, or an empty cell with them disabled; zero has an empty bar or dial. Percentages are also unavailable if the pod sets no requests (or limits), or if the node has none of the resource (no ephemeral storage in its allocatable, a node without GPUs).
- New values don't count as a change: no marker, nothing recorded. In time travel the metric values are unavailable, since past values aren't known.
- Without a metrics-server (or without permission to read it) usage values are unavailable and the status line says so.
- Other resource types have no metrics: `m` says so.

**Node-exporter.** The node metrics toggle includes `LOAD1`, `LOAD5` and `LOAD15`: the host's 1-, 5- and 15-minute load averages, displayed as numbers, not percentages. No Prometheus server is needed. By default, kubewing lists ready pods in `kube-system` matching **both** `component=node-exporter` and `origin=gardener`, associates each with `spec.nodeName`, and reads `/metrics` on port `16909` through that pod's Kubernetes API proxy. It uses the existing kubeconfig and needs `list` on those pods and `get` on `pods/proxy`. The API server must be able to reach the exporter.

Scrapes run every 30 s while a node-exporter column is shown, with four requests at once and a 5 s timeout per request. Panes in the same cluster share discovery and scrapes; only nodes in their sources are requested. Discovery repeats each poll to follow pod replacements. Missing exporters, failed requests, and missing or ambiguous samples leave the affected values unavailable and explain why in the metrics hint; values from other nodes and sources still work.

To add a metric, open the node column dialog (`o`), choose **node-exporter** as the column source, and enter a column name and metric. Completion offers metric names with their descriptions, label names and values, and optional collector names. Type to filter, `↓` to browse, and `Tab` or `Enter` to accept a suggestion. Choose **number** or **bytes**, add any label filters, then **add metric column** and **OK**. For example, `node_filesystem_avail_bytes` with `mountpoint = /` and **bytes** shows free space on the root filesystem. A row's **edit** button changes its definition; double-click its description or press `Tab` while renaming to edit it with the keyboard. Changes stay in the dialog until **OK**; **cancel** discards them.

Completion samples up to three ready exporters for nodes loaded in the pane, fetching all enabled collectors once per dialog. **refresh metrics** fetches suggestions again. The sample may not cover every metric or label value in the cluster; manual entry also works when discovery fails. Custom definitions are stored under `types.nodes.nodeExporter` in `columns.yaml`, across panes, clusters and restarts. Hiding a column, including with `m`, keeps its definition; removing it or **reset columns** deletes it when saved.

`metrics.nodeExporter` in `config.yaml` configures the namespace, label selector, port, path, interval, timeout, concurrency and base available columns (see the settings editor's reference). Its `columns` replaces the default catalog; `columns: []` removes those base columns, while custom definitions from the dialog remain available. Base definitions are edited in settings, and custom definitions in the column dialog. Neither depends on visibility. Settings changes apply to open node panes when saved or reloaded. For example, keep the load averages and offer an additional memory column:

```yaml
metrics:
  nodeExporter:
    columns:
      - {name: LOAD1, metric: node_load1, collector: loadavg}
      - {name: LOAD5, metric: node_load5, collector: loadavg}
      - {name: LOAD15, metric: node_load15, collector: loadavg}
      - {name: MEM AVAILABLE, metric: node_memory_MemAvailable_bytes, collector: meminfo, type: bytes}
```

Choose and arrange these columns in the ordinary column dialog, or toggle them with `m`. `type` is `number` (default) or `bytes`; `labels` optionally selects a sample, e.g. `{mountpoint: /}` for a filesystem metric. Exactly one sample must match per node. `collector` is optional: when every requested column names one, the scrape requests only those collectors. These are exported scalar values, not PromQL: counters show their cumulative totals, and rates or historical queries are not calculated.

**Events** get real timestamps: LAST SEEN and FIRST SEEN (`-o wide`) are taken from the event object as kubectl picks them, shown as ages that tick and sort by the exact time. An events pane starts sorted by LAST SEEN, newest first.

**Pods** show RESTARTS as kubectl does, `3 (5m ago)`. The "ago" ticks: it counts from the last restart of any of the pod's containers. The column sorts by the number of restarts and is marked changed only when the pod restarts again.

### Hide healthy

`h` (or the **hide healthy** checkbox in the pane header) hides what needs no attention:

| Kind | Healthy means |
|---|---|
| Pods | Running, every container ready (sidecars included; completed init containers ignored) |
| Deployments, StatefulSets | `observedGeneration` is current, and current, updated, ready and available replicas all equal `spec.replicas` |
| ReplicaSets | the same, without "updated" |
| DaemonSets | scheduled, updated, ready and available all equal desired; none misscheduled |
| Jobs | the `Complete` condition is True |
| Nodes | the `Ready` condition is True and the node isn't cordoned |
| PersistentVolumeClaims | Bound |
| ManagedResources (Gardener) | `observedGeneration` is current; `ResourcesApplied` and `ResourcesHealthy` are True, `ResourcesProgressing` is False |
| Gardener extension resources (`extensions.gardener.cloud`: Infrastructure, Worker, …) | `observedGeneration` is current and the last operation succeeded |
| Shoots, Seeds | `observedGeneration` is current, the last operation succeeded and every condition is True |
| Machines (`machine.sapcloud.io`) | Running |
| Etcds (`druid.gardener.cloud`) | ready |

Anything terminating stays visible. Other kinds have no checkbox; its tooltip says what it hides. It's evaluated live: an object that becomes healthy drops out, one that stops being healthy comes back.

What counts as healthy is configurable per kind, for your own resources too: see [`health.yaml`](#healthyaml).

### Selecting and copying

- **Text in a cell** selects as in a text field: double-click a word (a name, IP, image or `key=value` counts as one word), triple-click the whole cell, or drag over part of it. `⌘C` copies the selection. An age cell is always selected whole and copies its timestamp (`2026-01-01T10:00:00Z`), not `5m`. `Esc`, a click elsewhere or another row clears it; a live update to the cell drops it too (and `⌘C` then says so rather than copying something else).
- **`⌘C` without a selection** copies the selected row's name; with rows marked, their names, a line each.
- **`⌘⇧C`** copies any other cell: a picker (**copy cell(s)**) lists the whole row first (tab-separated, so it pastes into spreadsheet columns), then the row's columns with their values. `j`/`k` move (up from the first entry goes to the last, down from the last back to the first), `⏎` copies, `Esc` or a click elsewhere cancels. The column copied last is highlighted again, so `⌘⇧C ⏎` copies the same column of the next row. A right-click on a cell → **copy cell(s)…** highlights the cell clicked.
- **With rows marked**, `⌘⇧C` copies from all of them: the picker (**copy cells of 3 rows**) shows the first marked row's values with how many more follow (`web-0 … +2`), and copies the chosen column of every marked row, a line each, in table order. The whole row copies a tab-separated line per row, so they paste into spreadsheet rows.

A double-click doesn't open the YAML; `⏎` or `y` does.

### Marking rows

Some actions work on many rows at once: copy name, label, annotate, scale, rollout restart, delete, and debug container. Mark the rows first:

| Key | Marks |
|---|---|
| `⇧↓` / `⇧↑` (`⇧J` / `⇧K`) | from the anchor to the cursor, as the cursor moves; moving back towards the anchor unmarks again |
| `⇧PageDown` / `⇧PageUp`, `⌥⇧↑` / `⌥⇧↓` | a page, or up to the first / last row |
| `⇧`-click | from the anchor to the row clicked |
| `Space`, `⌘`-click | toggles one row; it becomes the anchor |
| `⌘A` | every row shown |
| `Esc` | clears the marks (after a cell's text selection) |

Marked rows have a blue tint and a bar on their left edge, and the status line counts them (**3 marked**). Only live rows that are shown can be marked: a mark goes away when a filter hides its row or the object is deleted, so an action never hits a row you can't see. Opening another resource or namespace starts with no marks.

With rows marked, the multi actions act on them, not on the cursor row (unless it's marked too); everything else (YAML, edit, describe, exec, jump …) stays on the cursor row. The row menu (`⌘⏎`) shows which: its header reads **3 marked · cursor on web-0**, the multi entries say how many they act on (**delete 3…**), the others name the cursor row. A multi action that fits only some of the marked rows (scale: workloads; rollout restart: deployments, stateful sets, daemon sets; debug: pods) skips the others and says so; if it fits none, the entry is disabled (or left out, when the cursor row's kind doesn't have it either). A right-click on a row that isn't marked clears the marks first, so the menu is for that row alone.

- **Copy name** copies the names, a line each.
- **Copy cell(s)** (`⌘⇧C`) copies a column of every marked row, a line each, or the whole rows (see [Selecting and copying](#selecting-and-copying)).
- **Label / annotate**: one dialog for all. It lists every key of the marked rows, with how many rows have it (`app=web 3/3`) and its value if they all share it (else how many values). The changes go to each row. Setting a key to the value all rows already have is no change. A key that differs, or that only some rows have, can be set or removed (`key-`).
- **Scale**: one number for all, each row's current replicas listed.
- **Rollout restart**: always confirmed, listing the workloads.
- **Delete**: always confirmed, listing the objects; its [options](#delete) apply to each.
- **Diff**: in a [rollout history](#rollout-history), exactly two marked revisions diff against each other.
- **Logs**: one tail over the pods of every marked row (see [Logs](#12-logs)).
- **Debug container**: one dialog for all pods, at most 8. The target is empty for each pod's own default container, `-` for none, or a container every marked pod has. Each pod gets its debug container in a pane of its own, all in a new tab named **debug ×N**, stacked one below the other (more than 3: in two columns).

Each object still gets its own safety check, its UID precondition and its own request (at most 8 at once). The confirmation, if the context's rule asks for one, is one for all, and names the objects. With a `strict` rule you type the number of objects instead of a name, and a delete of more than 20 objects always asks for their number. Afterwards the status line says how many went through and names the first failures (`deleted 4 of 5 objects — web-2: forbidden`). The marks stay, so the failed rows can be retried; after a delete that removed every marked row, they're cleared.

---

## 4. Filtering

A pane's header has one **search button** (`/`, or a click). It opens a search field in one of four modes: [grep](#grep-) (the default), [full YAML](#full-yaml-search-), [label selector](#label-selector) and [CEL](#cel). The mode shows as a chip in front of the text.

- **Changing the mode:** click the chip, or `⇧⇥` from the text to it and `↓`/`↑`. The list shows what each mode matches. `⏎` or a click picks one, `Esc` goes back to the text. The text stays: what you typed as grep becomes the full-YAML search, say. Modes other fields use are greyed out.
- **More fields:** a field holding a filter stays. After the fields, the button becomes **add** (loupe and +): click it, or `⇥` to it from the text and `⏎`. The new field starts as grep, or the first mode not in use, so up to four filters apply together. With all four in use, it goes.
- **Back to a filter:** `/` goes back to the field used last, with its text selected (typing replaces it, `→` keeps it). A click on a field works too, as does the menu bar (**View → Search Full YAML / Filter by Labels / Filter by CEL**) or `⌥/` for the full-YAML search, adding the field when it isn't there.
- **Removing a filter:** empty its field. It goes once you leave it (`⌫` in the empty field removes it at once and goes to the field before). With no filter left, the search button is back.

Filter changes keep the watch and the diff state. `⏎` and `Esc` go back to the table from any of the fields. The relationship tree and RBAC views have the same button, for their grep only.

### Grep: `/`

Matches the rendered row text, applied as you type, fzf-style:

| Syntax | Meaning |
|---|---|
| `etcd main` | rows containing both terms |
| `!x` | rows not containing `x` |
| `^x` / `x$` | a cell starts / ends with `x` (`^Running$`: exactly) |
| `a \| b` | either (`etcd pending \| ^crash`: etcd, and one of the other two) |
| `"a b"` | one term with a space |
| `\!` `\^` `\$` `\|` | literal characters |

A negated term or an alternative after `|` applies once it's finished (a following space, `⏎`, or leaving the field), so the table doesn't blank and refill while you type `!c`, `!co`, … `Esc` restores the grep the field had when it got focus. Matches are highlighted in the cells. Age columns are matched as timestamps (and not highlighted).

### Full-YAML search: `⌥/`

Grep matches what the row shows; the full-YAML search matches the **whole object**: every key and value in its YAML, `spec` and `status` included (`⌥/`, or **View → Search Full YAML**). It has the same syntax as grep (`nginx !1.27`, `^web$`, `a | b`) and applies as you type, a term matching a key or a value (`^x` / `x$` anchor to either).

- **Its field:** `⌥/` goes to it, adding it to the other filters, which all apply together (or pick **yaml** with a field's mode chip). It stays while it holds a search, and goes once emptied, as every filter does.
- **MATCH column:** while it's on, the table shows where each row hit: how many hits, then the first as `path: value` (`3× spec.containers[name=web].image: nginx:1.25`). Hover it for all the hits. It sorts like any other column (by the count), and goes with the search.
- **Where it goes:** right after NAME. Drag it elsewhere and it stays there, for all panes of the resource type, the next search too (it follows the column it was dropped after).
- **In the YAML** (`⏎` on a row), the hits are highlighted and the view opens on the first one. `n` and `⇧N` go to the next and previous one (or the arrows above the YAML, which count them: `hit 2 / 5`). On a hit, `=` and `!` [filter by its field](#filtering-from-the-yaml) as usual.
- **Not searched:** `metadata.managedFields` and the `kubectl.kubernetes.io/last-applied-configuration` annotation, which would match nearly everything. A secret's values are matched as stored (base64), not decoded.
- It searches the objects the pane has loaded, after the label selector and CEL, so narrow with those first on big sources. In a namespace's everything listing (`all`), that's only what the listing read.

### Label selector

Kubernetes' syntax, sent to the API server (so it narrows what's loaded):

| Example | Meaning |
|---|---|
| `app=web`, `app!=web` | equals / not equals |
| `env in (prod, staging)` | one of |
| `env notin (dev)` | none of (also objects without `env`) |
| `env`, `!env` | has / doesn't have the label |
| `app=web, env in (prod, staging)` | commas AND |

### CEL

A [CEL](https://cel.dev) expression over the object `o`, for what a selector can't express. It runs in kubewing on the loaded objects, so narrow with the label selector first on big sources.

```
o.metadata.labels.app == "web" || o.metadata.labels.tier == "db"
o.metadata.labels.app.startsWith("web-")
o.metadata.name.matches("^web-[0-9]+$")
o.status.containerStatuses.exists(c, c.restartCount > 3)
o.metadata.annotations["example.com/owner"] == "team-a"
```

A missing field simply doesn't match (lists mix shapes); other evaluation errors show in the status line. `↑` in an empty CEL field recalls recent filters for the resource type.

### Drafts and completion (labels and CEL)

Label selectors and CEL are **drafts until `⏎`**, since a half-typed value (`app=et`) would match nothing. While you type, the table stays as it is and the field shows what the draft would give (`→ 2 / 3`; `≥` when a wider selector may match objects not loaded yet), or why it can't apply (a parse error with a caret, "not a bool"). `⏎` or leaving the field applies; an invalid draft stays, red, with the reason as tooltip. Empty + `⏎` clears. `Esc` drops the draft.

Both fields complete as you type, and `↓` opens the list anywhere (in an empty field: what can start it). `⇥` completes; `Esc` closes the list, a second `Esc` leaves the field.

- **CEL** completes field paths from the pane's live objects (`o.status.` → the keys found there, with type and how many objects have them), also inside `exists(c, c.…)`. A key that isn't an identifier goes in as `["app.kubernetes.io/name"]`; typing `["` completes keys too. After a field and a space it offers the operators that fit its type (strings get `==`, `!=`, `in […]` and comparisons, which also order RFC 3339 timestamps; bools `&&`/`||`). Common functions complete too.
- **Labels** complete label keys (with counts), then operators, then a key's values (most common first). Keys and values come from the objects matching the selector's *other* requirements, not the applied selector: with `app=web` applied, `app=` still offers every app.

### Filtering from the YAML

In an object's YAML view, `=` on a line filters the pane by that field's value and `!` by "not this value" (objects without the field included). Fields inside lists become `exists()`.

---

## 5. Watching changes

### The keyed diff

The table marks what changed since it opened, keyed by object UID, not by screen position (so re-sorting never shows bogus changes):

- **changed cells** are highlighted,
- **added** and **deleted** rows are marked (a delete and recreate under the same name is a removal plus an addition),
- **"changed, not visible"** marks a row whose object changed outside the shown columns.

AGE never counts as a change. Noise is ignored: `resourceVersion`, `managedFields`, heartbeats (`lastHeartbeatTime`, lease renewals) and no-op relists. Add your own ignore rules in `config.yaml` (`diff.ignore`).

### Record changes

By default each view only keeps an object's previous version, enough for "what changed last". **Record changes** (the status line's **⏸︎ record changes**, or `⇧R` in the table) keeps every version of every object of the source, so you can step through versions and travel back in time.

- It belongs to the source: all panes on that source follow.
- Two icons beside the red **● recording** (once stopped, beside **recorded 14:02:10–14:10:02**) lead to what it's for: the clock goes into the [past](#6-time-travel) (lit there, a click is back to live), the list opens the [change log](#change-log-c) (lit while it's open, a click goes to it).
- **Stopped** (`⇧R` again), what was recorded stays to look at: time travel, the CHANGES column, the change log, field history and the versions of a diff keep showing it, and the status line says **recorded 14:02:10–14:10:02**. Switched on again, a new recording replaces it: it doesn't go on, as everything that changed in between would look like one change.
- `⌃⇧R` drops the recording, running or stopped, and frees its memory (also the **✕** beside a stopped one, **drop the recording** in the command palette, and **View → Drop Recording**). Closing the last pane on the source does too.
- It's off by default because it costs CPU per event.
- History is kept in memory within a global budget (`history.budget`, default 512Mi). Past it, the oldest changes go first, across all objects, so every object reaches back equally far. Deleted objects stay as long as their changes would; many short-lived ones (a job's pods, say) use up the budget sooner, so the history then reaches back less far. The timeline shows the source's history size against the budget.

With history recorded, the row menu's diff entry says how many changes there are to step through ("diff changes (7)").

### Which rows change most? `c`

While something is recorded, the table has a **CHANGES** column: how many updates each object got since recording began, with small bars showing when they came, from the start of the recording to its newest change (the timeline's span). It comes with every new recording and goes when that's dropped. `c` hides it, or shows it again; with nothing recorded yet, `c` starts recording.

- A click on its header puts the busiest rows on top.
- Each bar is a tenth of that span; its height compares it with this row's own busiest tenth, not with other rows (the number does that). A thin line is none.
- Hovering a cell says what the tallest bar stands for and lists the fields that changed, the most frequent first, each with how often (`31× status.conditions[type=Ready].status`).
- A dot means no update since. An object being added or deleted isn't an update, and ignored noise doesn't count. Once the history budget is used up, the count reaches back as far as the history does.
- In time travel it still counts the whole recording, so rows sorted by it stay in place while you step.
- Once recording is stopped, the cells keep what was counted until then.
- It's a column like the others: drag its header, or move, rename (`F2`) and hide it in the column configurator (`o`), which lists it also while nothing is recorded (marked **while recording**). Place, name and width stay for the resource type. Hidden, it's back with the next recording. Hiding it doesn't stop the recording (`⇧R` does).
- A grep doesn't match its counts.

### Change log: `⇧C`

`⇧C` in the table opens a list of **what changed** in a pane below it, the newest first: a line per change of the table's rows with the time, the object and its first changed field, old and new value (and how many more; hover for them), or **added** / **deleted**. It starts recording if nothing is recorded yet, and follows the recording.

It's a pane like any other: move, resize, maximize or name it, or give it a tab or a [window](#panes) of its own; the pane keys switch between it and the table. With the log open, `⇧C` goes from one to the other.

| Key | Action |
|---|---|
| `j` / `k`, `PgDn` / `PgUp`, `g` / `G` | move in the log |
| `⏎` (or a click) | the table as it was at that moment ([time travel](#6-time-travel)), with the object's row selected; the log keeps the keys |
| `o` | only this object's changes; again: all rows' |
| `t`, `←` / `→` … | time travel's keys move the table; the log marks the moment shown |
| `⇧R`, `⌃⇧R` | stop or start the recording, drop it |
| `Esc` | close it |

- The table's filters apply: it lists the changes of the rows shown now, and of objects deleted since whose last state matches them.
- Lines later than the moment shown are dimmed.
- It loads more as you scroll, up to the newest 10,000 changes; a filter in the table narrows them further back.
- It belongs to the table it was opened from. When that shows something else, the log still lists the old one's changes, and works again once you're back there (`⌘←`). When the table closes, the list stays as it was.

---

## 6. Time travel

`t` in the table shows the pane **as it was**, at the newest change (without a recording one starts; the timeline begins then).

The status line becomes a **timeline**: the recorded span, a tick per change of the pane's rows, and the moment shown. The selected row's ticks stand out. The header turns accent and shows **⏸ 12:03:14**.

Above it stands **what changed** at that moment: the row, its first changed field with the old and new value, and how many more fields and rows changed with it. Hover it for all of them; a click on the row's name selects the row. The table scrolls to the row if it's out of view.

| Key | Action |
|---|---|
| `←` / `→` | previous / next change |
| `⌥←` / `⌥→` | previous / next change of the selected row |
| `⇧←` / `⇧→` | one minute back / forward |
| `Home` | start of the recording |
| `t`, `Esc`, `End` | back to live (also a click on the header badge) |

A click on the timeline goes to that moment.

`NODE column: n1 → n2` as the change means that only a table column of the server changed: it shows something kubewing ignores as noise (such as a field in `diff.ignore`).

- Every row is the object **as it was** then: deleted ones are back, later ones are hidden. Filters, sort and columns apply to the past objects.
- The marks show what the change at that moment did, whichever way you got there: changed cells, added and deleted rows, and **"changed, not visible"** for a change outside the shown columns. Between two changes they show the last one before the moment.
- Ages count from the moment shown and don't tick.
- Live changes keep arriving meanwhile, counted as "+n since" you went into the past (of the rows shown, without ignored noise, as on the timeline), so going back is instant.
- The detail view shows the version current at that moment, diffed against the one before, with the timeline at its bottom.
- Each pane has its own moment.

### When did this field change? `⇧H`

`⇧H` on a line of the YAML (or the diff's right side; also **history of this field** in the right-click menu) lists the field's values over time. `⏎` on a value takes the table to that moment; `Esc` goes back to the YAML. The YAML header says when history is available. Drag its edges or corners to resize it; double-click one for the default size.

---

## 7. Looking at an object

### YAML view

`⏎` (or `y`) shows the row's YAML in place of the table, in a read-only editor. It's a step in the pane's history: `Esc` goes back to the table, with its row and scroll as they were (`⌘→` there comes forward again).

`⇧⏎` opens the YAML **in a split to the right** instead, to compare (another `⇧⏎` from the table adds another one). `Esc` at its top closes it.

- A split is pinned to its object. Its **follow** checkbox makes it show whichever row is selected in its table.
- It shares the table's watch, so it stays and keeps updating when the table closes or shows something else (following then stops; the header says why).

In the object view: `⌘F` finds, `w` toggles wrapping of long lines. The editor wraps the same way, and `⌃W` toggles it there (`w` is text in the editor), for both. The toggle holds for the session; `editor.wrap: false` in `config.yaml` starts with wrapping off (on by default). The cursor moves as in VS Code: `⌥←`/`⌥→` a word (`⇧` selects), `⌘←`/`⌘→` start/end of line, and `⌃←`/`⌃→` fold/unfold the section at the cursor (in the editor too). A held `Esc` (key repeat) stops at the top of an object view; only a fresh press leaves it.

**Links:** web addresses (`http://`, `https://`) in the YAML, a describe, a decoded value or the editor are underlined: in an annotation, a shoot's `status.advertisedAddresses`, a kubeconfig's `server`. `⌘`-click on one (or the link in its hover) opens it in your default browser.

Live updates keep the find popup focused, with its search text and selection intact. Press `f` or click **f: freeze** among the commands on the right above the YAML or diff to hold the displayed snapshot while inspecting it. While paused, the command reads **f: unfreeze**; click it or press `f` again to refresh immediately and resume updates. In the find popup, `f` stays text. Switching between live YAML and diff keeps the freeze; choosing another object or history version, switching to describe, closing the object, or entering edit clears it. The table's watch continues. The editable view already keeps your draft stable while the resource changes.

The YAML viewer and editor initially collapse `kubectl.kubernetes.io/last-applied-configuration` when it spans a foldable block. You can unfold it normally; your folding choices stay with the open object when switching between viewer and editor, returning from an edit preview, and during updates and typing.

**Copy on select** (`editor.copyOnSelect: true` in `config.yaml`, off by default): selecting text with the mouse copies it when you release the button, as `terminal.copyOnSelect` does in shells and logs: drag over it, double-click a word, triple-click a line or `⌥`-drag a column. It works in the YAML, diff (both sides), describe and decoded-value views and in the editor. Selecting with the keyboard, clicking the line numbers or blame names and find's matches leave the clipboard alone.

### Who set this? `b`

`b` in the YAML view shows **who set each line**, like [kubectl-blame](https://github.com/knight42/kubectl-blame): beside the YAML, in place of the line numbers, the field manager that owns the field there and how long ago it last wrote (`kube-controller-manager 3d`, `helm 5h`). It's dimmed and read-only, only there to look at.

- `b` again turns it off. It holds while the object stays open, in its editor too; the next object you open (or the same one opened again) starts without it.
- Hover a name for every manager owning that field, each with its operation (Apply or Update), subresource (`status`, `scale`) and time. `+1` after a name means one more owner.
- Blank lines have no owner of their own: a map such as `spec:` that nobody set as a whole, or a field the server defaulted.
- It reads the object's `managedFields` fresh from the API server. The YAML still doesn't show them (they're noise everywhere else). An object without any says so in the header.
- In the editor `⌘B` toggles it (`b` is text there). It follows what you type: owners stay with their lines, a line you add has none until it's applied, and once applied the fields you changed are `kubewing`'s. While the YAML doesn't parse (mid-typing), the names are blank and the header says why.
- It shows the object as it is now, also in a pane showing the past (time travel).

**Find the manager's controller or pods.** Click a name in the blame gutter, or place the cursor on its line and use `⌘J` → **find controller / pods for …**. A click searches all managers on that line; the keyboard menu lets you choose one. The results open here with `⏎`, in a split with `⇧⏎`, or in a new tab with `⌘⏎`; from the editor, `⏎` and `⇧⏎` open in a split, keeping your draft.

The search runs only when requested, in the current cluster across namespaces. It matches exact pod/workload names and the labels `app.kubernetes.io/name`, `app.kubernetes.io/component`, `app`, `component` and `k8s-app`. It also follows controller owner references with matching UIDs, so a Deployment leads to its ReplicaSets and pods, and a matching pod leads back to its controller. Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs and CronJobs are searched, including workloads with no running pods. Each result shows why it matched; up to 80 candidates are shown, with any omitted matches or failed lookups reported.

A field manager is an arbitrary client name, so these are **candidates**, not proof of which process wrote the field. A name such as `kube-controller-manager` often matches a component label. A client such as kubectl, a host service such as kubelet, or a controller in another cluster may have no matching pod here. Names that differ from workload names and labels also produce no match; the search does not guess from substrings, images or executable names.

### Object diff: `d`

`d` in the YAML view (or **diff** in the row menu) shows a side-by-side diff of the previous vs. current object (normalized as for the table), following new versions as they come in.

- `j` / `k` (or the `↓` / `↑` buttons) jump to the next / previous change, wrapping around; the header shows which (`2 / 5`). The diff opens on the first.
- With **record changes** on, `[` / `]` (or `‹` / `›`) step to older / newer versions; the header shows which two are compared and when they were seen, and the changed fields are listed above the diff as paths:

  ```
  spec.containers[name=app].image: "web:1" → "web:2"
  ```

- In a [rollout history](#rollout-history), the diff compares a revision's pod template with the revision before it instead, and `[` / `]` step through the revisions.

### Describe: `⇧D`

`⇧D` in the YAML view runs `kubectl describe` (with events); in the table `d` describes in place and `⇧D` in a split to the right. (In the YAML view `d` is the diff toggle, so describe keeps `⇧D` there.)

In the describe view:

- Coloring follows kubecolor’s key/value rules: field names alternate cyan shades by nesting depth; label, annotation and environment keys stay neutral; string values are warm yellow. Numbers and Kubernetes quantities share purple (`1`, `250m`, `128Mi`, including resource tables). `True` and healthy states such as `Running` are green; `False` and failures are red, warnings amber, and empty placeholders dimmed. Health context takes precedence over the boolean: `DiskPressure=False` is green. Both sides of describe diffs use the same palette.
- `r` re-runs describe.
- `d` diffs it against your previous look at the same object (this session). Unlike the object diff it shows what describe adds (events, counts). Relative times (event ages, heartbeats, lease renewals) are blanked and tables re-aligned, so only real changes show. It compares looks, not the watch history: changes between two looks are summed up.

---

## 8. Decoding values

`⏎` on a line of the YAML (or **decode value** in the right-click menu) decodes the field's value in place of the object view.

**Encodings** are detected one after the other, each feeding the next:

- **base64** (standard or URL alphabet, padded or not). It's kept only when the result is text, gzip or brotli, so a plain word like `admin123` isn't "decoded". A Secret's `data` and a ConfigMap's `binaryData` always decode.
- **gzip**, **brotli** (a managed resource's `data.yaml.br` is `base64 → brotli → yaml`). Decompression is capped at 16 MiB.

**Renderings** of the result:

| Content | Shown as |
|---|---|
| JWT | header and claims; `exp`, `iat`, `nbf`, `auth_time` annotated as times (`# in 3h`), expired ones marked; the signature isn't verified |
| Certificate (PEM) | subject, issuer, SANs, validity, usages, public key and its SHA-256, serial, fingerprint; bundles block by block; CSRs |
| Private / public key | type, size or curve, encoding, public-key SHA-256, and which certificate in the same object it matches (or MISMATCH) |
| JSON | as JSON, indented if it's on one line; colored, foldable |
| YAML | as YAML; colored, foldable |
| Text | as text |
| Binary | hex dump of the first KiB |

Navigating:

- The header shows where you are (`api-0 › data["data.yaml.br"] › doc 2: data.kubeconfig`); a click on a level goes back up to it.
- The **chain** is shown above the value (`base64 → brotli → yaml · 14.2 KiB`). A click on a step leaves it and what follows out (the raw brotli bytes, the PEM text); **↺ auto** detects again.
- `⏎` in decoded YAML or JSON goes a level **deeper** (multi-document YAML too: secret → manifests → kubeconfig → `certificate-authority-data` → certificate). `Esc` goes up a level, and finally back to the YAML with its cursor where it was.
- `⇧⏎` opens the decoded level in a split of its own, to compare.
- `⌘A` `⌘C` copies the text.
- In the object diff, `⏎` decodes the field in **both versions** and diffs those (a managed resource's change as YAML, not one blob against another); `[`/`]` step versions.

Nothing to decode on a line (a map, a number, plain text) says why in the status line. Decoded text is never kept: each view decodes from the object again.

---

## 9. Editing

`e` on a row (or in its YAML view; `⇧E` opens the editor in a split to the right) edits the object, as `kubectl edit` does:

1. The object is read **fresh from the API server** (not the watch) into an editable editor. Opened from the YAML view (or its diff), the cursor stays on the line it was on, at the same height on screen.
2. `⌘S` (or `⌘⏎`) checks the edit and has the server **dry-run** it, then shows a side-by-side diff of the object now vs. as the server would store it (defaults and admission webhooks applied). `j`/`k` step through the changes.
3. `⏎` writes it; `Esc` goes back to editing, with the cursor where it was.

What's sent:

- Only what changed (a JSON merge patch, field manager `kubewing`).
- With the opened `resourceVersion` as a precondition: if anyone changed the object since you opened it, the write is refused as a conflict instead of overwriting their change.
- apiVersion, kind, name, namespace and uid can't change (that would be another object).

Anything refused (invalid YAML, a webhook, a conflict, "no changes") shows below the editor with your text kept.

The editor is **modal**: keys go to the editor (`⌘D` deletes the line, `⌥↑`/`⌥↓` move it, `⌥⇧↑`/`⌥⇧↓` copy it, `⌘[`/`⌘]` indent, `⌥←`/`⌥→` a word, `⌃←`/`⌃→` fold/unfold). Only `Esc`, `⌘S`, `⌘⏎`, `⌘E`, `⌘J`, `⌘B` (blame) and `⌃W` (wrap) reach the app, plus the keys that move focus to another pane or tab, and `⌘⇧⏎` to maximize the pane. An edit left that way stays in its pane, marked **● unsaved**, and closing that pane or tab asks first. `Esc` with changes asks once; a second `Esc` discards them.

`⌘B` shows who set each line beside the text, as `b` does in the YAML view (see [Who set this?](#who-set-this-b)).

Read-only contexts refuse `e` before the editor opens. `confirm: [edit]` in a context rule asks after the preview.

### Editing decoded values: `⌘E`

`⌘E` in the editor (or **edit decoded value** in its right-click menu) decodes the value at the cursor, as `⏎` does in the YAML view (see [Decoding values](#8-decoding-values)), and opens it for editing in place of the object. When you're done, it's encoded back the way it was encoded, so a secret's password, a managed resource's brotli manifests or a kubeconfig inside them can be edited as text.

- The header shows the levels (`object › data["data.yaml.br"] › doc 2: data.kubeconfig`) and how the value is encoded (`base64 → brotli → yaml`), with **changed** once you've edited it.
- `⌘E` in decoded YAML or JSON goes a level **deeper**.
- `Esc` goes **up** a level and keeps your changes: the value is encoded back into the level above (or the object). That's one edit there, so `⌘Z` takes it back. A click on a level in the header goes up to it the same way.
- `⌘S` / `⌘⏎` encodes every level back into the object and previews the edit as usual (the preview shows the encoded value).
- `e` in a decoded value (the YAML view's `⏎`) opens the editor at that value.

What you edit:

- Text, YAML, and certificates and keys as their PEM text.
- JSON that was on one line is shown indented and written back on one line again.
- A YAML or JSON value that isn't encoded (a config map's `config.yaml: |`) can be edited this way too, with YAML or JSON colors; it's written back as a block (`|`).
- The encoding stays as it was: base64's alphabet, padding, line wrapping and final line break; gzip and brotli are compressed again. A value you didn't change keeps its exact bytes.
- Only that value changes in the text above: its other lines, comments and formatting stay.

Binary values and JWTs (whose signature an edit would break) can't be edited decoded; the status line says why. If an edited value can't be encoded (JSON that no longer parses), you stay on its level, with why below the editor.

### Applying YAML: `a`

`a` in the table or a YAML view (or **Object → Apply YAML…**) opens an editor to the right for YAML to apply to the pane's cluster, as `kubectl apply --server-side -f` does:

- **Paste or type** it, **open files…** (several at once), or **drop files** on the pane. Files go after the text already there, each a document of its own; `⌘Z` takes them back out.
- Several objects: `---` between them, or a `List` (as `kubectl get … -o yaml` writes several).
- Objects that name no namespace go to the pane's namespace; from a pane on all namespaces, the context's, else `default`. The header shows which. Cluster-scoped objects ignore a namespace. An object that names another namespace goes there; the preview marks it **in another namespace than the pane's**.
- YAML copied from an object, also another cluster's, applies as a manifest: what the server sets (`resourceVersion`, `uid`, `creationTimestamp`, `generation`, `managedFields`) is left out.

Then, as with an edit:

1. `⌘S` (or `⌘⏎`) has the server **dry-run** every object. The preview lists what each would do, **create**, **configure**, **unchanged**, **apply** (it can't be read without `get` permission, so whether it's created or changed is unknown), or **fails** and why, with the line it starts on in the text. Click an error to read all of it (a conflict names every field), select from it (`⌘C`) or **copy all**. Below, a side-by-side diff of every object now vs. as the server would store it; `j`/`k` step through the changes.
2. `⏎` applies them one after the other, in the text's order: a namespace before what's in it, a CRD before its objects. Each object is dry-run again first: one that fails is left out, never written without a preview, unless it only failed because of one before it (its namespace or CRD didn't exist yet); that one is tried in its turn. The status line says what was done (`applied: 2 created, 1 configured`); what failed or was left out is listed below the editor (**details** opens it to read and copy), the others are applied.
3. `Esc` goes back to the text, which stays after applying, to change and apply again.

What's sent: each object as a server-side apply, field manager `kubewing`. The fields it names are set. Fields kubewing applied before that the text no longer names are removed; fields others set stay.

**Conflicts:** changing a field another field manager owns (set by `kubectl apply` without `--server-side`, `kubectl edit`, a controller) is refused as a conflict, listed with the field and its owner. `f` in the preview dry-runs again, taking those fields over (as `--force-conflicts` does), marked **force**; `f` again goes back.

Text applied is the new baseline. Text not applied yet is marked **● unsaved**, and closing its pane or tab asks first; `Esc` asks once, a second `Esc` discards it and closes the pane. The editor is modal, as the object editor is. Read-only contexts refuse `a` before the pane opens. `confirm: [apply]` in a context rule asks after the preview, once for all the objects; the question says when force is on.

---

## 10. Navigating between resources

### Jump menu: `⌘J`

`⌘J` on a row (also in its YAML view, or **jump to…** in the row menu) lists where it leads. From the YAML, what the field at the cursor refers to comes first (see [Jumping from a field](#jumping-from-a-field-in-the-yaml)).

| Section | Entries |
|---|---|
| **clusters** | on a garden's Gardener rows (see below): a shoot → "shoot bar" and "control plane of bar"; a seed → "seed soil", plus its shoot's control plane when managed; a managed seed → its seed and the control plane of its shoot. On a seed, a row in a shoot's control plane namespace → "shoot foo/bar in the garden"; on a shoot's own cluster, any row → that shoot's |
| **namespace** | "pods in shop" (the same resource narrowed to the row's namespace, filters kept; from an all-namespaces pane), "namespace object shop", "everything in shop" (every type, see [`all`](#everything-in-a-namespace-all)); a namespace row has "everything in" it too |
| **owners** | the `ownerReferences` chain up (pod → replica set → deployment, and on through Gardener and other CRD owners); each checked by UID, so a deleted or recreated owner is listed disabled with why. The menu doesn't wait for that: the direct owners are there at once (**checking…**, already jumpable), and the checked chain fills in when it's looked up |
| **owned** | what the row runs, counted: deployments → replica sets and pods; replica sets, stateful sets, daemon sets, jobs → pods; cron jobs → jobs; nodes → their pods; namespaces → their pods; a custom resource with a scale subresource → the pods its selector selects. **scan for owned…** finds anything else (e.g. a CRD owning config maps) by listing every resource type's metadata in the namespace; it runs only on request |
| **references** | service → pods matching its selector in its namespace (selectorless and ExternalName services have no pod matches); pod → the claims its volumes use, each followed by its bound volume, and their volume attachments; stateful set → its claims (every ordinal, so claims left by a scale-down count too), their volumes and attachments; claim → volume ("not bound" while pending) → attachments; volume → claim and attachments; volume attachment → volume and node. Then every other object the row names in a field (see [Jumping from a field](#jumping-from-a-field-in-the-yaml)): a pod's node, service account, secrets and config maps, a binding's role, a shoot's seed … Each is looked up: one that doesn't exist is listed as **missing**; the same object named in several fields is listed once, with how often (`secret db 2×`) |
| **events** | the row's events (see below) |
| **links** | **Observability Links** on a shoot row, on any row of a pane on a shoot or its control plane, and on a seed's rows in a shoot's control plane namespace (see below) |
| **explore** | **Relationship tree…**, an expandable tree rooted at this object |

Each entry starts with its resource type (**replicaset** web-7d4, **pods** in shop, **seed** soil), set apart from the name in the same color as the resource in a pane's header.

`j`/`k` move (wrapping around), `⏎` jumps in place, `⇧⏎` opens the target in a split below, `⌘⏎` opens it in a new tab, `Esc` or a click elsewhere closes. Clicking an entry follows the same modifiers: `⇧`-click for a split, `⌘`-click for a new tab.

**Clusters of a shoot or seed.** In a pane on a garden, `⌘J` on a shoot, seed or managed seed row lists its clusters first, with the first entry highlighted. It opens like a pick in `⌘⇧O` (see [Opening a cluster](#opening-a-cluster-o)): with nothing listed and `⌘O` over it, the shoot in all namespaces, the control plane in the shoot's namespace on its seed, a seed in all namespaces.

- `⏎` opens it in the pane (`⌘←` goes back to the rows), `⇧⏎` in a split below, `⌘⏎` in a new tab.
- On a seed row, the menu checks its ManagedSeed in the current garden to offer the backing shoot's control plane. If that record is absent or cannot be read, it offers the seed alone.
- Picking an entry resolves the destination in the garden, which may ask you to log in; the entry says **resolving…** meanwhile. An error (no access, a seed without a login secret) shows on the entry, and the menu stays open.
- The garden is one of gardenctl's (see [Gardener targets](#opening-a-cluster-o)): opened with `⌘⇧O`, or from any kubeconfig whose context points at the same API server.
- `⌥⌘O` switches a shoot or control plane opened this way, as one opened with `⌘⇧O`. Opened clusters are remembered in `⌘⇧O`'s list.

**The shoot of a control plane namespace, or of a shoot's cluster.** On a seed's cluster (a seed, a managed seed's shoot, or a control plane), `⌘J` on any row in a shoot's control plane namespace (`shoot--<project>--<name>`), or on that namespace's own row, offers **shoot foo/bar in the garden** first. On a shoot's own cluster, any row (a pod, a node, a namespace) offers its shoot the same way; on a managed seed's shoot, rows in a hosted shoot's control plane namespace still lead to that hosted shoot. It opens the garden on `shoots` in the shoot's project namespace, narrowed to that shoot by a filter (clear it to see the project's other shoots). Like the entries above, it may ask you to log in to the garden, an error stays on the entry, and `⌘←` goes back. It needs to know the cluster's garden: a cluster opened with `⌘⇧O` or `⌘J`, or from gardenctl's kubeconfigs.

**Observability Links.** On a shoot row, and on any row of a pane on a shoot or its control plane, `⌘J` offers **Observability Links**. `⏎` (or a click) opens it in place, in subsections: **Shoot links** (the shoot, named after it) lists the shoot's dashboards, each its name followed by its link: **Plutono**, **VictoriaLogs** and **Prometheus**, the shoot's advertised addresses that name them. A shoot running on a managed seed also has **Seed links**, with that seed's. `⏎` on a link opens it in your browser and closes the menu; `⏎` on **Observability Links** again closes it.

- On a pane on a shoot, opening the entry reads the shoot in its garden, which may ask you to log in; the entry says **looking up…** meanwhile, and an error stays on it (`⏎` tries again).
- On a seed's cluster (a managed seed's shoot, or a seed), a row in a shoot's control plane namespace (`shoot--<project>--<name>`), or any row of a pane on one, lists that shoot's links first, under **Namespaced Shoot links**. On a control plane opened as one (`⌘J`, `⌘⇧O`), that shoot's links are under **Shoot links**.
- The seed's links need read access to the garden's managed seeds. A subsection without links says why on its header: the seed isn't a managed seed, it couldn't be read (e.g. forbidden), or the cluster advertises none.

### Relationship tree

Choose **Relationship tree…** in `⌘J` or the row menu. It opens an expandable tree rooted at the selected object; `⇧⏎` opens a split. **Owned by**, **Owns**, **References**, **Selects pods** and **Runs on / Runs pods** explain each connection. Ownership follows direct edges: Deployment → ReplicaSet → Pod. A selector match is labeled separately; it does not prove ownership, readiness or traffic flow.

- `↑↓` / `jk` move; `→` expands or enters a branch; `←` collapses or goes to its parent. Click the disclosure arrow to expand with the mouse.
- `⏎` on an object opens YAML; `Esc` returns to the tree with its selection, scroll and expansions. `⇧⏎` opens YAML beside the tree.
- **Open as table** opens the related set in a split with its selector/filter, including objects beyond the loaded tree page. The actions menu offers a choice of resource type and namespace for mixed references.
- **Make root** starts another tree at the selected object. `⌘←` / `⌘→` restore previous roots and views. `Esc` goes back, or closes a tree opened in its own split.
- The header’s **grep** field works like the table’s: `/` or `⌘F` focuses it and selects its text, `⏎` keeps the filter and returns to the tree, and `Esc` restores the value from before editing. It uses the same terms, exclusions, alternatives and match highlighting. It searches loaded objects by kind, name, namespace and status, retaining their ancestor paths; it does not fetch new branches.
- Right-click or `⌘⏎` opens a context menu beside the row, as in tables. `↑↓` / `jk` choose an action, `⏎` runs it, and `⇧⏎` on **view YAML** opens a split. `Esc` or a click outside dismisses the menu. **Object actions…** opens the selected object's YAML and its ordinary action menu. `⌘J` and `v` also work on the selected object through that object view; back returns to the tree.

Branches load when expanded. Large sets offer **Load more**. Counts describe loaded matches; a **+** means further pages remain. **Scan for owned…** explicitly searches other kinds by owner UID; for a cluster-scoped root it asks before listing every type in all namespaces. Scan results report skipped kinds. A failed branch has its own retry, and missing, forbidden and recreated targets stay visible with an explanation.

The footer explains the selected relationship, shows when it was fetched, and offers **Show referring field** for field references. Shared objects can occur under several branches; **↩ already above** focuses an ancestor instead of expanding a cycle. Status describes each object independently.

The tree contains fetched snapshots. `⌘R`, shown in the footer, reloads previously loaded branches and preserves surviving paths; progress appears in the footer while it refreshes. A root opened from a recorded or deleted row is labeled: its relatives are looked up in the current cluster, not in a historical cluster snapshot. Traversal stays in the source cluster.

### RBAC views

On a service account, choose **RBAC permissions…** in the row menu (⌘⏎). The table shows the rules granted through RoleBindings and ClusterRoleBindings, with each rule's API groups, resources or URLs, verbs, name restrictions, scope, matching subject, role and binding. It includes the account's username and standard groups (`system:authenticated`, `system:serviceaccounts`, and `system:serviceaccounts:<namespace>`). The same action on a pod uses `spec.serviceAccountName` (or `default` when omitted) in the pod’s namespace and names that account above the grants. A pod has one configured account for all its containers. Token automount settings affect credential availability, not the account’s grants; applications can also use other credentials supplied explicitly.

On a Role or ClusterRole, **RBAC granted to…** shows its rules and the users, groups and service accounts named by its bindings. A service-account link opens that account's permissions. User and group names are shown as bound; group membership is not expanded. Aggregated ClusterRoles show the rules currently stored by the aggregation controller. Wildcards, subresources and `resourceNames` restrictions stay literal.

- Binding scans cover all namespaces by default. The **namespace** field beside grep on the right narrows RoleBindings; ClusterRoleBindings remain included by default. It completes from the cluster's namespaces, as in `⌘O`: `↓` browses, `⇥` completes, `⏎` applies, and empty means all. A Role always uses its own namespace. A RoleBinding grants only within its namespace, including when it names a ClusterRole; non-resource URLs cannot be granted through it.
- **Hide cluster-wide** (`h`) hides grants from ClusterRoleBindings. Namespace-scoped RoleBindings remain, including those that name a ClusterRole. The toggle combines with namespace and grep filters and is preserved in navigation history.
- `/` or `⌘F` filters the grant rows and highlights matching text, including subjects and role/binding links, using the table's grep syntax. `↑↓` / `jk` select a row; `⏎` opens its binding's YAML, `⇧⏎` opens a split. The role and binding links also open YAML. Shift-click opens a split; `⌘`-click on a link or `⌘⏎` on a selected grant opens a new tab, keeping the original view. Service-account links support the same click modifiers. `Esc` or `⌘←` returns with the filter and fetched results. The menu entries support splits too (`⇧⏎` or Shift-click).
- The footer hints at `t` for the root's **Relationship tree** and `y` for **Root YAML** (`⇧Y` in a split, `⌘Y` in a new tab). The tree's footer and object menu offer the RBAC view for a selected pod, service account or role.
- These are snapshots: `⌘R`, hinted in the footer, rereads the grants. Missing or unreadable roles and failed or limited lists remain visible as **Incomplete results**, alongside any readable grants. Narrow the namespace when an all-namespace list is forbidden. A deleted or replaced root cannot silently resolve to another object.

The view explains RBAC grants, not the outcome of an authorization or admission check. Other authorizers can affect access, and admission may reject an authorized request.

### Access checks

Choose **check access…** in a row’s menu (⌘⏎) to ask Kubernetes whether the **current connection** may read, patch or delete that object. Pods also offer reading logs and opening an exec session; deployments, stateful sets, replica sets and replication controllers offer scaling. Checks run on opening the pane. No operation is performed. The identity is the connection’s configured credentials, including any kubeconfig impersonation; selecting a pod does not switch to its service account.

- **Check as** switches between **Current connection**, **Service account** and **User**. Choose or type a service account’s namespace and name; completion shows up to 200 accounts in that namespace, and manual entry works if listing is forbidden. Its checks include `system:authenticated`, `system:serviceaccounts` and `system:serviceaccounts:<namespace>`. For a user, enter the username and comma-separated groups explicitly: Kubernetes does not look them up or add `system:authenticated` for these reviews. An empty groups field means no groups.
- Editing an identity cancels pending checks and clears the results. Press **Check** to run all displayed operations for the new identity; switching back to **Current connection** runs them immediately. The selected identity and groups remain visible, and back/forward preserves the identity, form and results. The identity namespace is independent of the resource being checked. Reviews evaluate the supplied identity without checking that an account exists or can authenticate.
- Results distinguish **Allowed**, **Not allowed** and **Couldn’t check**. A failed review request or an incomplete evaluation without a decision is not a denial. Select a row with ↑↓ / j/k; the exact verb, resource/subresource, namespace, name, API group/version and the server’s explanation when supplied are always shown below the table. Evaluation errors remain visible alongside any decision.
- **Custom check…** offers resource and namespace completion, verb/subresource suggestions and an optional object name. Use a plural resource name, optionally qualified by its API group, such as `deployments.apps`. Explicit resource names work even with unavailable discovery. Known cluster-scoped types disable namespace; an empty namespace for a namespaced type means all namespaces. Create, list, watch and delete-collection checks have no object-name restriction; creating a subresource such as `pods/exec` retains its parent’s name. A new custom check replaces the previous custom result.
- **Pane → check access…** opens the custom form without needing a selected row, including when a list is empty or forbidden.
- ⇧⏎ / Shift-click on the row menu entry opens a split. Esc or back restores the previous view and selection; back/forward keeps the results and custom form. Esc from a form field returns focus to the results. **Recheck** repeats the selected request; ⌘R repeats all displayed checks. Closing or leaving the view cancels pending checks.

The pane uses SelfSubjectAccessReview for the current connection and SubjectAccessReview for another identity, always authenticated with the source pane’s connection. Other-identity reviews require that connection to be allowed to create `subjectaccessreviews.authorization.k8s.io`; a forbidden review shows **Couldn’t check** and explains this permission. The connection’s credentials and impersonation settings stay unchanged. Checks do not need to read the target, roles or bindings. They also work in a Kubewing read-only context, whose local restriction stays visible. An allowed request can still fail validation or admission. Checks opened from a recorded or deleted row use current authorization for that resource name.

### Jumping from a field in the YAML

In an object's YAML view, values that name another object are underlined: `secretName: certs`, `claimName: data`, `serviceAccountName: web`, a binding's `roleRef`, a shoot's `seedName`, an owner reference.

- `⌘`-click on one jumps there (the pointer turns into a hand while `⌘` is held); `⇧⌘`-click opens it in a split below. A missing object says so in the status line instead.
- `⌘J` lists what the field at the cursor refers to first, under **at the cursor**, highlighted, above the rest of the menu. On a value, that one object; on a list item (a volume, a container, an `env` entry) or a section (`volumes:`), everything in it. On a line without a reference the menu is as from the table.
- In the object diff, the right side (the newer version) works the same.
- In the editor, `⌘J` and `⌘`-click work on the text as typed, and open in a split to the right, so the edit stays beside it. `⌘⏎` in the jump menu opens a new tab instead, keeping the edit in its original tab. The marks follow the text a moment after typing.

What counts as a reference is a set of built-in rules, which `refs.yaml` extends (see [Configuration](#refsyaml)):

| Where | Refers to |
|---|---|
| pod specs (pods, workload templates, cron jobs, any custom resource embedding one) | secrets and config maps of volumes (projected too), `env`/`envFrom`, image pull secrets; claims; service account, node, priority class, runtime class |
| storage | claim → volume, storage class; volume → claim, storage class, CSI secrets; volume attachment → volume, node |
| network | ingress → backend services, TLS secrets, ingress class; endpoints and endpoint slices → their target pods |
| RBAC | role bindings and cluster role bindings → role or cluster role, service account subjects |
| object references | owner references, HPA and VPA targets, an event's object, webhooks' and API services' services, a CRD's conversion webhook service |
| Gardener | shoot → seed, secret binding, credentials binding, cloud profile, exposure class, DNS secrets, resource references; credentials binding → its credentials; managed resource → its secrets; machine and machine deployment → their machine class |
| by convention | `secretRef` and `*SecretRef` fields anywhere → a secret (in the field's `namespace`, if it has one) |

A referenced object is in the referring object's namespace unless the field names one; cluster-scoped kinds (nodes, volumes, cluster roles …) have none. A kind the cluster doesn't serve is listed as **unknown kind**.

A jump is an ordinary pane: the target is a source plus filters (`o.metadata.name == "web"`, an owner-UID filter, a label or field selector; a field selector shows as a chip in the header). So the filter bar shows why the pane holds what it holds, and clearing the filter shows the siblings.

The jump menu reads metadata only: it works on read-only contexts and on deleted rows (their last state).

### Events of a row: `v`

`v` (also in the YAML view, or **events** in the row menu or the jump menu) turns the pane into the events about that object: `events` with a field selector like `involvedObject.kind=Pod,involvedObject.name=web-0`, in the object's namespace (all namespaces for cluster-scoped objects). `⇧V` opens them in a split to the right instead, the row (or object) staying as it is. Matched by kind and name, as `kubectl describe` does. It's a live watch, so new events show up as they happen. It works on deleted rows too (events outlive their object for a while), and on objects without events yet (to wait for them).

### Rollout history

**Rollout history** in the row menu (`⌘⏎`, right after events) turns the pane into the rollout history of a deployment, stateful set or daemon set: its revisions, the newest first. It works on the workload itself and on what it runs: its pods, a deployment's replica sets, a stateful or daemon set's controller revisions. `⇧⏎` or a `⇧`-click on the entry opens it in a split to the right. `⌘←` goes back to the row. The header names it for its workload (**rollout history: deployment web**, the tab **rollout history: web**), with the listed resource in its hover card. It has no key of its own; bind `object.rollout` in `keybindings.yaml` for one.

- A deployment's revisions are its **replica sets**. They have a **REVISION** column, which kubectl doesn't show; IMAGES is among the wide columns. A stateful or daemon set's revisions are its **controller revisions**, with their REVISION and an **IMAGES** column.
- The cluster keeps only the last revisions, 10 by default (the workload's `revisionHistoryLimit`).
- Revision numbers can have gaps: rolling back to an old revision gives it the next number.
- It's a live watch, so a new rollout shows up as it starts.

`d` in a revision's YAML view (or **diff previous revision** in the row menu) compares its pod template with the one of the revision before it. `[` / `]` step to older / newer revisions; the header shows which two are compared and when they were created (`rev 2 (3d ago) → rev 4 (2h ago)`), with the changed fields above the diff:

```
spec.template.spec.containers[name=app].image: "web:2.3.0" → "web:2.3.1"
```

To compare two revisions that aren't neighbors, [mark](#marking-rows) them and pick **diff the 2 marked revisions** in the row menu: the older one's template against the newer one's. `[` / `]` then step on from the newer one as above.

A replica set's `pod-template-hash` label differs between any two revisions, so it's always among the changes. Only pod template changes make a revision: a changed replica count or update strategy doesn't appear here.

### Back and forward: `⌘←` / `⌘→`

Each pane keeps a history, as a browser does. Jumps and `⌘O` to a new source are steps; filter edits belong to the view they're on and come back with it. Loaded tables keep their watches while in that history, so Back and Forward reuse their objects instead of listing everything again. History keeps up to 50 entries per direction; dropping an entry or closing its pane releases its table when nothing else uses it. The tables move with the pane to another window.

- `⌘←` goes back, `⌘→` forward, each time with the row that view had selected. (In the YAML view, the editor and text fields they stay start/end of line: `Esc` leaves the YAML view first.)
- The header's `←` / `→` buttons do the same; holding one (or a right-click) lists that history, nearest first, with its filters. `j`/`k` move, `⏎` or a click goes there at once.
- A new jump or `⌘O` after going back drops the forward history. Splits and new tabs start without history.
- A pane listing nothing (a cluster just opened, before `⌘O` picks what) isn't a step: there's no going back to it.

---

## 11. Row actions

### The row menu: `⌘⏎`

`⌘⏎` or a right-click on a row lists the operations its kind has, with their shortcuts from the live keymap: exec only on pods, scale only on workloads, cordon only on nodes, and so on. The entries come in groups: viewing and copying (YAML, edit, describe, events, rollout history, diff, copy), then navigation (relationship tree, RBAC and jump to), then shells, port-forward and logs, then changes (label, annotate, scale, rollout restart, and on nodes cordon or uncordon and drain), and delete last. Entries unavailable just now are disabled and say why ("read-only context", "deployment is paused", "no change seen yet"); the shortcut of an operation the row doesn't have says why in the status line. The menu bar's **Object** menu keeps its entries whatever the row. `j`/`k` move (wrapping around), `⏎` runs, `Esc` or a click elsewhere closes. View YAML, edit YAML, describe and events show their split key too (`⇧⏎`, `⇧E`, `⇧D`, `⇧V`), and `⇧⏎` on the entry runs the split variant.

| Key | Action |
|---|---|
| `⏎` / `y` | view YAML (`⇧⏎` in a split) |
| `e` | edit YAML (`⇧E` in a split) |
| `d` | describe (`⇧D` in a split) |
| — | diff (row menu; `d` in the YAML view) |
| `⌘C` / `⌘⇧C` | copy name / copy cell(s)… |
| `⌘J` | jump to… |
| `v` | events (`⇧V` in a split) |
| — | rollout history (row menu; `⇧⏎` in a split) |
| `l` | logs… (`⌥L` for the whole pane) |
| `x` | exec shell |
| `b` | debug container… |
| `n` | node shell… |
| `f` | port-forward… |
| `⇧L` | label… |
| `⇧A` | annotate… |
| `s` | scale… (the entry shows the current replicas) |
| `r` | rollout restart… |
| — | cordon / uncordon, drain… (row menu, on nodes) |
| `⌘⌫` / `Del` | delete… |

With rows marked, copy name, copy cell(s), label, annotate, scale, rollout restart, delete and debug act on them (see [Marking rows](#marking-rows)).

### Label, annotate

`⇧L` labels the row's object, `⇧A` annotates it, as `kubectl label` / `kubectl annotate --overwrite` do. The dialog lists the current labels (or annotations) and takes changes in kubectl's syntax, separated by spaces:

- `key=value` sets a key (a new one, or a new value), `key-` removes one. `env=prod tier=front app-` does all three.
- Annotation values with spaces go in quotes: `note="drained, back at 14:00"`. Label values can't have spaces (Kubernetes' rule).
- The list previews what the text does: `+` added, `~` changed (old value struck through), `−` removed. A click on a key takes it into the field with its value, to change it. A key or value too long for its line is cut off; hover it to see all of it.
- `↓` lists the last 20 labels (or annotations) you set, newest first, ranked by what you type. `⏎`, `⇥` or a click puts the highlighted one in place of the word at the cursor, so you can keep going with `↓` for the next. Keys already in your text aren't listed, and the list says how a value compares with the object's (`already set`, `now dev`). ✕ forgets one, `Esc` closes the list. Only changes that were applied are remembered (in `history.yaml`), not removals.

`⏎` applies, `Esc` cancels. Anything refused (an invalid key or value, a removed key that isn't set, a webhook) stays in the dialog with your text kept. Only the keys given are sent, with the object's UID, so a recreated object with the same name is never hit.

Drag the dialog's edges or corners to resize it, the list taking the room; double-click one for the default size.

### Scale

`s` scales a workload (deployment, stateful set, replica set, a custom resource with a scale subresource), as `kubectl scale --replicas` does. The dialog is prefilled with the current replicas, selected, so typing replaces them. Rows without replicas don't have the entry.

### Rollout restart

`r` restarts a deployment, stateful set or daemon set, as `kubectl rollout restart` does: it stamps the pod template with the current time (the `kubectl.kubernetes.io/restartedAt` annotation), so the workload replaces its pods one by one, following its update strategy. It always asks first, since every pod is replaced. A paused deployment can't be restarted (resume it first; the entry says so), and other kinds don't have the entry.

### Cordon, uncordon, drain

On a node, the row menu offers **cordon** when the node is schedulable and **uncordon** when it's cordoned, as `kubectl cordon` / `kubectl uncordon` do: a cordoned node keeps its pods, but no new ones are scheduled to it.

**drain…** does what `kubectl drain` does: it cordons the node, then evicts its pods, so their controllers recreate them elsewhere. The dialog has kubectl's flags, with the two that most nodes need already on:

- **ignore DaemonSets** (`--ignore-daemonsets`, on): DaemonSet pods stay. Off, they stop the drain.
- **delete emptyDir data** (`--delete-emptydir-data`, on): pods with an `emptyDir` volume are evicted too, and that data is lost. Off, they stop the drain.
- **force** (`--force`): pods that no controller recreates (no deployment, stateful set, job … owns them) are evicted too, for good. Off, they stop the drain.
- **disable eviction** (`--disable-eviction`): pods are deleted instead of evicted, so PodDisruptionBudgets don't hold them back.
- **grace period** in seconds (`--grace-period`; empty: each pod's own) and **timeout** (`--timeout`, e.g. `90s` or `5m`; empty: none).

`⏎` starts the drain, from any field. If a pod may not go, nothing is evicted and the dialog says which pods and why; the node stays cordoned. Otherwise all pods are evicted at once, and a pod whose PodDisruptionBudget doesn't allow it yet is retried every 5 seconds, as kubectl does. The dialog shows kubectl's lines as they come (`evicting pod shop/web-1`, `pod/web-1 evicted` …). `Esc` hides it while the drain goes on, and the status line says when it's done (`drained nodes/ip-10-0-1-11`) or why it failed; drain… on the same node, from any pane, shows its progress again. Drag the progress dialog's edges or corners to resize it, giving kubectl's lines more room; double-click one to restore the default size. **stop**, focused while the drain runs, ends it: the node stays cordoned, and pods already evicted stay gone.

Read-only contexts refuse all three. `confirm: [cordon, uncordon, drain]` in a context rule asks first; for a drain, after its dialog, naming its flags.

### Delete

`⌘⌫` or `Del` deletes the row's object, always after a confirmation. It's sent with a UID precondition, so a recreated object with the same name is never hit.

The confirmation shows the object's name large and bold, with its resource, namespace and cluster (a delete of marked rows: each name in its list, their count and cluster above it), so it's clear what goes. It offers the choices `kubectl delete` has, starting from its defaults every time:

- **cascade**: **background** (the default) deletes the object now and its dependents (a deployment's replica sets and pods) after it; **foreground** deletes the dependents first, and the object stays, deleting, until they're gone; **orphan** keeps the dependents, without their owner.
- **force**: no graceful deletion (grace period 0, as `--force`): the object goes at once, without waiting for it to terminate. A forced pod's containers can keep running on its node for a while.
- **⚠️ remove finalizers first** (in red): removes the object's finalizers, then deletes it, for an object stuck deleting. The cleanup their controllers would do is skipped, so what they guard (volumes, cloud resources …) can be left behind. Rarely, a controller adds its finalizer back before the delete arrives; deleting again with the option then removes it.

Arrow keys pick a cascade and `Space` ticks a box; `⏎` on any of them deletes, as on the button.

---

## 12. Logs

kubewing has a stern-like multi-pod log tail.

### Starting a tail

- `l` on a row follows its pods: a pod row follows that pod (by name, so a recreated StatefulSet pod carries on); a workload, node or namespace row follows all of its pods, keeping up as pods come and go.
- `l` with rows marked follows the pods of all marked rows together, in one tail: marked pods by name, marked workloads, nodes or namespaces with all their pods. A pod that two marked rows cover (a deployment and one of its pods) is followed once. Rows without pods (a config map) are skipped, and the dialog names them. At most 20 marked workloads, nodes or namespaces at once (any number of pods).
- `⌥L` (or **logs of pane**) follows every pod the pods pane currently shows, with its namespace, selectors, grep and CEL applied (a snapshot: later edits to the pane don't change it).

A dialog asks first: which containers (all checked), how much history per container (the last lines, `100` by default from `logs.tail`; since a duration like `10m` or `1h30m`; or `all`, also when empty), follow (on), previous (off) and timestamps (off). `⏎` starts from anywhere in it, so `⌘L ⏎` takes the defaults. Without follow, each container's log is read once and the tail ends.

**Previous instance** (`⌘P` in the dialog, from any field): shows the logs of each container's previous, terminated instance, like `kubectl logs -p`. Use it for a container that crashed or was restarted (a crash-looping container's last run, an `OOMKilled` one). Those logs don't grow, so they're read once and follow is off; the history choice still applies. A container that has never restarted shows **— no previous instance —**. The status line says **previous instance**.

The log pane opens below.

**A pane per pod.** When the tail covers several pods (a workload, marked rows, the whole pane), the dialog also offers **a pane per pod**: each pod gets a log pane of its own, with the same options, stacked one below the other under the pane (it keeps half its height, the log panes share the rest). **in a new tab** puts them in a tab of their own instead, named **logs ×N**. It takes the pods there are when the tail starts, up to 8; a pod that appears later gets no pane. Each pane follows its pod by name, so a recreated StatefulSet pod carries on.

- Each line is prefixed with what tells it apart, colored per pod: `pod/container`, just the container when all lines come from one pod, just the pod when every pod has a single container of the same name, nothing for a single container.
- Up to `logs.maxStreams` (default 50) containers are followed at once; the rest are listed as "not followed (limit)".
- Pods that appear later start from their beginning, as stern does.

### In the log pane

| Key | Action |
|---|---|
| `/` | live filter: fzf-like as the table's grep, matched against pod, container and text; hides non-matching lines (past ones too) and highlights matches; its text comes selected (typing replaces it); `⏎` or `Esc` goes back to the lines |
| `t` | RFC 3339 timestamps on / off |
| `w` | wrap long lines on / off, in the editor too (`⌃W` there); off, a line longer than the pane is cut at its edge with `…`, and the pane scrolls sideways: `←` / `→`, a horizontal swipe or `⇧`-wheel, or the scrollbar at the bottom; find and copying still see whole lines (a match past the edge scrolls into view) |
| `c` | pick the containers (see below) |
| `⌘K` | clear the retained log history |
| `⌘F` | find (next/previous, case, whole word, regex) in the lines shown, also straight from the filter field |
| `↑` / `↓`, `PgUp` / `PgDn` | scroll a line / a page |
| `Home` / `End`, `⌥↑` / `⌥↓` | first / latest line |
| `⏎` | back to the latest line |
| `⌃D` / `⌃⇧D` | close the pane |

**Containers.** The header's **containers** button (or `c`) lists the containers of the tail's pods, checked as the tail was started. A change applies at once: an unchecked container's lines disappear from the pane (past ones too) and it is no longer followed; a checked one starts with the history the tail was started with, or, if it was followed before, carries on after its last line, its earlier lines shown again. **all** follows every container, also those of pods that come later. `Space` toggles, `↑` / `↓` move, `Esc` or `⏎` closes the list. Without follow, a container checked is read once; while paused, the change applies when follow is turned on again.

Each pane retains its fetched history and new lines together, including lines hidden by the filter. `logs.buffer` sets the retained target (default 50 000): history grows to twice that size, then discards the oldest lines to return to the target. With the defaults, it grows to 100 000 lines, then keeps the newest 50 000. All retained lines stay available for scrolling, filtering and search. Removing old history in batches keeps busy panes appending smoothly between these occasional rebuilds.

With `terminal.copyOnSelect: true`, selecting text with the mouse copies it as you release the button (see [Shells](#13-shells-exec-debug-containers-node-shells-local-terminals)).

Scrolled up, new lines don't move the view. The status line shows **following** (green) while lines stream in, **not following** (grey) once nothing is followed (**previous instance** for a tail of the previous instances), then shown/total lines, container and pod counts, any dropped or limited streams, and whether **timestamps** and **wrap** are on or off with the keys that toggle them (`t`, `w`).

---

## 13. Shells: exec, debug containers, node shells, local terminals

All shells open in a terminal pane below the table (a local terminal to the right with `⌃⇧T`). Every key goes to the shell except `⌘` chords, `⌃⇥` and `⌃⇧D`. `⌃D` or `exit` ends the shell and the pane goes with it. While a debug container or node shell is still starting (pulling its image, say), `⌃D` cancels it and closes the pane. `⌃⇧D` closes the pane of a shell that won't end.

`⌥←`/`⌥→` move the cursor a word back/forward and `⌥⌫` deletes the word before it, as in Ghostty or iTerm's "Natural Text Editing": they send `Esc b`, `Esc f` and `Esc ⌫`, which bash, zsh and other readline shells understand without any setup, also in containers.

`⌘F` finds in the output and scrollback: matches highlight as you type, `⏎`/`⇧⏎` or `⌘G`/`⌘⇧G` step, `⌥⌘C` / `⌥⌘W` / `⌥⌘R` toggle case, whole word and regex, `Esc` closes back to the prompt.

Find matches across visual line wraps, including in scrollback. Copying joins those wrapped rows into the original line while preserving real line breaks; this works in both shell and log panes, including after resizing.

`⌘K` clears the scrollback and everything above the prompt, as in Terminal, iTerm or Ghostty: the line with the cursor (the prompt and what you typed so far) moves to the top and stays editable. In a full-screen program (vim, less, top) it does nothing. Rebind it in `keybindings.yaml` (command `term.clear`), e.g. `- {key: "cmd+shift+k", command: term.clear, when: [terminal, ended]}`; it's also in **View → Clear Terminal**.

`⌘⇧E` shows when each command was run: the time you pressed `⏎`, at the right edge of the command's line (with the date if it wasn't today). Once a command has ended, how long it ran stands before it and, if it failed, its exit code in red: `exit 1  2.3s  14:03:27`. A dashed line leads from the command to it. A command of several lines (a loop, or text pasted or recalled as several) has one entry, at its first line, with the time it was run. Press it again to hide them. The times are recorded from the start, so they're also there for commands run before you turn them on, and they stay with their lines while you scroll, resize the pane or move it to another window. It needs no setup in the shell and works in containers too. Good to know:

- Duration and exit code need the shell's help, which kubewing sets up when it starts one: zsh and bash (4.4 or later) in local terminals, bash in exec and node shells; fish (4 or later) does it by itself. Your own startup files are read as usual. Other shells (`sh` in a container without bash, the bash 3.2 that comes with macOS) and debug containers show the time only, and so does a bash whose startup files replace `PROMPT_COMMAND` or `PS0`.
- No exit code shown next to a duration means the command succeeded.
- Text you enter into a running program (a `psql` prompt, a password) gets a time too; full-screen programs (vim, less, top) show none.
- A command typed ahead, while the previous one is still running, may get no time, and has no duration.
- A time goes with its line: cleared, or scrolled out of the scrollback.

Rebind it in `keybindings.yaml` as command `term.toggleTimes`; it's also in **View → Command Times**.

`⌘A` selects all the text of a shell or log pane: the scrollback and the screen, down to the last line with text. `⌘C` copies it; with copy on select (below) it's copied right away. Rebind it in `keybindings.yaml` as command `term.selectAll`.

**Block selection:** hold `⌘⌥` (Command+Option) and drag with the left mouse button to select a rectangle, as in iTerm. The pointer becomes a crosshair while you hold the keys and stays one during the drag. Drag in any direction to pick the same columns across several rows. Copy with `⌘C` or copy on select; each visual row stays on its own line, including wrapped rows. It works in shell and log panes, through scrollback, and while a shell program uses mouse reporting.

**Copy on select** (`terminal.copyOnSelect: true` in `config.yaml`, off by default): selecting text with the mouse copies it when you release the button, as in many terminal apps: drag over it, double-click a word or triple-click a line. Without it, `⌘C` copies the selection. It works the same in log panes. Find's highlighted match doesn't count as a selection, so searching leaves the clipboard alone.

**Paste on right-click** (`terminal.pasteOnRightClick: true` in `config.yaml`, off by default): a right-click in a shell pastes the clipboard, as `⌘V` does. A program in the shell that uses the mouse itself (vim, tmux or htop with mouse support on) gets the right-click instead. With copy on select on too, it works as in PuTTY: select to copy, right-click to paste.

**Caret:** `terminal.cursorStyle` in `config.yaml` chooses `block` (default), `bar` (a vertical pipe), or `underline`. Set `terminal.cursorBlink: false` for a steady caret; the default is blinking. Both settings apply immediately to open shells, including local terminals, exec and debug sessions.

Terminal pastes remove control characters other than tabs and line breaks, so hidden escape sequences cannot bypass the shell's bracketed-paste protection. Shells with that protection enabled let you review pasted commands before pressing `⏎`. In shells without it, pasted line breaks can still run commands immediately.

A session that never started, or a shell that exits non-zero before your first keystroke, keeps its pane so the reason stays readable.

### Exec: `x`

Execs into a pod (bash, else sh). With more than one container, `x` asks which one: the pod's containers, then init, sidecar and ephemeral ones, each with its state (not running ones are listed but skipped). The default (`kubectl.kubernetes.io/default-container`, else the first) is highlighted, so `x ⏎` enters it. A pod with a single container goes straight to its shell.

### Debug container: `b`

Starts an ephemeral debug container in the pod, as `kubectl debug -it` does. The dialog asks for:

- the **image**: prefilled from `debug.image`, else the last one that started; `↓` lists the configured one and the last 10 (✕ on a history entry forgets it),
- the **target** container whose processes it shares (the pod's default; empty = none),
- the **profile**: `general`, `baseline`, `restricted`, `netadmin` (for tcpdump), `sysadmin` (privileged); default from `debug.profile`,
- **mount volumes**: which of the pod's volumes to mount, one of three choices, each with what it mounts; default from `debug.volumes`, else `mirrored`:
  - `mirrored`: the target container's mounts at the same paths, read-only where they are, so `/data` in the debug shell is the app's `/data`. A file the target mounts from a volume with `subPath` (a single config file, say) can't be mounted that way in a debug container: its whole volume is mounted at `/volumes/<volume>` instead. Needs a target; a pod without containers to target starts with `none`.
  - `organized`: every volume of the pod at `/volumes/<volume>`, also those no container mounts, and none can hide a directory of the debug image.
  - `none`: no volumes, as `kubectl debug`.

`⏎` on a highlighted suggestion only takes it into the field; the next `⏎` starts. The pane first says what it mounts where (`mounting data → /data, conf → /volumes/conf (ro)`). Until the container runs, the pane shows its waiting state and the kubelet's events (`Pulling image …`); a container that can't start keeps its pane with the reason. As with `kubectl debug`, the ephemeral container stays in the pod (terminated) until the pod is gone.

Only the volumes the pod already has can be mounted: a pod's volumes can't be added later. The files keep their owners; with the `restricted` profile (not root) some may be unreadable. With `mirrored`, a mount over a directory the debug image needs (`/etc`, `/usr/local/bin`) hides that image's files there; `organized` avoids it.

With pods marked, `b` starts a debug container in each, a pane each in a new tab (see [Marking rows](#marking-rows)). With `mirrored` and an empty target, each pod gets its own default container's mounts.

### Node shell: `n`

A privileged pod on a node, like ops-toolbelt's `hacks/ops-pod`. `n` in a table, **node shell…** in the row menu of a node or pod, or **Object → Node Shell…** in the menu bar (also from a terminal pane).

- The **node** is prefilled from the selected row (the node, or the node a pod runs on). Typing or `↓` lists the context's nodes with pool, zone and state (not ready, cordoned); `⏎` takes the prefilled one.
- The **image** shares its history with debug containers (default `opsPod.image`).
- The **namespace** completes from the context's namespaces (empty = `default`). Note that PodSecurity's `baseline` (as on `default`) rejects such pods; use e.g. `kube-system`.
- Checkboxes: **chroot** into `/host` (the shell runs on the node; implies host root), **host root** (the node's `/` at `/host`), **host network**. Host root and host network are on by default.
- Optionally a **persistent volume** is mounted (default at `/pv`). Only bound volumes can be picked, since a pod mounts a volume through its claim; the pod then runs in the claim's namespace.
- **show YAML…** shows the pod kubewing would create, editable. Edited, that YAML is what starts (it must stay a `v1` Pod on the chosen node with the `ops-pod` container); `⌘⏎` starts it, `Esc` goes back to the form. While the YAML shows, the dialog can be resized, the editor taking the room: drag its edges or corners to resize it; double-click one for the default size.

The namespace and checkboxes of the last pod that started are remembered across restarts. The pod is named `ops-pod-kubewing-<user>-<hex>`, privileged with host PID, bound to the node via `nodeName` (so cordoned and tainted nodes work), and labelled `app=opspod`. **It's deleted when the shell ends, the pane is closed or the app quits.**

### Local terminal: `⌃T` / `⌃⇧T`

A shell on your Mac, on the cluster the focused pane shows: `⌃T` opens it in a split below, `⌃⇧T` to the right. Use it to run `kubectl`, `helm`, `stern`, scripts or anything else against the cluster you're looking at, without targeting it by hand.

- It's your login shell (`$SHELL -l`, like a new Terminal tab), starting in your home directory, so your profile's `PATH`, aliases and prompt are there even when kubewing was started from the Dock.
- `$KUBECONFIG` points at a kubeconfig of the shell's own: its current context is the pane's, in the pane's namespace (with all namespaces, the context's own). `kubectl get pods` lists what the pane lists.
- That kubeconfig is a private snapshot of the reviewed context, its cluster and credentials. Other contexts and later edits to the original file cannot change it. Embedded credentials are copied; approved token and certificate file references remain references, so those files can still rotate. `kubectl config set-context` or `kubens` in the shell change only this shell, not `~/.kube/config` or other terminals. The snapshot is readable only by your account and is removed when the shell ends.
- **gardenctl** is targeted too: on a Gardener cluster the shell's gardenctl target is the pane's, so `gardenctl provider-env zsh`, `gardenctl ssh` or `gardenctl kubectl-env zsh` work right away. A shoot is targeted as the shoot, a control plane as the control plane, a seed as the seed (a shoot's namespace on it: that shoot's control plane), and a garden with the project of the pane's namespace. This works for clusters opened with `⌘⇧O` or `⌘J`, gardenctl's kubeconfigs and a garden's own kubeconfig. Every terminal has a gardenctl session of its own (`$GCTL_SESSION_ID`), so `gardenctl target` in it moves neither the terminal kubewing was launched from nor other kubewing terminals. The session is removed when the shell ends.
- It works from tables, YAML and describe views, log panes and ended shells. Inside a running shell `⌃T` is the shell's own key (transpose, fzf's file picker); move to another pane first (`⌥⌘` arrows).
- The header starts with **💻 local terminal** (not in the accent color of a resource type), followed by the context and namespace. `exit` or `⌃D` ends it, and the pane goes with it.
- Splitting it (`⌘D` below, `⌘⇧D` to the right) opens another local terminal on the same context and namespace, with its own kubeconfig and gardenctl target as `⌃T` gives it, instead of a table. What you changed inside the first shell (`kubectl config use-context`, `gardenctl target`, exported variables) isn't carried over.
- The shell has `$TERM_PROGRAM` set to `kubewing`. A profile that sets `KUBECONFIG` itself (e.g. `eval $(gardenctl kubectl-env zsh)`) replaces kubewing's; skip that part when `[[ $TERM_PROGRAM == kubewing ]]`.

A shell holds the context's credentials, and kubewing can't check what it runs. So a read-only context refuses it, and `confirm: [terminal]` in a safety rule asks before it opens (see [Safety](#16-safety)).

#### Why not `kubectl debug node`?

`kubectl debug node/<n> -it --image=…` creates almost the same pod, and on a generic cluster the two are interchangeable. The differences matter on Gardener:

- **Tolerates every taint.** `NoExecute` taints are enforced even for pods bound via `nodeName`, so on a Gardener etcd pool (`pool.worker.gardener.cloud/dedicated-for=etcd:NoExecute`) a `kubectl debug node` pod gets evicted; the node shell stays.
- **Reaches the seed API server** (`networking.gardener.cloud/to-seed-apiserver: allowed`), which network policies would otherwise block.
- **No istio sidecar** (`sidecar.istio.io/inject: "false"`).
- **Cleans up after itself**; `kubectl debug node` leaves the pod behind.
- **`priorityClassName`** (e.g. `system-cluster-critical`, to land on a full node) is offered as a commented line in **show YAML…**.

---

## 14. Port-forwarding

`f` on a pod or a service forwards ports on `127.0.0.1` (a service: see [below](#services)). The dialog lists the pod's forwards (✕ stops one) and offers the declared ports not forwarded yet:

- Each port is forwarded locally on the same number, except below 1000 (binding those needs root), which gets 8000 added (`8053:53`, `8443:443`).
- With one port it's prefilled, so `f ⏎` forwards it. With several, a list shows each with name, protocol and container; type a number or name to narrow it, `⏎` adds the highlighted one, the next `⏎` forwards. `⇥` completes to the best match.
- UDP-only ports are listed but can't be picked (port-forward carries TCP only, as with kubectl).
- Each port is its own forward. If one fails (a port in use, a local port below 1024), the others still start; the failed ones stay in the field with their error.

From the keyboard, `⇧⇥` goes up into the forwards; `↑`/`↓` pick, `x` or `⌫` stops one, `r` reconnects it, `⇥`/`Esc` goes back.

The **⇄ N** badge in the tab bar (or `⌥⌘P`) lists all forwards, including those whose pod is no longer shown; `x`, `⌫` or ✕ stops one, `r` or ↻ reconnects it.

### Lost connections

A forward loses its connection when the network goes (sleep, a dropped VPN), when its pod goes away, or when the pod refuses a connection to the port (nothing listening there yet, the pod shutting down): kubectl's port-forward ends the whole forward then, too. A connection that stops answering counts as lost after 30 seconds.

- The badge says so: **⇄ 3 · 1 lost**, amber while the lost ones reconnect on their own, red when one waits for you. Its tooltip says how many.
- The forward's row turns amber and says why it was lost, then why the last attempt failed: `reconnecting (attempt 3) · pods "web-0" not found`.
- It's re-established on the same local ports, so whatever uses them can just connect again. A service's forward picks a pod anew, so it follows the service to another pod (during a rollout, say).
- Attempts come after 1, 2, 5 and 10 seconds, then every 30 seconds, until the forward is back or you stop it. A forward to a pod that is gone keeps trying: a StatefulSet's pod comes back under the same name.
- `r` or ↻ tries at once instead of waiting for the next attempt. On a forward that still looks connected but doesn't get through, `r` starts it anew.
- `portForward.reconnect: false` in `config.yaml` turns the attempts off: a lost forward turns red and stays lost until `r` or ↻.

### Services

`f` on a service works like `kubectl port-forward svc/…`. The dialog offers the service's ports, each with its target port when it differs (`80 · http · TCP · → http`). The forward goes to one pod the service selects:

- It picks the most active pod: running and ready over pending, ready the longest, fewest restarts (the same choice kubectl makes).
- Each service port goes to its target port on that pod. A named target port (`targetPort: http`) is looked up in the pod's containers.
- The forward stays on that pod while it's connected. If the pod goes away, the forward is lost, and reconnecting picks a pod anew (see [Lost connections](#lost-connections)).
- A service without a selector (one with manually managed endpoints), or whose selector matches no pod, can't be forwarded; the dialog says why.

A service's forwards are listed as `127.0.0.1:8080 → svc 80 → 8080` with the pod they go to, in its dialog and in `⌥⌘P`.

---

## 15. Layout: splits, tabs, names

### Panes

Closing a pane gives its space only to panes touching it. Other panes keep their positions and sizes, including inside nested splits.

| Key | Action |
|---|---|
| `⌘D` | split down (stacked) |
| `⌘⇧D` | split right (side by side) |
| `⌃D`, `⌃⇧D` | close the pane |
| `⌘[` / `⌘]` | previous / next pane |
| `⌘⌥←→↑↓` | pane in that direction |
| `⌘⌃←→↑↓` | move the pane's divider in that direction |
| `⌘⇧⏎` | maximize the pane / show all again |
| `⌘I` | name the pane |

`⌘D` and `⌘⇧D` are deliberately swapped compared to iTerm. `⌃D` stays out of text fields (where it's forward-delete) and terminals (where it belongs to the shell).

**Focus follows mouse** (`focusFollowsMouse: true` in `config.yaml`, off by default): moving the mouse over a pane focuses it, without a click. A filter or find field, a dialog or a menu keeps the focus until you leave it, so you can type with the pointer anywhere. A maximized pane keeps it too. A pane that just opened under a resting pointer stays focused until the mouse moves.

Double-click a divider to center it between its two adjacent panes (or pane groups), leaving other panes in place; it stops before a pane gets too small. Drag a divider to resize (while the pointer is over it, it shows in the color of the pane frames along it: the focused pane's color if it's one of them), or use `⌘⌃` arrows (as in iTerm): the focused pane's top (or left) divider moves that way, so `⌘⌃↑` makes a pane taller upwards and `⌘⌃↓` shorter from the top, while its bottom stays put. A pane at the tab's top (or left) edge has no divider there, so its bottom (or right) one moves. Hold the keys to keep moving it; it stops before a pane gets too small. **Maximizing** (`⌘⇧⏎`, as in iTerm) shows the focused pane over the whole tab; the others keep running behind it. Its frame turns dashed and a **⤡N** badge says how many are hidden. A click on it, `⌘⇧⏎` again, moving focus, splitting or closing a pane shows them all again.

**Moving panes** (as in ghostty): hovering a pane shows a grip at its top. Dragging it shows where it would go: the side of another pane (taking half of its place), a whole edge of the tab, a tab header (holding over it switches to that tab, so you can drop next to one of its panes; over a group, to the tab you used last there), or `+` for a tab of its own (a group's `+`: in that group). Dropping moves the pane as it is (its watch, filters, history, a shell and its screen). `Esc` cancels.

**Windows:** drop a pane's grip outside the window and the pane gets a window of its own, opened where you dropped it and as big as the pane was. While the pointer is out of the window, the pane is dimmed and says where it will go. A pane has no grip only when it's the one pane there is. It stays the same pane: the same watch, filters and history, a shell keeps running with its screen, a log pane keeps its lines, a table scrubbed back in time stays at that moment. Dragged over another window, the grip shows the same targets there as within a window (a side of a pane, a tab's edge, a tab header to hold over, `+` for a new tab), and dropping moves the pane into it. Closing the last pane or tab closes its window when another window remains. In the only remaining window, it starts fresh with an empty pane and the open cluster dialog (`⌘⇧O`), without reconnecting to the startup cluster. Moving the last pane or tab to another window closes the window it leaves. Closing a window with its red button closes its panes, as closing a tab does (their shells end). Menu commands and a launch from a terminal (a new tab) go to the window in front.

### Tabs

| Key | Action |
|---|---|
| `⌘T` | new tab, right after the current one (in its group, if it's in one) |
| `⌥⌘T` | in a group: new tab outside it, right after the group; outside one: the current tab becomes a group, with a new tab in it right after it |
| `⌘N` | new window, its tab showing what the current pane shows |
| `⌘W` | close the tab (asks if it holds more than one pane) |
| `⌘1`–`⌘8`, `⌘9` | go to that tab or group, `⌘9` to the last |
| `⌘⇧[` / `⌘⇧]` | previous / next tab (from anywhere, also a shell) |
| `⌥⌘[` / `⌥⌘]` | move the tab back / on |
| `⌃⇥` / `⌃⇧⇥` | switch in most-recently-used order |
| `⌘⇧I` | name the tab |

**Where new tabs go:** `⌘T`, `⌥⌘T`, a tab's **new tab** and tabs opened from a tab (a cluster or a jump into a new tab, log and debug-shell tabs) open right after the current tab. `tabs.newTab: last` in `config.yaml` opens them last instead (last in the group, when they join one). The **+** buttons and a launch from a terminal always open a tab last. Saving the setting applies it at once.

`⌃⇥` tapped quickly flips to the previous tab; holding `⌃` shows a switcher (`⇥` steps, releasing `⌃` commits, `Esc` cancels). A tab in a group shows its group's name in front.

Hovering a tab shows a **✕** at its left, which closes that tab (asking first in the same cases as `⌘W`). It sits on the left so you can close several tabs in a row: the next tab moves into place with its ✕ under the pointer, and you just keep clicking.

A **right-click on a tab** opens its menu: **rename tab…**, **new tab** (showing what that tab shows, in its group), **new group** (or, in a group, **move to a new group** and **remove from group**, which puts it right after the group) and **close tab**. A right-click on a group opens the group's: **rename group…**, **new tab in group**, **ungroup** and **close group**. Each acts on the tab or group clicked, not on the one you're in; the keys show only when they'd do the same, on the tab or group you're in. `j`/`k` move, `⏎` or a click runs, `Esc` or a click elsewhere closes.

Tabs keep their width: when there are more than fit, they wrap into more rows and the panes below get shorter. **Dragging a tab** moves it: while you drag, the bar stays as it is, the tab dims, its title follows the pointer, and a marker shows where it goes, a line between tabs (across rows too) or an outline around a tab or group it would join. Near a tab's edges (its first or last fifth) it goes before or after that tab; onto its middle, the two tabs make a new group (its name field opens). A tab in a group can't be dropped onto (groups don't nest): over its first or second half, the dragged tab goes before or after it, in the group. `Esc` cancels. The tab you drop is shown. Dragged out of the window, a tab gets a window of its own with all its panes, laid out as they were (its panes are dimmed while the pointer is outside, saying where they'll go); dragged onto another window, a marker in that window's tab bar shows where it will land (anywhere below the tab bar puts it last), and dropping moves it there. The panes stay the same panes, as when moving a single pane between windows: watches, filters, history, shells and their screens, log lines. A window's only tab can't leave for a window of its own (it already is one), but it can move to another window, which closes the one it leaves.

### Tab groups

A group holds tabs together under a name, for example everything about one incident. It has no panes of its own, and groups don't nest. Tabs outside groups stay as they are.

| Key | Action |
|---|---|
| `⌥⌘G` | put the tab in a new group of its own (its name field opens) |
| `⌥⌘I` | name the tab's group |
| `⌥⌘1`–`⌥⌘8`, `⌥⌘9` | go to that tab of the group you're in, `⌥⌘9` to its last |
| `⌥⌘[` / `⌥⌘]` | move the tab back / on; at a group's edge, the first press takes it out of the group (or into the group next to it), in place |
| `⌥⌘W` | close the tab's group with all its tabs (asks first if it holds more than one tab) |

**Ungroup** (the tabs stay where they are, in no group) and **Name Group…** are in the **Tab** menu and in a group's right-click menu. `⌥⌘I` or a double-click on a group names it, as `⌘⇧I` or a double-click does for a tab; left empty, the group shows the title of its most recently used tab.

- **New groups:** `⌥⌘G`, `⌥⌘T` outside a group (the tab and a new one), or drop a tab onto the middle of another one outside any group.
- **New tabs** opened while you're in a group join it, right after the current tab (last in the group with `tabs.newTab: last`): `⌘T`, a cluster or a jump into a new tab, log and debug-shell tabs; the group's **+** opens one last in it. `⌥⌘T` opens one outside the group, right after it (last with `tabs.newTab: last`); outside a group, `⌥⌘T` makes the current tab a group and opens a new tab in it, right after it, the group's name field open; the **+** outside the group and a launch from a terminal open one last.
- **Switching:** `⌘1`–`⌘9` count a group as one; going to it, or clicking it, shows the tab you used last there. Inside a group, `⌥⌘1`–`⌥⌘9` go to its tabs, as its tabs show; outside a group they do nothing. `⌘⇧[` / `⌘⇧]` step through every tab, a group's too.
- **Closing:** closing a tab in a group shows the next tab in the group (the one before it, if it was the group's last), so you stay in the group; a group ends with its last tab. Its **✕** (on hover) or `⌥⌘W` closes all its tabs.
- **Dragging** a group moves it with all its tabs, also to another window or out of every window (a window of its own); it stays a group there.
- Groups aren't saved across restarts.

In the top tab bar, a group is a chip in the first row, with how many tabs it holds; it's highlighted while you're in it. While you're in a group, a second row lists its tabs: set off by a divider (so it doesn't pass for more top-level tabs wrapping), it ends with a **+** that opens a tab in the group (the first row's **+** opens one outside any group). Only the group you're in lists its tabs. Hovering a chip shows its **✕** at its left, as on a tab. Dropping a tab onto a group's chip puts it into the group, last; beside the chip, it goes before or after the group; just before the first row's **+**, last, in no group. Dropped between the second row's tabs, it joins the group there.

### Side tab bar

`tabs.position: left` in `config.yaml` puts the tabs in a side bar left of the panes, a row each, with the full title as a tooltip. A group is a header row with its tabs indented below it, ending with a **+ new tab** row that opens a tab in the group; the last row's **+ new tab** opens one outside any group (as the top bar's two **+**). The window's buttons sit above the rows; the update hint, the port-forwards and **?** move to the bar's foot. A row's **✕** is at its right end, the same spot on every row, so you can close row after row. Saving the setting switches the bar at once.

Dragging a tab up or down works as in the top bar, with the marker across the rows: between a group's rows it joins the group there (the line is indented), onto a group's header or its **+ new tab** row it joins last, at the header's bottom edge first; between rows outside a group, or onto the last **+ new tab** row, it's in no group. Dragging a group's header moves the group. Drag the bar's right edge to resize it (remembered); a double-click on the edge restores the default width.

### Names

`⌘⇧I` (or a double-click on the tab) names the tab; `⌘I` (or a double-click on the empty part of a pane's header) names the pane. The field starts with the current name selected, so you can type over it or edit it. For a tab without a name, that's the title it shows, and the tab stays unnamed until you change it. The name applies as you type; `⏎` or a click elsewhere keeps it, `Esc` restores the old one, an empty name removes it.

A pane's name shows in its header, and in the tab while the tab has no name of its own. Names (of tabs, groups and panes) show exactly as you typed them, with nothing in front; an unnamed tab shows the focused pane's resource and namespace, with the context label (`PROD`) and the plane's mark in front. Names aren't saved across restarts.

### Menu bar

The macOS menu bar (File / Object / View / Pane / Tab / Help) lists the app's commands with their current shortcuts, including your `keybindings.yaml` changes. Single-key shortcuts (`d` describe) and those that only work in some panes are only shown: typing such a key in a text field never triggers the menu. The app menu has **Settings ▸ General…** (`⌘,`) and **Settings ▸ Keyboard Shortcuts…** (`⌥⌘,`). There's no ⌘W "Close Window" (⌘W closes a tab) and no ⌘R "Reload" (⌘⇧R reconnects the pane's context).

---

## 16. Safety

### Trusting a kubeconfig

Before connecting to a context for the first time, kubewing asks **Trust this kubeconfig?**, unless it matches an exec-plugin allowlist rule below. The review lists its source files, API server, authentication method, TLS settings and proxy. A credential program is shown with its resolved executable path, separate arguments, environment overrides and any additional cluster configuration it receives. References to local token, key, certificate and CA files are listed before their contents are read.

**Cancel** (also `Esc`, or `⏎` when the dialog first opens) stops the connection. **Trust and continue** approves those settings and resumes. With **Remember approval** checked, the approval survives restarts; unchecked, it lasts for this run. A changed endpoint, credential program, arguments, environment overrides, file references, TLS settings or embedded credentials needs another review. Changing only the namespace or the kubeconfig's filename or location does not. Source locations remain visible in the review. Relative credential and executable paths are resolved before approval: moving a kubeconfig so that it refers to different local files still needs review. Only fingerprints are saved in `kubeconfig-trust.json` in the state directory; to clear approvals, quit kubewing, delete that file and restart.

The same review applies to the startup context, kubeconfigs passed in from another terminal, reconnects, local terminals, and configurations fetched from Gardener Secrets. Imported files are kept separate from your default kubeconfig. If you explicitly combine files through `$KUBECONFIG`, review the combined destination and credential source carefully.

A trusted credential program runs with your account's permissions and inherited environment. It can access other files, run other commands and load other kubeconfigs; approval does not sandbox it. A local terminal likewise gives you an ordinary shell. Trust only configurations whose source and requested access you can verify. Legacy `auth-provider` entries are refused; use an exec credential plugin or embedded credentials instead.

#### Exec-plugin allowlist

To skip the review for known credential plugins on specific API server domains, add rules to `config.yaml` (also editable with `⌘,`). No plugins are allowlisted by default.

```yaml
kubeconfigTrust:
  execAllowlist:
    - command: kubectl
      argsPrefix: [gardenlogin, get-client-certificate]
      domains: [api.example.com, "*.clusters.example.com"]
    - command: /opt/homebrew/bin/gke-gcloud-auth-plugin
      domains: [gke.example.com]
    - command: /opt/homebrew/Cellar/kubernetes-cli/1.*.0/bin/kubectl
      argsPrefix: [gardenlogin, get-client-certificate]
      domains: [api.example.com, "*.clusters.example.com"]
```

Every rule pairs one executable with its allowed destinations. Any matching rule skips the entire review, including when CA data or CA file references change. The kubeconfig's CA and TLS verification are still used for the connection.

| Field | Meaning |
|---|---|
| `command` | Required. An executable name resolved through the launching terminal's `PATH`, or an absolute path. Exact names and paths resolve symlinks on both sides. Absolute paths may contain `*` anywhere: each star matches zero or more characters within one path component, against the executable's full resolved path. For example, `1.*.0` matches `1.37.0` and `1.38.0`. Wildcards never cross `/`; `**` has no recursive meaning. Wildcards in bare names, `?`, `[]` and backslash escapes in patterns are unsupported. |
| `argsPrefix` | Optional list of exact, case-sensitive leading arguments. `[gardenlogin, get-client-certificate]` permits that subcommand and any following arguments. Omit it to allow all arguments to the executable. |
| `domains` | Required, nonempty list. `example.com` matches only that host; `"*.example.com"` matches `api.example.com` and `api.dev.example.com`, but not `example.com`. List both to include the base domain. Matching ignores case, a final DNS dot and the API port. Use hostnames or exact IP addresses, without a URL scheme, port or path. Only a leading `*.` wildcard is supported. |

Rules apply to the API server URL's host, over HTTPS with certificate verification enabled. If the kubeconfig overrides the TLS server name, that name must also match the same rule. HTTP, disabled TLS verification, a different executable, or a destination outside the rule still requires review. So does a kubeconfig that sets credential-program environment overrides (such as `PATH`), a proxy, or local token, client key or client certificate files, and every kubeconfig opened from the clipboard. Invalid rules are reported and ignored; YAML decoding errors, duplicate keys or unknown settings disable the allowlist for that load.

A rule approves the matching kubeconfig's arguments after the prefix and its embedded credentials too. Use `argsPrefix` to scope a general-purpose executable to its credential subcommand. Saving settings applies the allowlist to subsequent connection, reconnect and local-terminal checks. Removing a rule restores the usual review unless you separately approved that exact kubeconfig; allowlist matches are never saved as remembered approvals. Existing connections and terminals keep their configuration.

### Cluster safety rules

Safety rules guard clusters against mistakes. They're per kubeconfig context and live in `config.yaml` under `contexts:`:

Read-only rules govern cluster operations. They do not prevent credential programs from running or local credential files from being read; the kubeconfig trust review covers that access separately.

```yaml
contexts:
  - {match: "*-prod", label: PROD, color: prod, readOnly: true}
  - {match: "*-live", label: LIVE, color: changed, strict: true}
  - {match: "*-dev", label: DEV, color: added, confirm: [delete, exec, debug, opspod, edit, terminal, label, annotate, scale, apply]}
```

| Field | Effect |
|---|---|
| `match` | Required. A glob (`*`, `?`, `[a-z]`) on the context name. The first matching rule wins, so put specific rules before broad ones. |
| `label` | A badge in the pane header, tab, confirmations and the clusters dialog, e.g. `PROD`. |
| `showContextname` | `false` hides the kubeconfig context name in pane headers; the rule's label and Gardener breadcrumbs remain. Defaults to `true`. |
| `color` | Colors the label and the focused pane's frame: a theme token (`prod`, `changed`, `added`, `deleted`, …) or a CSS color (`#f14c4c`, `rgb(…)`, `oklch(…)`). |
| `readOnly` | Refuses every mutation: delete, exec, debug, node shell (`opspod`), edit, local terminals (`terminal`: a shell can run anything), `label`, `annotate`, `scale`, rollout restart (`restart`) and applying YAML (`apply`). Reading still works: tables, YAML, diff, describe, logs, jumps, port-forward. |
| `confirm` | Actions that ask before they run: `delete`, `exec`, `debug`, `opspod`, `edit`, `terminal`, `label`, `annotate`, `scale`, `restart`, `cordon`, `uncordon`, `drain`, `apply`. Delete and restart always ask. An edit or an apply asks after its diff preview; label, annotate, scale and drain after their dialog, naming the changes. |
| `strict` | A confirmation needs the object's name typed, not just `⏎`. |

A context no rule matches is writable, and only delete and rollout restart ask.

How the rules show is set apart from them, under `safety:`:

```yaml
safety:
  label: landscape   # badge (default) or landscape
  frame: false       # color the focused pane's frame in the rule's color (default true)
  chip: false        # with label: landscape, show the label as a chip (default true)
```

- **`label: badge`** shows a rule's label as a chip of its own at the start of the pane header.
- **`label: landscape`** puts it on the landscape instead, for Gardener clusters whose rule matched their landscape (`{match: "sap-landscape-live", label: Live, …}`): the landscape's name in the header becomes a chip in the rule's color reading `Live`, so the header starts `Live › seed gcp-ha-eu2 › ⛭ CP core/cicd`, and on the garden itself `Live ◆ GARDEN project core`. Hovering it shows the landscape's name, and a click still opens the garden. A rule matching a cluster's own name (`sap-landscape-live/shoot--ops--*`) isn't the landscape's, so it keeps its chip of its own, as do other clusters.
- **`chip: false`**, with `label: landscape`, shows the landscape's label as just its text in the rule's color, without the chip's border and tint: `Live › seed gcp-ha-eu2 › …` reads like the rest of the header, only colored. Hovering and clicking it work as before. The clusters dialog (`⌘⇧O`) shows that label the same way on the landscape's garden and on the clusters remembered from it.
- **`frame: true`** (the default) draws the focused pane's frame in the rule's color, in place of the usual focus color; the other panes keep their plain frames, as panes without a rule do.
- **`frame: false`** leaves the pane frame in its usual color; the label still shows.

- Rules match the context name only, whichever kubeconfig it comes from.
- **Gardener landscapes:** a rule also matches the landscape of a Gardener cluster picked in `⌘⇧O` or `⌘J`. These are named `<garden>/shoot--<project>--<name>`, `<garden>/seed--<seed>` and `<garden>` (see [Opening a cluster](#opening-a-cluster-o)), so `{match: "*-live", …}` covers the garden `sap-landscape-live` and every shoot, control plane and seed opened from it, enforced as for any context. A rule for single clusters goes before it, as the first matching rule wins: `{match: "sap-landscape-live/shoot--ops--*", …}` (a glob's `*` doesn't match `/`), `{match: "*/seed--*", …}` for every seed and control plane.
- This also works for gardenctl's kubeconfigs when kubewing was launched from a terminal (`gardenctl target`, then `kubewing`), whose context names (`shoot--core--cicd`, `garden--gcp-ha-eu2-external`) don't name the landscape: kubewing reads it from the kubeconfig (gardenlogin's garden identity). A seed reached through its login secret has none, so only a rule on its context name applies there.
- A catch-all rule (`{match: "*", …}`) covers Gardener clusters too, through their landscape.
- A rule with an error (no `match`, a broken glob, an unknown color or action) shows in the config banner and is skipped, so its contexts fall through to the next rule. Check the banner after editing.
- The rules are enforced in the backend, not the UI. Every mutation needs a single-use token, valid for 60 s and bound to that exact action and object (including its UID), so no path (key, menu, context menu) gets around a rule, and a confirmation can't act on another object than the one it showed. Reloading the config drops outstanding tokens.

---

## 17. Configuration

Configuration lives in `~/.kubewing/` (or `$KUBEWING_HOME`, or `-config`). All files are optional plain YAML. `⌘⇧,` reloads them; problems show in a banner and fall back to defaults. [testdata/config/](testdata/config/) has a commented example.

### Editing the settings (`⌘,`)

`⌘,` (or **kubewing → Settings → General…**) opens `config.yaml` in an editor, with a reference beside it: every setting with its default (or an example) and what it does. Copy what you need from there; `⌘R` shows or hides it.

- Drag the dialog's edges or corners to resize it, like a window; double-click one to restore the default size.
- Drag the divider to give either side more room; double-click it to restore equal widths. With the divider focused, `←`/`→` resize it. Hiding and showing the reference keeps the split while the editor is open.
- Without a `config.yaml` yet, the editor starts with the reference commented out, so nothing changes until you uncomment a line (`⌘/` comments lines in and out).
- Color literals such as `color: "#679ad1"` show a swatch. Hover or click it to open the color picker; choosing a color edits the value, and `⌘Z` undoes it. `Esc` dismisses the picker first.
- Problems show below the editor as you type, as kubewing would read the file. Whether the configured fonts are installed is checked when you save: it shows there too then.
- `⌘S` saves and applies at once, like `⌘⇧,`. If the file still has problems, it's saved anyway and those parts fall back to defaults (and show in the banner once the editor is closed: while it's open, the banner is hidden).
- `Esc` closes. With unsaved edits it asks first; a second `Esc` drops them.

`⌥⌘,` (or **kubewing → Settings → Keyboard Shortcuts…**) opens `keybindings.yaml` the same way, with every default binding beside it, by section, written as an entry would be: copy a line and change its key. Problems (an unknown command, key or context, an entry without a key or command) show as you type, numbered by entry. A new file starts with a commented example.

Both keys work while the editor's text doesn't have the focus (in the text, keys are the editor's); the other one doesn't switch files while one is open, so edits are never dropped unasked.

A symlinked `config.yaml` or `keybindings.yaml` (dotfiles) is saved where the link points, as is `favorites.yaml`. The other files (`refs.yaml`, `health.yaml`, themes) are edited outside kubewing.

| File | Content |
|---|---|
| `config.yaml` | settings (below) |
| `keybindings.yaml` | key overrides |
| `refs.yaml` | which fields refer to other objects (jumps from the YAML) |
| `health.yaml` | what "hide healthy" hides, per kind |
| `themes/<name>.yaml` | theme token overrides: colors and style |
| `favorites.yaml` | starred clusters and their nicknames (`⌘B`, see [Favorites](#favorites-b)); written by kubewing too, keeping your edits |
| `columns.yaml` | written by kubewing: columns and widths per resource type (edit by hand while kubewing isn't running) |
| `history.yaml` | written by kubewing: recent debug and node-shell images, the last node shell's settings, recent labels and annotations, the window's size, the side tab bar's width |
| `clusters.yaml` | written by kubewing: the recently opened clusters (`⌘⇧O`), the latest first; `clusters.recentLimit` sets the maximum (default 100) |
| `update.json` | written by kubewing: when it last checked for updates, the version you skipped, and the one whose update dialog already opened by itself |

### `config.yaml`

```yaml
theme: mytheme              # blue, cyberpunk-blue, cyberpunk-orange, elegant or space (built in) or themes/mytheme.yaml; omit for the default theme

font:
  family: JetBrainsMono Nerd Font   # an installed font or a list ("Fira Code", Menlo); omit for SF Mono
  size: 12                  # px, 8 … 24
  ligatures: false          # true: "->", "!=", "=>" as one glyph, in fonts that have them

diff:
  ignore:                   # extra noise rules for the diff ("*" matches any list element / map key)
    - {path: metadata.annotations.example\.com/last-sync}

clusters:
  recentLimit: 100          # recent entries kept and listed in ⌘⇧O, 1 … 10000; 0 or omitted: 100

contexts: []                # safety rules, see Safety
safety: {label: badge, frame: true, chip: true}   # how they show: landscape puts a landscape's label on its name; frame: false keeps frames plain; chip: false shows that label as colored text

kubeconfigTrust:            # skip trust review for matching exec plugins; no rules by default
  execAllowlist:
    - command: kubectl      # executable name on the launch PATH, or an absolute path; * in paths matches within a component
      argsPrefix: [gardenlogin, get-client-certificate]   # optional exact leading arguments
      domains: [example.com, "*.example.com"]            # exact host and all nested subdomains
                            # CA changes need no review; HTTPS and TLS verification remain required

debug:
  image: nicolaka/netshoot  # prefilled debug image
  profile: general          # general, baseline, restricted, netadmin, sysadmin
  volumes: mirrored         # mirrored (the target's mounts), organized (all under /volumes), none

opsPod:                     # node shell defaults (until a pod ran; then the last used ones)
  image: europe-docker.pkg.dev/gardener-project/releases/gardener/ops-toolbelt:latest
  namespace: kube-system
  chroot: false
  hostRoot: true
  hostNetwork: true

editor:                     # YAML, diff, describe and decoded-value views and the editor
  copyOnSelect: false       # true: selecting with the mouse copies, as terminal.copyOnSelect in shells and logs

terminal:
  font:                     # shell and log output; omitted fields inherit font above
    family: Menlo           # an installed monospace font or a list
    size: 14                # px, 8 … 24; omit to inherit font.size
  cursorStyle: block        # block, bar (vertical pipe), underline; shell panes only
  cursorBlink: true         # false: steady caret; changes apply to open shells
  scrollback: 10000         # lines, 100 … 1000000
  copyOnSelect: false       # true: selecting with the mouse copies, in terminals and logs alike
  pasteOnRightClick: false  # true: a right-click in a shell pastes the clipboard

logs:
  tail: 100                 # lines per container before following, 1 … 10000
  maxStreams: 50            # containers followed at once
  buffer: 50000             # retained lines per log pane, 1000 … 5000000; grows to twice this, then trims back

portForward:
  reconnect: true           # false: a forward that lost its connection stays lost until retried by hand (r or ↻)

metrics:
  gauges: segments          # segments (default), text, or dial (circular gauge)

history:
  budget: 512Mi             # memory for recorded changes, 1Mi … 64Gi; a reload applies it at once

launch:
  wait: false               # true: stay in the foreground when launched from a terminal

update:
  checkDays: 1              # days between update checks, 0 = off (Check for Updates… still works), at most 365
  prereleases: false        # true: offer release candidates too

tabs:
  position: top             # top: the tab bar above the panes; left: a side bar, one row per tab

focusFollowsMouse: false    # true: the pane under the mouse gets the focus, no click needed
```

### `keybindings.yaml`

```yaml
- {key: "cmd+k", command: row.down, when: [table]}
- {key: "cmd+shift+d", command: none}       # unbind
```

Edit it in the app with `⌥⌘,` (see [Editing the settings](#editing-the-settings-)). Keys are modifiers `cmd`/`ctrl`/`alt` (`opt`)/`shift` joined with `+`. An entry overrides the defaults for that key in the given contexts (all contexts without `when`). The cheat sheet (`?`) and the menu bar show your bindings as they are. The editor's reference lists every command id with its default keys (and the commands without one).

### `refs.yaml`

Rules for what a field refers to (see [Jumping from a field](#jumping-from-a-field-in-the-yaml)). Yours come before the built-in ones; a rule with a built-in's `id` replaces it, `disable` turns built-in ones off. The built-in rules are in [internal/relations/refs.yaml](internal/relations/refs.yaml).

```yaml
rules:
  # a custom resource naming config maps in a list
  - id: widget-configs
    kinds: [example.com/Widget]       # group/Kind ("Pod" for core kinds), globs allowed; omitted or "*": any kind
    path: "spec.configs[*]"           # where the reference is
    name: ref                         # the name's field, relative to path; omitted: the value at path
    target: ConfigMap                 # Kind (core), group/Kind (preferred version) or group/version/Kind
  # the kind and group come from the object (like a roleRef)
  - id: widget-owner
    kinds: [example.com/Widget]
    path: spec.ownerRef
    name: name
    kindField: kind                   # also groupField, apiVersionField
    namespaceField: namespace         # default: the object's own namespace
disable: [node-name]                  # ids of built-in rules
```

### `health.yaml`

What "hide healthy" hides (see [Hide healthy](#hide-healthy)): a rule per kind. The first rule whose `kinds` match an object decides; kinds without a rule are never hidden, and an object being deleted never is. Yours come before the built-in ones; a rule with a built-in's `id` replaces it, `disable` turns built-in ones off. The built-in rules are in [internal/health/health.yaml](internal/health/health.yaml). Changes apply to open panes once the config is reloaded.

```yaml
rules:
  # healthy when every check the rule sets holds
  - id: widget
    kinds: [example.com/Widget]       # group/Kind ("Pod" for core kinds), globs allowed ("example.com/*"); required
    title: widgets that are ready     # the checkbox's tooltip ("{kinds}" = the pane's kind: "widgets")
    generation: true                  # status.observedGeneration is at least metadata.generation
    conditions:                       # status.conditions: type → required status; a missing condition fails
      Ready: "True"
      Degraded: "False"
    cel: o.status.phase == "Up"       # a CEL expression over the object o, as in the filter; a missing field fails
  # cordoned nodes count as healthy too (replaces the built-in rule "node")
  - id: node
    kinds: [Node]
    conditions: {Ready: "True"}
disable: [pvc]                        # ids of built-in rules
```

Pods and workloads use checks built into kubewing, named by `builtin: pod`, `workload` (Deployments, StatefulSets), `replicaset` or `daemonset`; a rule of yours can use them for other kinds of the same shape too.

Paths are field names separated by dots, plus:

| Syntax | Matches |
|---|---|
| `[*]` | any list item |
| `[kind=ServiceAccount]` | the list items whose `kind` is `ServiceAccount` |
| `*`, `*SecretRef` | any key, a key matching the glob |
| `**` | any depth (`**.volumes[*].secret`: pod specs wherever they're embedded) |
| `["example.com/ref"]` | a key with dots, literally |

### Fonts

`font` in `config.yaml` sets the default for tables, YAML, terminals, logs, menus and dialogs. Without it, kubewing uses SF Mono (Menlo where SF Mono isn't available) at 12px. `terminal.font` can give shell and log output a different font family or size.

- `font.family` names an installed font, as Font Book shows its family (a Nerd Font is called e.g. `JetBrainsMono Nerd Font`), or a comma-separated list, of which the first installed one is used. SF Mono and Menlo stay behind it, so a missing font falls back to them; the settings editor and the error banner then say so. Pick a monospaced font: table columns and terminals only line up with one.
- `font.size` is the base size in pixels (8 … 24); table rows, terminals and editors follow it, and the smaller text of menus and status lines stays 1-2px below it.
- `font.ligatures: true` lets fonts with programming ligatures (Fira Code, JetBrains Mono, Cascadia Code) join `->`, `!=`, `=>` and the like into one glyph in tables, editors and the surrounding UI. Shell and log panes currently draw characters separately. It's off by default, so text reads as it was typed.
- `terminal.font.family` and `terminal.font.size` override the font for all shell and log output. Each omitted field inherits the corresponding `font` setting; an empty family or size `0` also inherits it. The same font checks, fallback fonts and size limits apply. Pane headers, search fields and other controls use the app's font.

For example, keep the app at 12px and use Menlo at 14px for shells and logs:

```yaml
font:
  family: JetBrainsMono Nerd Font
  size: 12
terminal:
  font:
    family: Menlo
    size: 14
```

A reload (`⌘⇧,`, or saving in `⌘,`) applies changes at once, to open panes too.

`⌘+` and `⌘-` make both fonts one pixel bigger or smaller, in every pane and tab at once (also **View → Zoom In / Zoom Out**); `⌘0` (**Actual Size**) returns each to its configured size. Each size stays within 8 … 24px; one reaching a limit doesn't stop the other from changing. Zoom lasts until kubewing quits and isn't saved. A reload keeps the offsets on top of the new configured sizes; removing `terminal.font.size` makes shell and log output follow the app's zoomed size again.

### Themes

Six themes are built in: the default one (dark grey with an orange accent), `blue` (navy with a blue accent), `cyberpunk-blue` (a sci-fi heads-up display: navy with a cyan accent, condensed uppercase labels, cut corners, corner brackets and a soft glow, a faint grid and scanlines over the window), `cyberpunk-orange` (the same display in the default theme's colors), `elegant` (the default theme's colors, the panes as softly rounded cards raised off a darker window, their content inset a little, healthy states in green) and `space` (brushed metal around the panes, bevelled tabs and buttons, tables, YAML, shells and logs on dark displays with glowing text, menus in flat grey with a blue highlight); select one with `theme: <name>`, e.g. `theme: space`. All draw drop shadows below menus and dialogs.

`themes/<name>.yaml` overrides the tokens in [theme.css](frontend/src/theme.css) (colors such as `bg-tab` (the active tab's button), `prod`, `changed`, `added`, `deleted`, `match`, and the [status colors](#columns) `ok`, `warn`, `bad`, plus `gauge-low` for the lower band of metric gauges); select it with `theme: <name>`. A `themes/<name>.yaml` named as a built-in theme (e.g. `themes/blue.yaml`) changes single tokens of it. Describe has its own `describe-key`, `describe-key-alt`, `describe-string`, `describe-number` and `describe-ok` tokens; warning and error colors use `warn` and `bad`. The `shadow` token colors the drop shadow below menus and dialogs; `shadow: "#0000"` turns it off. `metal` and `metal-fg` color the brushed metal and the text on it (with `surface: metal`, below).

Besides colors, a theme sets how things are drawn. Left out, each looks as in the default theme:

| Token | Values | What it does |
|---|---|---|
| `font-label` | a font family list | the font of labels: tabs, chips (context label, plane, resource, `RO`), dialog and menu section titles, the table's column headers |
| `label-case` | `none`, `upper` | `upper`: labels in capitals |
| `label-tracking` | a length in `em`, e.g. `0.12em` | the space between a label's letters |
| `corners` | `round`, `square`, `chamfer` | `square`: no rounded corners; `chamfer`: also tabs and chips with two corners cut |
| `frame` | `plain`, `brackets` | `brackets`: corner brackets on the focused pane (in its context's color) and on menus and dialogs, a tinted pane header, the active tab underlined |
| `glow` | `0` … `1` | how strongly the focused pane's edge, the brackets, menus and dialogs, chips, the active tab, failed states and the editor's cursor glow |
| `backdrop` | `none`, `grid` | `grid`: faint grid lines over the window |
| `scanlines` | `false`, `true` | scanlines and a darkened rim over the window |
| `ready` | `text`, `bar` | `bar`: a READY cell's `1/2` followed by a bar with one segment per container, the ready ones filled |
| `state-marker` | `none`, `diamond` | `diamond`: a diamond in the state's color before a state cell (`Running`, `CrashLoopBackOff`, `True` …) |
| `selection` | `fill`, `edge` | `edge`: an accent bar at the selected row's and the highlighted menu entry's left edge |
| `surface` | `flat`, `metal`, `raised` | `metal`: brushed metal (`metal`, `metal-fg`) on the window, the tab bar, the panes' header and status lines and the menus' heads; bevelled tabs and pane buttons; a grooved handle for moving a pane; the panes as framed modules apart from each other; menus and dialogs with `metal-fg` text; `raised`: the panes as rounded cards (`bg-elev`) apart from each other, raised off a darker window, their tables, YAML, shells and logs inset a little and framed |
| `panels` | `flat`, `lcd` | `lcd`: tables, YAML, shells, logs, filter fields, the status line's count, chips, the panes' checkboxes and hover cards (a cell's full text, details) on inset displays, their text glowing in its color (a table's column headers without the dot matrix) |
| `dim` | `false`, `true` | `true`: the window dims behind an open dialog (`⌘O`, `⌘⇧O`, settings, the cheat sheet, confirmations …), not behind menus |

```yaml
# themes/mine.yaml: the default colors, square corners, frames, a soft glow and READY as bars
corners: square
frame: brackets
glow: 0.4
ready: bar
```

---

## 18. Keyboard reference

`?` (or the **?** button at the right end of the tab bar) opens the cheat sheet: every shortcut by section (the global keys first), with the context it applies in, read from the live keymap (so your overrides show). `?` again, the button again, or `Esc` closes it.

`⌘F` searches the open cheat sheet: type to match on a section's name, a shortcut's description or its keys, with the matched text highlighted; `⌘G` / `⏎` jumps to the next match and `⌘⇧G` / `⇧⏎` the previous (the rest dims so the matches stand out). `Esc` closes the search and leaves the sheet open; `Esc` again closes the sheet.

The most used keys:

| Where | Keys |
|---|---|
| Anywhere | `⌘P` command palette · `⌘O` open · `⌘⇧O` cluster · `⌥⌘O` shoot ⇄ control plane · `⌘B` star the cluster (table, YAML view) · `⌘T` tab · `⌘N` window · `⌘D`/`⌘⇧D` split · `⌃T`/`⌃⇧T` local terminal · `⌘W` close tab · `⌘R` list `all` again · `⌘⇧R` reconnect · `⌘,` settings · `⌘⇧,` reload config · `⌘+`/`⌘-`/`⌘0` font size · `?` help |
| Table | `/` grep (`⇥` labels, CEL) · `h` hide healthy · `o` columns · `m` metrics · `⇧M` requests/limits · `c` changes per row · `⇧C` change log · `⇧R` record changes (`⌃⇧R` drop them) · `t` time travel · `⇧↓`/`⇧↑` mark · `Space` mark one · `⌘A` mark all · `a` apply YAML |
| Row | `⏎` YAML · `e` edit · `d` describe · `⌘J` jump · `v` events (`⇧V` split) · `l` logs · `x` exec · `b` debug · `n` node shell · `f` port-forward · `⇧L` label · `⇧A` annotate · `s` scale · `r` restart · `⌘⌫` delete · `⌘⏎` all actions |
| YAML view | `⏎` decode (`e` in it: edit it) · `d` diff · `⇧D` describe · `=`/`!` filter by value · `⇧H` field history · `⌘J` / `⌘`-click jump from a field · `⌘`-click a URL: open it in the browser · `b` who set each line · `w` wrap · `f` freeze/unfreeze · `⌘F` find · `⌃←`/`⌃→` fold/unfold |
| Diff | `j`/`k` changes · `[`/`]` versions |
| Time travel | `←`/`→` changes · `⌥←`/`⌥→` the row's changes · `⇧←`/`⇧→` minutes · `Home` start · `Esc` live |
| History | `⌘←` back · `⌘→` forward |

---

## 19. Troubleshooting

- **macOS says kubewing "is damaged and can't be opened".** The download lost its signature, e.g. unpacked by a tool that drops bundle metadata. Unpack the zip with Finder (or `ditto -x -k`), or remove the quarantine flag as in [Installing](#installing).
- **The update fails.** The dialog shows why. A download that doesn't match its signature or GitHub's checksum is never installed: try again later, or download the release by hand (see [Installing](#installing)). "Rate limit" means GitHub is limiting checks from your network for the hour.
- **Where's the log?** `kubewing.log` in the state directory (default `~/.kubewing/`), rotated to `kubewing.log.1` at 10 MiB. Or start with `-wait` to see it in the terminal.
- **A pane shows an error.** Click the status line's error to see the full message, including what the server answered.
- **A pane says `connection refused` on `127.0.0.1` or `localhost`.** The context points at a local cluster (kind, minikube, …) that's stopped, or that's gone while its kubeconfig entry stayed behind. The pane says so, and its button opens `⌘⇧O` to replace the pane with another cluster. Start the cluster again, or remove its context (`kind delete cluster` does both: cluster and context). `kubectl config unset current-context` makes kubewing start with `⌘⇧O`.
- **A pane says disconnected, or looks stuck.** Press `⌘⇧R`, or click the connection state and choose **Reconnect**, to reconnect its context.
- **Completion doesn't know a resource.** The catalog loads once a pane is open on that context and follows CRD changes; unknown text in `⌘O` still opens as typed.
- **A config change has no effect.** Press `⌘⇧,` and check the banner: invalid parts are reported and skipped.
- **Launching kubewing again only brought the window to the front.** That's the single-instance behavior: it opened a tab there. Use `-new-process` for a separate one.
- **A Gardener shoot fails with `kubectl-gardenlogin` (or `kubectl`) not found.** Credential programs use the launching terminal's `PATH`, including when a later launch opens a tab in an already running app. A Dock or Finder launch uses your login shell's environment. Check that `command -v kubectl-gardenlogin` finds it in a new Terminal tab. Launched from the Dock, look in the log for `keeping launchd's environment`: your profile took longer than 10 seconds or failed.
- **A pasted dashboard URL matches nothing.** The patterns come from `~/.garden/gardenctl-v2.yaml` (each garden's `patterns`); the dashboard's host must be in one of them. `gardenctl config set-garden … --pattern` adds one.
- **`kubectl` in a local terminal targets another cluster, or its `$KUBECONFIG` file doesn't exist.** Your shell profile sets `KUBECONFIG` after kubewing did. With gardenctl, an untargeted session's `gardenctl kubectl-env` points at a file that isn't there yet. Skip it in kubewing's shells: `[[ $TERM_PROGRAM != kubewing ]] && eval $(gardenctl kubectl-env zsh)`.
- **A node shell is rejected by PodSecurity.** The namespace enforces `baseline` or stricter (like `default`); pick a privileged one such as `kube-system`.
