# kubewing plan

What's not done yet. What works is in the [Manual](Manual.md), how it's built in [Architecture.md](Architecture.md), developer related topics are in [Development](Development.md). A finished item leaves this file and goes into the manual (if user facing) or readme (if huge/important enough) or development or architecture.

## Next up
- **Reverse references ("used by"):** the field reference rules (`refs.yaml`) read backwards: pods using this secret/configmap/claim, bindings granting this role, attachments of this volume. A `⌘J` section run on request (like the owned scan): a reverse step lists the referring kinds in full unless the field is metadata. `**` patterns expand to concrete paths per listed kind (pod, workload templates, cron job), which also build the target pane's CEL filter.
- **Chains:** transitive jumps as configured sequences of rule ids, `~` reversing a step, e.g. `via: [pod-volume-pvc, pvc-volumename, ~va-pv]`, `show: each | set`. Bounded depth (~3) and lookups; no syntax beyond `via` + `show`. Port today's hand-written storage paths to built-in chains (the bridge tests prove it). Selector- and naming-convention-based relations (deployment → pods, stateful set claims) stay in Go.

## Follow-ups of done features

- **Terminal renderer:** programming ligatures in shell/log canvases; native WKWebView input/clipboard smoke coverage.
- **Hide healthy:** a "why not healthy" hint (the failing check of the rule, e.g. in the row tooltip or the YAML view); more Gardener kinds once asked for (BackupBucket/BackupEntry live in `extensions.gardener.cloud` and `core.gardener.cloud`, ControllerInstallation, ManagedSeed).
- **Pane location:** clusters from a plain kubeconfig (not opened with `⌘⇧O`/`⌘J`, no gardenlogin) recognized from inside (a shoot's `kube-system/shoot-info` config map, a seed's gardenlet in `garden`), shared with the jump menu's follow-up.
- **Logs:** a whole-pane tail for non-pod panes (the union of their pods); saving a tail to a file; an optional timestamp column.
- **Editing decoded values (`⌘E`):** a readable preview: `EditCheck` also returns decoded diffs of the fields edited through a level (both sides with the same chain), offered beside the object diff (today it's one encoded value against another); blame and `⌘J` inside a decoded level; `Esc` from the preview back to the level it was submitted from (today: the object's editor).
- **Edit:** server-side apply (field manager `kubewing`, conflicts listed with their owners, force); recreate for immutable fields (delete + create, confirmed as delete); applying from files (see Scratch apply).
- **Jump menu references / relationship tree:** svc → pods by selector, then a pane for exploring an object's relationships recursively. See [Relationship tree](#relationship-tree).
- **Jump menu clusters:** a garden recognized when not opened by `⌘⇧O` nor matching a gardenctl garden's API server (e.g. `Shoot` rows of a virtual garden reached through a port-forward); a shoot's or seed's other clusters from inside the cluster (a shoot's `kube-system/shoot-info` config map, a seed's `garden` namespace); `⌘J` on a project row → the project in the garden.
- **Field jumps:** a `*KeyRef` landing at `data.<key>` in the target's YAML; references inside decoded YAML (a managed resource's manifests); `⌘←` after a jump from the YAML back to the YAML at the same line (today: to the object view, cursor at the top).
- **Field-path diff:** list items matched via OpenAPI `x-kubernetes-list-map-keys` (today: by `name`/`type`/… heuristics); "what changed" on the "changed, not visible" marker; a change stream for filters ("only rows whose `spec` changed", "image changed in last 10m").
- **Status colors:** user rules (a `tones.yaml` like `health.yaml`: kinds, columns, value patterns); NAME colored by the row's health rule (kinds without a state column); RESTARTS in `warn` for a restart in the last hour.
- **Names:** persisted with the layout, once there is layout persistence.
- **Settings editor (`⌘,`):** completion and hover docs from the reference (a YAML schema for Monaco); the other files (`refs.yaml`, `health.yaml`, themes) in the same dialog; completion of command ids and contexts in `keybindings.yaml`; a warning when the file changed on disk while the editor was open.
- **Metrics:** counter rates from successive exporter samples; per-container breakdown (`top --containers`) in the object view or the row menu; metrics in CEL filters (e.g. `m.cpu > 500`); sparklines of recent values (needs kept samples, which could then also feed time travel). Allocation: absolute request/limit columns on pods (`CPU REQ`, `MEM REQ`, …, to see who reserves the most on a node after `⌘J`); the unfinished-pods watch is cluster-wide, so a per-node watch for single-node panes on very large clusters. metrics.k8s.io serves only CPU and memory, so more needs other sources (optional):
  - *Kubelet Summary API, a separate opt-in group:* `nodes/<n>/proxy/stats/summary` (through the API server) for usage metrics.k8s.io doesn't have. Nodes: root/image filesystem used/capacity and inodes (`%DISK`: DiskPressure evictions), network rx/tx (rates from two polls) and errors, PIDs of the max (PIDPressure), memory available/RSS/swap. Pods: ephemeral-storage usage and volume stats, i.e. used/capacity per PVC (a fill level column on PVCs, like `kubectl df-pv`). Costs: needs `nodes/proxy` RBAC (powerful, often not granted: Forbidden shown in the status line like `ErrNoMetrics`), one request per node per poll (a concurrency cap and a slower interval on big clusters), polled since it can't be watched.

