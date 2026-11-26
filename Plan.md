# kubewing plan

What's not done yet. What works is in the [Manual](Manual.md), how it's built in [Architecture.md](Architecture.md), developer related topics are in [Development](Development.md). A finished item leaves this file and goes into the manual (if user facing) or readme (if huge/important enough) or development or architecture.

## Next up
- bug: when a kubeconfig changes (e.g. different kapi IP), kubewing seems to insist on the old one until I use a new process
- **Reverse references ("used by"):** the field reference rules (`refs.yaml`) read backwards: pods using this secret/configmap/claim, bindings granting this role, attachments of this volume. A `⌘J` section run on request (like the owned scan): a reverse step lists the referring kinds in full unless the field is metadata. `**` patterns expand to concrete paths per listed kind (pod, workload templates, cron job), which also build the target pane's CEL filter.
- **Chains:** transitive jumps as configured sequences of rule ids, `~` reversing a step, e.g. `via: [pod-volume-pvc, pvc-volumename, ~va-pv]`, `show: each | set`. Bounded depth (~3) and lookups; no syntax beyond `via` + `show`. Port today's hand-written storage paths to built-in chains (the bridge tests prove it). Selector- and naming-convention-based relations (deployment → pods, stateful set claims) stay in Go.
- nit: remember window position across restarts
- nit: what to do with last pane/tab closing? currently it reloads the pane with which it started, but that's weird
- Completion and regular UI for a context picked in `⌘O` (instead of the system UI's drop down)

## Follow-ups of done features

- **Terminal renderer:** programming ligatures in shell/log canvases; native WKWebView input/clipboard smoke coverage.

- **Hide healthy:** a "why not healthy" hint (the failing check of the rule, e.g. in the row tooltip or the YAML view); more Gardener kinds once asked for (BackupBucket/BackupEntry live in `extensions.gardener.cloud` and `core.gardener.cloud`, ControllerInstallation, ManagedSeed).
- **Time travel:** pinning objects or views against eviction (within budget); linking the moment of splits (pods and nodes at the same time).
- **Pane location:** clusters from a plain kubeconfig (not opened with `⌘⇧O`/`⌘J`, no gardenlogin) recognized from inside (a shoot's `kube-system/shoot-info` config map, a seed's gardenlet in `garden`), shared with the jump menu's follow-up.
- **Logs:** a whole-pane tail for non-pod panes (the union of their pods); saving a tail to a file; an optional timestamp column.
- **Editing decoded values (`⌘E`):** a readable preview: `EditCheck` also returns decoded diffs of the fields edited through a level (both sides with the same chain), offered beside the object diff (today it's one encoded value against another); blame and `⌘J` inside a decoded level; `Esc` from the preview back to the level it was submitted from (today: the object's editor).
- **Decode:** a hint at the end of decodable lines (`⟶ base64·brotli · yaml 14 KiB`, `⟶ jwt, expires in 3h`); a decoded view of a whole secret (all keys at once, like `kubectl view-secret`).
- **Marked rows:** exec into several pods; input typed once to all debug panes of a batch (like iTerm's broadcast); edit of many objects (one YAML stream).
- **Edit:** server-side apply (field manager `kubewing`, conflicts listed with their owners, force); recreate for immutable fields (delete + create, confirmed as delete); applying from files (see Scratch apply).
- **Jump menu references / relationship tree:** svc → pods by selector, then a pane for exploring an object's relationships recursively. See [Relationship tree](#relationship-tree).
- **Jump menu clusters:** a garden recognized when not opened by `⌘⇧O` nor matching a gardenctl garden's API server (e.g. `Shoot` rows of a virtual garden reached through a port-forward); a shoot's or seed's other clusters from inside the cluster (a shoot's `kube-system/shoot-info` config map, a seed's `garden` namespace); `⌘J` on a project row → the project in the garden.
- **Field jumps:** a `*KeyRef` landing at `data.<key>` in the target's YAML; references inside decoded YAML (a managed resource's manifests); `⌘←` after a jump from the YAML back to the YAML at the same line (today: to the object view, cursor at the top).
- **Field-path diff:** list items matched via OpenAPI `x-kubernetes-list-map-keys` (today: by `name`/`type`/… heuristics); "what changed" on the "changed, not visible" marker; a change stream for filters ("only rows whose `spec` changed", "image changed in last 10m").
- **Status colors:** user rules (a `tones.yaml` like `health.yaml`: kinds, columns, value patterns); NAME colored by the row's health rule (kinds without a state column); RESTARTS in `warn` for a restart in the last hour.
- **Moving panes:** a keyboard equivalent to move/swap the focused pane (e.g. `⌘⇧⌥` arrows).
- **Windows:** a keyboard move of a pane or tab to another window (or out into a new one); window positions and their layouts kept across restarts (with layout persistence); a split object view moved without its table keeping the table's watch (today it opens its own there; moved in the same tab, it keeps it); a WKWebView check of the cross-window drag (that `pointermove` keeps coming outside the window and the screen coordinates match Wails' window frames: the e2e suite can't drag across browser windows). Seen once, not reproduced yet: in a window a tab had just been dragged out into, neither `⌃D` nor `⌘W` closed its last pane or tab (the window stayed); a retest worked, as did the new window before and after a click into it, and `⌘W` without one. When it recurs, note the pane kind and count, what came just before (a click into the window, a dialog or find bar, `⌘⇥`), and whether other keys (`j`/`k`, typing in a shell) still worked there.
- **Names:** persisted with the layout, once there is layout persistence.
- **Clusters dialog (`⌘⇧O`):** the recent list alone (a key of its own: `⌥⌘O` switches shoot ⇄ control plane now); a reconnect rebuilding a Gardener target's kubeconfig (rotated CA, changed addresses: today a new pick); listing a garden's projects and shoots on request (connects: explicit only); shoots older than Kubernetes 1.20 (gardenlogin's legacy flag form); clipboard kubeconfig import. `⌥⌘O` on panes restored across restarts (with layout persistence); the "plane" toggle for a seed line (a managed seed ⇄ its shoot).
- **Everything in a namespace (`all`):** all namespaces (`all` + `*`, the shell's `kapires-namespaced --all`: heavy on big clusters, so asked first); cluster-scoped types (`kapires-non-namespaced`); counts per kind once `groupBy` lands (P1); what blocks a terminating namespace (P3's stuck-resource forensics builds on it); auto refresh kept with the layout (today per pane, until it closes); the object diff of a row in full (today the versions are the listed metadata, so `d` shows label, annotation, owner and finalizer changes only).
- **Settings editor (`⌘,`):** completion and hover docs from the reference (a YAML schema for Monaco); the other files (`refs.yaml`, `health.yaml`, themes) in the same dialog; completion of command ids and contexts in `keybindings.yaml`; a warning when the file changed on disk while the editor was open.
- **Blame (`b`):** in the object diff (each side's owners: needs the managedFields of the recorded versions, which the watch strips); of a decoded value's lines (a managed resource's manifests have no managedFields of their own: the field holding them, maybe); "only lines set by X" (fold the rest); a jump from a manager to what it is (a controller's pods).
- **Updates:** a "what's new" on the first start after an update (the same dialog, the notes of the versions just installed); an HTTP proxy for the check and the download (Go doesn't read macOS's system proxy settings, and an app started from the Dock has no proxy variables: from the webview's `fetch`, which uses them, or `scutil --proxy`); the release signing key set up (see Development.md) before the first release that ships the updater.
- **Metrics:** per-container breakdown (`top --containers`) in the object view or the row menu; metrics in CEL filters (e.g. `m.cpu > 500`); sparklines of recent values (needs kept samples, which could then also feed time travel); metric columns rendered as `cpu-gauge` once that type exists (P1). Allocation: absolute request/limit columns on pods (`CPU REQ`, `MEM REQ`, …, to see who reserves the most on a node after `⌘J`); the unfinished-pods watch is cluster-wide, so a per-node watch for single-node panes on very large clusters. metrics.k8s.io serves only CPU and memory, so more needs other sources (optional):
  - *Kubelet Summary API, a separate opt-in group:* `nodes/<n>/proxy/stats/summary` (through the API server) for usage metrics.k8s.io doesn't have. Nodes: root/image filesystem used/capacity and inodes (`%DISK`: DiskPressure evictions), network rx/tx (rates from two polls) and errors, PIDs of the max (PIDPressure), memory available/RSS/swap. Pods: ephemeral-storage usage and volume stats, i.e. used/capacity per PVC (a fill level column on PVCs, like `kubectl df-pv`). Costs: needs `nodes/proxy` RBAC (powerful, often not granted: Forbidden shown in the status line like `ErrNoMetrics`), one request per node per poll (a concurrency cap and a slower interval on big clusters), polled since it can't be watched.

## Relationship tree

A regular pane entered through **Relationships…** in `⌘J` or the row menu. The selected object stays at the root; expanding a branch answers “how is this related?” one step at a time. Call the view **Relationships**: ownership, field references and selector matches have different meanings, and none alone proves a runtime dependency or traffic flow.

**Layout.** Keep the existing pane header with cluster, namespace and root kind/name. Below it, an indented outline with disclosure arrows, quiet connector lines, the existing resource-type styling, and a narrow status column. Each object's children are grouped by relationship: **Owned by**, **Owns**, **References**, **Selects pods**, **Runs on** / **Runs pods**, and eventually **Used by**. Only offer applicable groups. Namespace and events stay available through the object's ordinary jump menu. An example after expanding a Service's pods and one pod's references (other branches omitted):

```text
Relationships · service checkout · shop           Refresh

service checkout
└─ ▾ Selects pods (3)                 app=checkout
   ├─ ▾ pod checkout-7d4-a               Running
   │  ├─ ▸ Owned by (1)
   │  ├─ ▸ Runs on (1)
   │  └─ ▾ References
   │     ├─   configmap checkout-config
   │     ├─   secret database            Missing
   │     └─ ▸ pvc checkout-data            Bound
   ├─ ▸ pod checkout-7d4-b               Running
   └─ ▸ pod checkout-7d4-c               Pending

↑↓ move · ←→ fold/expand · ⏎ YAML · ⇧⏎ split
```

The root's relationship groups appear first; object lists and further relationships load when expanded. Show counts only once known, `…` while loading, and an explicit empty result after a successful lookup. Keep kind and name readable; show namespace on a row when it differs from the root's, and API group where needed to disambiguate kinds. Status uses existing health colors plus text; missing, forbidden and unverified are distinct. A missing reference is visible and selectable so its reason can be inspected. Show the selected edge's explanation in a small footer (e.g. `spec.volumes[name=data].persistentVolumeClaim.claimName` or `spec.selector: app=checkout`), with an action to open the referring field in YAML. No automatic inference that an unhealthy relative makes its parent unhealthy.

**Interaction.** `⏎` on Relationships… enters the tree in place; `⇧⏎` opens it in a split, as other jump entries do. Inside the tree:

- `↑`/`↓` or `j`/`k` move through visible rows; `→` expands or moves to the first child; `←` collapses or moves to the parent. Clicking a row selects; its disclosure arrow expands. Use an accessible tree with keyboard focus independent of expansion.
- `⏎` on an object opens its YAML in place; `Esc` returns to the tree with selection, scroll and expansion intact. `⇧⏎` opens YAML in an adjacent split so the tree remains visible. On a relationship group, `⏎` expands/collapses; an explicit **Open as table** action opens the related set with its selector/filter visible.
- `⌘J`, events and the context menu act on the selected object. **Make root** recenters on it and records a history step; `⌘←` returns to the previous root or source view, restoring the tree. No new global shortcut needed initially.
- Find searches the loaded tree by kind/name/namespace, retaining ancestor paths and stating its scope. It does not trigger recursive cluster scans.

**Graph behavior and load.** Kubernetes relationships form a graph. Repeat shared objects under each relevant branch, reusing their fetched data; combine multiple fields from the same parent into one target row with a `2×` explanation. If an object already occurs on the current ancestor path, render a terminal `↩ already above` link that focuses that ancestor. Only direct edges nest: Deployment → ReplicaSet → Pod, Pod → PVC → PV; today's transitive jump shortcuts must retain their intermediate edges instead of appearing to be direct ownership. Selector matches get their own label even when the same objects also occur through ownership.

Expand one level per request, with bounded concurrency, cancellation on pane close/root change, and paged lists (initially 50 children plus **Load more** / **Open as table**). Never silently truncate: display partial results and retry/load actions. Unknown owned kinds and reverse references require explicit scan actions, with scope shown; retain the existing confirmation for a cluster-scoped owned scan. Sort stably by kind/name, preserving focus when results arrive. Start with fetched snapshots and **Refresh**, including “fetched at” per loaded branch; refresh revalidates loaded branches and preserves surviving paths. No recursive watches initially. Opening from a historical/deleted row must identify the root's recorded state and that further lookups use current cluster data; this is not a historical cluster snapshot. Cross-cluster traversal is a later feature.

**Delivery.**

1. Add **Service → selects pods** to the existing jump menu: interpret the Service's plain `spec.selector` map, constrain to its namespace, and carry the label selector into the target pane. An absent/empty selector or `ExternalName` must not select all pods. Describe these as selector matches; EndpointSlice membership/readiness is separate future work.
2. Expose reusable direct relationships by object identity (cluster, GVR, namespace, name, UID where known), independently of a table row. Reuse `internal/relations` rules and bridge lookups; add edge type, provenance, individual target identities or a list query, and explicit load/error/completeness state. Keep the flat jump-menu adapter. Today's relation results contain pipeline targets and flattened owner/storage chains, so they cannot simply be indented into a tree. Service selectors need a dedicated resolver; `refs.yaml` remains for field references.
3. Add the relationship pane, lazy branch loading, history restoration, cycle links, and YAML/table navigation. Ship owners, known owned kinds, direct references and selector relations first. Use the existing owned scan on request. Add **Used by** when reverse references land; configured chains can later reuse the same edges without blocking this first version.
4. Verify Service namespace/empty-selector behavior, direct ownership versus selection, UID recreation, shared targets and cycles, paged/partial/forbidden results, and stale request cancellation. Cover keyboard expansion, YAML return, split opening and root-history restoration in frontend/e2e checks. Then document shipped behavior in the Manual and move implementation notes to Architecture.

## P1 — "Shell parity" (v0.5)

1. **Filtering & aggregating** — `groupBy`/`aggregate` pipeline stages and full stage support in the UI: group-by, count, histogram; `cpu-gauge` column type (gradient badge).
1. **Command palette** — tab-complete operations, targets, aliases, pipeline stages.
   - Targets: object-name completion (`describe po etcd-ma⇥` without a pane on pods) via metadata-only lists — first real consumer of a generic background-fetch layer.
   - Reuse the `⌘O` completion provider (pure ranker + candidates); revisit cmdk for the palette itself.
1. **Saved views / aliases / favorites** — transfer shell muscle memory (`kg` → `kubectl get`, `k get nodes -owide`, `tgd` → `gardenctl target garden landscape-dev`). Favorites = bookmarked clusters with a name. Files: `views/*.yaml`, `aliases.yaml`, `favorites.yaml`.
1. **Shell interop** — export the current pipeline as a `kubectl` + shell one-liner, and import one.

## P2 — "Polishing"

1. **CI on pull requests / pushes** (`make test`, maybe `make e2e`) once the repo is public (free macOS runners); today only release tags build. Needs `make test` green first.
1. **Manual screenshots** — generated by a separate Playwright suite (`make docs-screenshots`, outside the sandbox) against the headless backend replaying demo tapes with realistic names and a prod-labelled context. Start small (overview, YAML view, cheat sheet), then add scenes in batches. Ages and the timeline depend on the Go side's clock, which Playwright can't freeze: backdate `creationTimestamp` in the tapes rather than mocking time.

## P3 — "Operator power" (v1.0)

1. RBAC views
1. From a node's describe output, recognize the pods listed there and allow navigating to them, with all pod operations (via the context menu)
1. **Session recording + saving** — save a session (not every watch diff, but everything else displayed) for later forensics, when one doesn't recall what was actually done on a cluster
1. **Persistent history** — on-disk history buffer (hours, survives restarts); requires secret encryption/exclusion first.
1. **Stuck-resource forensics** — finalizers, `deletionTimestamp`, owner-ref orphan sweep.
1. **Scratch apply** from files.
1. **Cluster navigator** — a browsable garden → project → seed/shoot tree on top of `⌘⇧O` (which already resolves gardenctl targets, dashboard URLs and recent clusters); `shoots/adminkubeconfig` / `viewerkubeconfig` as an alternative to gardenlogin.
1. Cross-cluster compare/diff
1. **Multi-cluster operations** — replaces nested `for ns … for shoot …` loops. Builds on Gardener shoot-kubeconfig access + safety model (dry-run across targets first, then confirm).

## P4 — "Nice to have" (v2.0)

1. Native tooltips into a copy-able/colored pop-over
1. **Recipes** — guarded multi-step workflows (VPA reset, shoot force-delete).
1. **AI chat** — e.g. via an Anthropic endpoint + API key; produces pipelines / proposed actions, never executes mutations without the safety model's confirmation.
2. 1. **Keybinding & theme UI** — editors on top of the config files.
1. **WKWebView smoke suite** — a few tests against the real app for what Chromium/Playwright can't reach: native menu accelerators (⌘W closes a tab, not the window; ⌘R doesn't reload; ⌘P opens no print dialog), menu clicks reaching the dispatcher, IME input in the filter fields. Needs a native harness (XCUITest or an in-app test hook sending real key events); Playwright has no WKWebView driver.
1. Generated TS bindings check in CI; golden-guard hook on `testdata/`; invariant fuzzing (random key sequences and pipeline edits, checking focus, layout tree, bridge and frame budgets after every step).
