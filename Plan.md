# kubewing plan

What's not done yet. What works is in the [Manual](Manual.md), how it's built in [Architecture.md](Architecture.md), developer related topics are in [Development](Development.md). A finished item leaves this file and goes into the manual (if user facing) or readme (if huge/important enough) or development or architecture.

## Next up
- when switching from namespaced to clusterscoped resources, and then switching back to a namespaced one, prefill the namespace field with the last used namespace in that pane/cluster
- when an error happens and it's displayed in the footer, leave some warning sign there plus a number of errors and on clicking allow me to review it again (or dismiss it)
- nit: annotate dialog sometimes cut off by half a line, once typing, it resizes correctly
- command palette should allow to search for multiple terms
- **Reverse references ("used by"):** the field reference rules (`refs.yaml`) read backwards: pods using this secret/configmap/claim, bindings granting this role, attachments of this volume. A `⌘J` section run on request (like the owned scan): a reverse step lists the referring kinds in full unless the field is metadata. `**` patterns expand to concrete paths per listed kind (pod, workload templates, cron job), which also build the target pane's CEL filter.
- **Chains:** transitive jumps as configured sequences of rule ids, `~` reversing a step, e.g. `via: [pod-volume-pvc, pvc-volumename, ~va-pv]`, `show: each | set`. Bounded depth (~3) and lookups; no syntax beyond `via` + `show`. Port today's hand-written storage paths to built-in chains (the bridge tests prove it). Selector- and naming-convention-based relations (deployment → pods, stateful set claims) stay in Go.

## Follow-ups of done features

- **RBAC:** resource-first “who can do this?” searches. Shipped: [access checks for the current connection, service accounts and users](Manual.md#access-checks), service-account grants and role recipients in [RBAC views](Manual.md#rbac-views).
- **Terminal renderer:** programming ligatures in shell/log canvases; native WKWebView input/clipboard smoke coverage.
- **Pane location:** clusters from a plain kubeconfig (not opened with `⌘⇧O`/`⌘J`, no gardenlogin) recognized from inside (a shoot's `kube-system/shoot-info` config map, a seed's gardenlet in `garden`), shared with the jump menu's follow-up.
- **Port-forward reconnects:** a service's forward watching its pod (deleted, not ready: move to another before a client's connection fails, not only once the connection breaks); the dead-connection watch for the plain-SPDY fallback too; keeping the local ports bound while a forward is lost (clients would wait instead of being refused); restoring forwards at launch. Shipped: [lost connections](Manual.md#lost-connections).
- **Logs:** a whole-pane tail for non-pod panes (the union of their pods); saving a tail to a file; an optional timestamp column.
- **Edit:** server-side apply (field manager `kubewing`, conflicts listed with their owners, force), as [Applying YAML](Manual.md#applying-yaml-a) does; recreate for immutable fields (delete + create, confirmed as delete).
- **Applying YAML:** pruning (objects left out of the text deleted, as `kubectl apply --prune` with an ApplySet); a directory, a URL or a kustomization (`-f dir/`, `-k`); `⌘E` decoded values and `⌘J` field jumps in its editor; a click on a previewed object going to its document in the text; a listing (`all`) listed again after an apply.
- **Relationships:** **Used by** when reverse references land; inferred stateful-set and ephemeral claims alongside direct field references; cross-cluster traversal. A graphical overview is deferred unless using the tree shows a concrete need. Shipped behavior: [Relationship tree](Manual.md#relationship-tree).
- **Jump menu clusters:** a garden recognized when not opened by `⌘⇧O` nor matching a gardenctl garden's API server (e.g. `Shoot` rows of a virtual garden reached through a port-forward); a shoot's or seed's other clusters from inside the cluster (a shoot's `kube-system/shoot-info` config map, a seed's `garden` namespace); `⌘J` on a project row → the project in the garden.
- **Rollout history:** revision ticks on the time-travel timeline; `⇧H` on a `spec.template` field of a workload falling back to its revisions when nothing was recorded; a live view of a stuck rollout (pods by revision, the `Progressing` condition, scaling events); undo to a revision (`kubectl rollout undo --to-revision`, with a preview) and pause/resume. Shipped: [rollout history](Manual.md#rollout-history).
- **Theme style:** the label font's letter spacing in the table's column headers (canvas); glow and frames in shell and log output (Ghostty's canvas).
- **Command palette (`⌘P`):** user-defined aliases (`aliases.yaml`: stored pipelines with parameters, completed like commands); recent lines kept across launches (today: the session's commands); `group` / `count` stages once filtering & aggregating lands; names from a pane's live watch when one already lists the type (today always a metadata list); the `⌘J` entries of a typed target without landing on it first. Shipped: [command palette](Manual.md#command-palette-p).
- **Settings editor (`⌘,`):** completion and hover docs from the reference (a YAML schema for Monaco); the other files (`refs.yaml`, `health.yaml`, `favorites.yaml`, themes) in the same dialog; completion of command ids and contexts in `keybindings.yaml`; a warning when the file changed on disk while the editor was open.

## P1 — "Shell parity" (v1.x)

1. **Filtering & aggregating** — `groupBy`/`aggregate` pipeline stages and full stage support in the UI: group-by, count, histogram.
1. **Shell interop** — export the current pipeline as a `kubectl` + shell one-liner, and import one.

## P3 — "Operator power" (v2.0)

1. **Stuck-resource forensics** — finalizers, `deletionTimestamp`, owner-ref orphan sweep.
1. **Multi-cluster operations** — replaces nested `for ns … for shoot …` loops. Builds on Gardener shoot-kubeconfig access + safety model (dry-run across targets first, then confirm).

## P4 — "Nice to have" (v3.0)

1. **Recipes** — guarded multi-step workflows (VPA reset, shoot force-delete).
1. **WKWebView smoke suite** — a few tests against the real app for what Chromium/Playwright can't reach: native menu accelerators (⌘W closes a tab, not the window; ⌘R doesn't reload; ⌘P opens no print dialog), menu clicks reaching the dispatcher, IME input in the filter fields. Needs a native harness (XCUITest or an in-app test hook sending real key events); Playwright has no WKWebView driver.
1. Generated TS bindings check in CI; golden-guard hook on `testdata/`; invariant fuzzing (random key sequences and pipeline edits, checking focus, layout tree, bridge and frame budgets after every step).