## Relationship tree

A regular pane entered through **Relationships…** in `⌘J` or the row menu. The selected object stays at the root; expanding a branch answers “how is this related?” one step at a time. Call the view **Relationships**: ownership, field references and selector matches have different meanings, and none alone proves a runtime dependency or traffic flow.

**UI choice: a tree with aligned status text.** Think of a file explorer: compact rows, expandable branches and a detail beside each resource. The hierarchy explains the path from the root, while the status alignment makes siblings easy to scan. This fits narrow split panes and kubewing's existing keyboard interaction.

| Presentation | Role | Tradeoff |
|---|---|---|
| Expandable tree | Default relationship view | Keeps names, relationship labels and the route from the root readable; shared objects can appear in several branches. |
| Ordinary resource table | **Open as table** on a related set | Best for comparing many pods, sorting, metrics and bulk actions; the tree preserves the exploration path. |
| Graphical boxes and edges | Possible later overview of a bounded set of relationships | Shows shared targets and converging paths well, but needs more space, layout rules and pan/zoom controls as the set grows. |

The first version delivers the tree and table navigation. A later **Graph** mode could visualize the same loaded relationships with labeled edges and a stable layered layout; changing presentation would not fetch further relationships. Validate that need after using the tree on real troubleshooting tasks.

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

Use the existing font, row density, selection highlight and theme tokens. Relationship labels are muted; resource kinds use the existing accent; connector lines stay quiet. The resource area takes the remaining width beside a compact status area. Long names have a full-value tooltip and appear in the selection footer; narrow panes show status inline. Selection and keyboard focus belong to the whole row. The footer explains the selected relationship, and YAML opens through the existing in-place or split interaction.

The root's relationship groups appear first; object lists and further relationships load when expanded. Show counts only once known, `…` while loading, and an explicit empty result after a successful lookup. Keep kind and name readable; show namespace on a row when it differs from the root's, and API group where needed to disambiguate kinds. Status uses existing health colors plus text; missing, forbidden and unverified are distinct. A missing reference is visible and selectable so its reason can be inspected. Show the selected edge's explanation in a small footer (e.g. `spec.volumes[name=data].persistentVolumeClaim.claimName` or `spec.selector: app=checkout`), with an action to open the referring field in YAML. No automatic inference that an unhealthy relative makes its parent unhealthy.

**Interaction.** `⏎` on Relationships… enters the tree in place; `⇧⏎` opens it in a split, as other jump entries do. Inside the tree:

