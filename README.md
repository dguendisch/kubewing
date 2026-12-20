# kubewing 🪽

A vibe-coded, keyboard-driven desktop UI for Kubernetes. The tools you reach for in `kubectl`, grep / watch / diff / viddy, and a terminal multiplexer, together in tabs and splits. Knows [Gardener](https://github.com/gardener/gardener) clusters and hierarchy.

[Download for macOS](https://github.com/dguendisch/kubewing/releases) · [Manual](Manual.md) · [Changelog](Changelog.md) · [Development](Development.md)

![kubewing workspace with a live pod table, CPU and memory metrics, and pod logs in a split below](docs/screenshots/workspace.png)

*Keep resources and logs together in one workspace. Screenshots show the real UI with simulated clusters and sample data.*

## Quick start

macOS (Apple silicon): download the zip from the [releases](https://github.com/dguendisch/kubewing/releases), unpack it and move `kubewing.app` to `/Applications`. It isn't notarized, so allow the first launch once (see [Installing](Manual.md#installing)). After that it updates itself (see [Updates](Manual.md#updates)).

From source:

```sh
make deps
make run
```

kubewing opens on your kubeconfig's current context. Press `⌘O` to open another resource, `⌘P` for the command palette (every command by name, kubectl-style lines like `describe po etcd-0` completed), `?` to display keyboard shortcuts.

## A tour of kubewing

### Live tables, useful filters

Watch **any resource, CRDs included**, with the server's columns, custom path/CEL columns, and pod or node CPU and memory (`m`). Column settings are saved per resource type. Narrow the view with **fzf-style grep, label selectors, and CEL**, with completion from the live objects.

![Live pod table with readiness, CPU and memory metrics, and a context menu offering YAML, logs, shells, debugging, port-forwarding and more](docs/screenshots/live-tables.png)

Right-click a row (or press `⌘⏎`) for its available actions and keyboard shortcuts.

Need the whole namespace? Open `all` to list every object of every type, including what `kubectl get all` leaves out. Refresh with `⌘R` to see what changed.

### Rewind a rollout

**Record changes with `⇧R`, then time travel with `t`.** Scrub the entire table back in time, deleted objects included. Open an object's diff to step through versions and see exactly which fields changed; `⇧H` on a YAML field shows its history.

![Recorded deployment changes with a timeline beside a YAML diff showing a container image update](docs/screenshots/time-travel.png)

No recording needed for what the cluster keeps anyway: **rollout history in the row menu shows a deployment's, stateful set's or daemon set's rollout history**, and its diff steps from revision to revision.

Changes are keyed by UID: changed cells, added and deleted rows, and a marker for changes outside the visible columns. AGE ticks, resourceVersion, managedFields and heartbeats stay out of the diff. A recreated object is a removal plus an addition.

### Decode, then go deeper

Press **`⏎` on a YAML value** to unwrap base64 → gzip/brotli → YAML/JSON. Keep going through nested values: secret → kubeconfig → CA → certificate. Certificates, matching keys and JWTs get readable views; decoded diffs reveal changes inside compressed blobs.

![A Secret's base64 and Brotli payload decoded into manifests, beside the kubeconfig decoded from the nested Secret](docs/screenshots/decode.png)

### Follow the connections

**`⌘J` jumps between related resources**: owners, workloads and their pods, claims → volumes → attachments, and events. `⌘`-click a reference in YAML to open its target, then go back and forward like a browser. Reference rules are extendable in `refs.yaml`.

![Pod table beside its YAML and the jump menu linking to its ReplicaSet, Deployment, node and events](docs/screenshots/resource-navigation.png)

For **Gardener**, jump from a shoot or seed straight into its cluster or control plane.

### Find out who set a field

Press **`b` in the YAML view** for a `kubectl blame`-style gutter showing field managers from managedFields. It works in the editor too (`⌘B`).

![Deployment YAML with field ownership in the gutter, including kubectl, the autoscaler and kube-controller-manager](docs/screenshots/blame.png)

### Make it yours

**Themes change more than colors.** Besides the default and `blue`, two built-in cyberpunk themes turn kubewing into a sci-fi heads-up display: condensed uppercase labels, cut corners, corner brackets and a soft glow, READY as bars and markers before states, with a faint grid and scanlines over the window. `cyberpunk-blue` is cyan on navy, `cyberpunk-orange` keeps the default colors. `space` goes for a skinned player instead: brushed metal around the panes and glowing displays inside. `elegant` keeps the default colors and lifts the panes off the window as rounded cards, with healthy states in green.

![The pod table, its YAML and the jump menu twice: in front in the space theme, with brushed-metal chrome around glowing displays; behind in the cyberpunk-blue theme, with cyan corner brackets, uppercase condensed labels and diamond markers before states](docs/screenshots/themes.png)

Set `theme: space` or `theme: cyberpunk-blue` in `config.yaml`, or mix the same style tokens into your own `themes/<name>.yaml` (see [Themes](Manual.md#themes)).

## Work from the same workspace

- **Logs and shells:** live-filtered pod logs, exec, debug containers and node shells. Open your own shell with `⌃T` / `⌃⇧T`; its kubeconfig follows the pane's context and namespace, ready for `kubectl`, `helm` or your scripts.
- **Port-forwards:** forward pods and services, with completion on available ports.
- **Bulk actions:** mark rows with `⇧↓`, `⇧` / `⌘`-click or `⌘A`, then delete, label, annotate, scale or restart them under one confirmation. Debug every marked pod in its own pane.
- **Editing:** review a server dry-run diff before writing. Only the change is sent; conflicts prevent overwriting someone else's edits.
- **Applying YAML:** paste, type or drop manifests with `a`, see what each object would do in a dry-run diff, then apply them server-side.
- **Your layout, your keys:** tabs, movable split panes, a native menu bar, rebindable keys and a `?` cheat sheet. Launching from another terminal opens a tab on that terminal's kubeconfig.
- **Favorites:** star a cluster with `⌘B`, give it a nickname, a namespace and a resource, and type the nickname in `⌘⇧O` to open it right there. `favorites.yaml` travels with your config.
- **Safety per context:** label production in red, make contexts read-only, and require typed names for strict confirmations. The backend enforces the rules with single-use tokens bound to the exact object.

## Docs

- [Manual](Manual.md): how to use everything.
- [Architecture](Architecture.md): how it's built and why.
- [Development](Development.md): building, running, testing.
- [Plan](Plan.md): what's next.