- `↑`/`↓` or `j`/`k` move through visible rows; `→` expands or moves to the first child; `←` collapses or moves to the parent. Clicking a row selects; its disclosure arrow expands. Use an accessible tree with keyboard focus independent of expansion.
- `⏎` on an object opens its YAML in place; `Esc` returns to the tree with selection, scroll and expansion intact. `⇧⏎` opens YAML in an adjacent split so the tree remains visible. On a relationship group, `⏎` expands/collapses; an explicit **Open as table** action opens the related set with its selector/filter visible, including matches beyond the loaded tree page. For a mixed-kind group, choose the resource kind first.
- `⌘J`, events and the context menu act on the selected object. **Make root** recenters on it and records a history step; `⌘←` returns to the previous root or source view, restoring the tree. No new global shortcut needed initially.
- Find searches the loaded tree by kind/name/namespace, retaining ancestor paths and stating its scope. It does not trigger recursive cluster scans.

**Graph behavior and load.** Kubernetes relationships form a graph. Repeat shared objects under each relevant branch, reusing their fetched data; combine multiple fields from the same parent into one target row with a `2×` explanation. If an object already occurs on the current ancestor path, render a terminal `↩ already above` link that focuses that ancestor. Only direct edges nest: Deployment → ReplicaSet → Pod, Pod → PVC → PV; today's transitive jump shortcuts must retain their intermediate edges instead of appearing to be direct ownership. Selector matches get their own label even when the same objects also occur through ownership.

Expand one level per request, with bounded concurrency, cancellation on pane close/root change, and paged lists (initially 50 children plus **Load more** / **Open as table**). Never silently truncate: display partial results and retry/load actions. Unknown owned kinds and reverse references require explicit scan actions, with scope shown; retain the existing confirmation for a cluster-scoped owned scan. Sort stably by kind/name, preserving focus when results arrive. Start with fetched snapshots and **Refresh**, including “fetched at” per loaded branch; refresh revalidates loaded branches and preserves surviving paths. No recursive watches initially. Opening from a historical/deleted row must identify the root's recorded state and that further lookups use current cluster data; this is not a historical cluster snapshot. Cross-cluster traversal is a later feature.

**Frontend approach.** Render a React DOM tree with `tree` / `treeitem` semantics and status included in each row's accessible description. Project expanded branches into a flat visible-row list for keyboard movement and, if needed, windowing. Keep resource identity separate from its occurrence path: fetch/cache an object once, but store selection and expansion per path so shared targets behave independently under different branches. Integrate with the pane, command and navigation-history stores; ordinary table navigation continues through the existing pipeline targets.

**Delivery.**

1. Add **Service → selects pods** to the existing jump menu: interpret the Service's plain `spec.selector` map, constrain to its namespace, and carry the label selector into the target pane. An absent/empty selector or `ExternalName` must not select all pods. Describe these as selector matches; EndpointSlice membership/readiness is separate future work.
2. Expose reusable direct relationships by object identity (cluster, GVR, namespace, name, UID where known), independently of a table row. Reuse `internal/relations` rules and bridge lookups; add edge type, provenance, individual target identities or a list query, and explicit load/error/completeness state. Keep the flat jump-menu adapter. Today's relation results contain pipeline targets and flattened owner/storage chains, so they cannot simply be indented into a tree. Service selectors need a dedicated resolver; `refs.yaml` remains for field references.
3. Add the relationship pane, lazy branch loading, history restoration, cycle links, and YAML/table navigation. Ship owners, known owned kinds, direct references and selector relations first. Use the existing owned scan on request. Add **Used by** when reverse references land; configured chains can later reuse the same edges without blocking this first version.
4. Verify Service namespace/empty-selector behavior, direct ownership versus selection, UID recreation, shared targets and cycles, paged/partial/forbidden results, and stale request cancellation. Cover keyboard expansion, YAML return, split opening and root-history restoration in frontend/e2e checks. Then document shipped behavior in the Manual and move implementation notes to Architecture.

## P1 — "Shell parity" (v0.5)

1. **Filtering & aggregating** — `groupBy`/`aggregate` pipeline stages and full stage support in the UI: group-by, count, histogram.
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
