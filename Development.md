# Developing kubewing

Building, running and testing kubewing. How it's built: [Architecture.md](Architecture.md). What's next: [Plan.md](Plan.md).

## Toolchain

All toolchain caches live in `.cache/` inside the repo (Go modules and build cache, npm cache, Playwright's Chromium): nothing is written globally. The Makefile sets the environment (`GOPATH`, `GOCACHE`, `PLAYWRIGHT_BROWSERS_PATH`, …), so go through `make`.

```sh
make deps              # Go modules, npm packages, Playwright Chromium (needs network)
make outdated          # what's behind and what's vulnerable, changes nothing (see Dependencies)
make update            # the safe dependency updates, then make test (see Dependencies)
make run               # build and start the app (as bin/kubewing.app, for the Dock icon), in the foreground (-wait)
make app               # build bin/kubewing.app only
make test              # lint + Go (race) + frontend unit tests
make e2e               # Playwright (Chromium) against the headless backend replaying testdata/tapes
make e2e GREP='ctrl.tab'   # only tests whose title (incl. describe) matches the regex
make e2e FAILED=1      # only the last run's failures (none: passes)
make e2e ARGS=e2e/app.spec.ts:123   # anything else for `playwright test` (a line, --headed, --debug, …)
make e2e WORKERS=8     # parallel workers (default 2; 8 for the full suite), each with its own backend and Vite server
make headless          # backend over WebSocket on :7777 replaying tapes + testdata/catalog.yaml (TAPES= for your real kubeconfig)
make golden-update     # regenerate the view goldens, then review the diff on its own
make icon              # regenerate the favicon and .icns from build/appicon.png
make dist              # the release zip: bin/kubewing-<version>-macos-arm64.zip (+ .sha256)
make sign              # its signature for the updater (.sig), key in $KUBEWING_SIGNING_KEY (see Release signing)
make release BUMP=…    # tag the next release (see Releases)
```

`make e2e` and `make icon` can't run inside the macOS sandbox (Chromium needs Mach ports; `iconutil` needs the system temp dir). Never call `npx playwright test` or `npx playwright install` directly: only the Makefile points Playwright at the browsers in `.cache/ms-playwright`.

## Browser dev

The frontend can run in a browser against the headless backend, with Vite's hot reload:

```sh
make headless                                       # terminal 1: replays testdata/tapes
cd frontend && VITE_KW_TRANSPORT=ws npx vite        # terminal 2
```

`make headless TAPES=` uses your real kubeconfig instead of tapes.

### Tapes

Scenario tapes (`testdata/tapes/*.yaml`) are scripted fake clusters: starting objects plus timed watch events (add, update, delete, relist, recreate under the same name). They drive the goldens, and the headless E2E backend. `testdata/catalog.yaml` is the fake catalog for completion. `filter: true` tapes (`rel-*`) honor namespace and selectors and serve metadata, acting as a fake API for the jump menu (a tape serves its first object's kind; a group without a version, as in RBAC's `apiGroup`, takes any tape of that group and kind). The headless backend also fakes actions (an echo shell, port-forward, logs). A fake port-forward ends with "lost connection to pod" when its pod is deleted, and refuses a pod the tapes don't have (any more), so a lost forward's reconnect attempts fail until it's stopped; the e2e test of that applies a pod of its own and deletes it, so no fixture pod goes for the backend's lifetime. `rel-services` serves services for port-forward: their selectors pick `rel-pods`' pods (`web-7d9f-a` is the ready one, so it's chosen), with a named target port, a UDP-only port, one without a selector and one matching no pods. A tape's `nodeExporter:` maps node names to Prometheus text responses, parsed by the real exporter decoder; `nodes.yaml` supplies two nodes and leaves the third unavailable for partial-failure coverage. A tape's `metrics:` (usage by `namespace/name`, `/name` for nodes) fakes metrics.k8s.io for the metric columns; a tape without it is a cluster without metrics-server. `lookupOnly: true` tapes (`garden-*`) only serve the clusters dialog's garden lookups (shoots, projects, the shoots' CA config maps as `configmaps`), staying out of the jump menu's kinds; `testdata/garden/` supplies the matching gardenctl fixtures (config, garden kubeconfig and session target), staged by the E2E launcher as described below. `unfinished-pods.yaml` serves the pods the nodes' allocation columns watch (with ephemeral storage and a GPU, which `nodes.yaml`'s first node offers) (any `pods` source with the unfinished-pods field selector); its `listDelay: 1s` delays the first list, as a big cluster would (the loading state). A tape's `listProgress: {items, total}` is reported while `listDelay` holds the list back, as an API server's pages report what remains: `e2e-slow` shows the syncing progress for 2 s. Watches strip `managedFields` as the cluster sources do; only the blame's read (`GetManaged`) sees them, and an edit adds its fields as `kubewing`'s: `e2e-blame` has a deployment with several managers and one without any. `e2e-apply` serves a kind no other tape does (`Setting`), so what the apply tests create lands there and no other tape changes; its objects fake a field owned by another manager (a conflict unless forced) and an admission webhook's refusal.

The E2E launcher (`frontend/e2e/backend.sh`) builds the backend once and starts one per Playwright worker (`WORKERS=`), on ports 7777+i, each behind its own Vite server on 5199+i with its own dependency cache (`node_modules/.vite/e2e-<i>`); a worker reaches its pair through `baseURL` (`parallelIndex`). Tests run fully parallel; a worker gets them in file order, so a test may only rely on backend state an earlier test left if both are in a `test.describe.configure({ mode: "default" })` group, which one worker runs in order. For each backend, it stages `testdata/garden/`'s config and session targets in a private temporary garden home, preserving target modification times and setting private permissions. It passes that home as `-garden`; the backend only reads it, with the same directory validation as real gardenctl sessions. Headless shells use a separate private root with a `sessions/` directory. The launcher cleans up the backend, garden home, empty kubeconfig, state and shell temporary trees on exit; repository fixtures stay unchanged. The backend runs from the repo root so the fixture config's relative kubeconfig paths still work.

## Tests

| Suite | What | Run |
|---|---|---|
| Goldens | `internal/view/testdata/*.golden`: tapes replayed through the view, frames compared to the golden files. They are the spec: change them only with `make golden-update` and review that diff on its own. | `make test-go` |
| Properties | `rapid`: sort doesn't affect markers, a no-op relist produces no frame, rows never leave the viewport, no unchanged resends. | `make test-go` |
| Bridge budget | 10k objects under an event storm → ≤ 10 Hz, ≤ viewport rows per frame. | `make test-go` |
| Catalog | never connects to a context without an open pane; partial discovery stays usable; failed refreshes keep the last good state; CRD/namespace watches and resolve misses trigger refetches. | `make test-go` |
| Frontend units | keymap (collisions, suppressed webview defaults), layout/command/MRU invariants under 3000 random ops, directional tile focus, cell layout, row cache, completion ranking, cheat sheet and row menu completeness. | `make test-fe` (or `npx vitest run` in `frontend/`) |
| E2E | Playwright drives Chromium against the headless backend; asserts via `window.__kw.inspect()` and ARIA snapshots, never pixels. A detached window is a popup (`window.open`, its own connection with `?window=`); since a browser can't drag outside its window, tests drop into another window through `__kw.sendPane` / `__kw.sendTab` and outside every window through `__kw.detachPane` / `__kw.detachTab`, the drop's own code paths. The backend gets an empty `KUBECONFIG`: a tape pane counts as the current context, so your own kubeconfig's (e.g. a gardenctl target) would leak into the tests. Its config directory is a copy of `testdata/config` (kubewing writes `favorites.yaml` there), so tests never change the fixture. | `make e2e` |
| Lint | `gofmt`, no raw colors outside theme tokens, and the theme's color and style token lists in sync between `theme.css`, the frontend and Go (`frontend/scripts/lint-tokens.mjs`). | `make lint` |

E2E specs import `test` and `expect` from `./fixtures`. The shared context fixture completes the backend WebSocket close handshakes in all remaining pages and popups before Playwright disposes the browser context. This prevents Vite's `EPIPE`/`ECONNRESET` noise from cutting off replies during teardown; a close that fails or takes more than five seconds fails the test, and proxy errors remain visible.

Inside a sandbox, Go needs a writable build cache: `GOCACHE=$TMPDIR/gocache go test ./internal/...`. The local-terminal PTY tests (`TestRunPTY*` in `internal/source`) skip where `/dev/ptmx` can't be opened (the macOS sandbox); run them outside it.

## Dependencies

Once a month, by hand: nothing updates the dependencies on its own. They live in `go.mod` (and its `toolchain` line), `frontend/package.json`, `.node-version`, and the actions pinned by commit in `.github/workflows/`. `scripts/deps.sh` is behind both commands; both need network.

```sh
make outdated          # report only: modules, toolchains, actions, vulnerabilities (govulncheck, npm audit)
make update            # the safe updates below, then make frontend test; AGE=14 waits longer for npm releases
make e2e               # outside the sandbox
```

`make update` takes:

- Go's direct modules to their latest, `k8s.io/*` only within their minor (a new Kubernetes minor is a change of its own). The indirect ones follow from them, except a module govulncheck finds the code calling into a vulnerability of: that one is raised to the fixing version.
- The Go toolchain (`toolchain` in `go.mod`) to the latest patch of `go`'s version, so the standard library's security fixes arrive too. Go downloads it into `.cache/` by itself.
- npm packages within `package.json`'s ranges (`^`), only releases older than 7 days (`AGE=`): a compromised release is usually caught within days. An exact version is held.
- Playwright's Chromium, for a new `@playwright/test`.

It refuses while `go.mod`, `go.sum` or `frontend/package*.json` have uncommitted changes, so its result is a diff of its own. It ends with the diff's stat and the vulnerabilities left.

`make outdated`'s npm table says per package what `make update` does with it: takes the version, waits for its cooldown (with the day it's old enough), or leaves it to you (held, or beyond the range). Same `AGE=`.

The monthly routine:

1. `make outdated`: a look at what's behind, and whether anything is urgent (a vulnerability the code reaches can't wait for the month).
2. `make update`, then `make e2e`. If something breaks, find the package (`git diff frontend/package-lock.json`, `go.mod`), hold it back (an exact version in `package.json`; `go get module@version` for Go) and note why in Plan.md.
3. Run the app (`make run`) and click through: the tests don't cover Monaco, Ghostty Web, dockview and the grid's rendering everywhere.
4. Commit the safe updates on their own.
5. What `make outdated` still lists, one change each (a branch, `make test`, `make e2e`, the app), whenever there's time:
   - Majors (npm's "Latest" beyond "Wanted"), and any `0.x` minor (it may break).
   - The held ones: the exact versions in `package.json` (Monaco, Ghostty Web, dockview, glide-data-grid) and wails. Wails' Go module and `@wailsio/runtime` change together, to the same version (`go get github.com/wailsapp/wails/v3@vX` and `npm install --save-exact @wailsio/runtime@X`); its download needs to run outside the sandbox (the module ships `.vscode/` folders). `internal/app/zoom_darwin.go` calls two of wails' private Objective-C methods (`zoomAnimationIsRunning`, `stepZoomAnimationAtTime:`): check they still exist in the new version (`grep` its `pkg/application/webview_window_darwin.m`), and try maximising a window in the app.
   - A new Kubernetes minor: `go get k8s.io/api@v0.X k8s.io/apimachinery@v0.X …`, every `k8s.io/*` module in `go.mod` at once. Then check its APIs (see "Kubernetes API versions" in Architecture.md):
     1. Read the release's deprecations, removals and graduations (the release blog post and the "Deprecation" and "API Change" sections of `CHANGELOG-1.X.md`).
     2. List the group versions the code names itself: `grep -rnE '"[a-z0-9.-]*(k8s\.io|x-k8s\.io)?/?v[0-9]+((alpha|beta)[0-9]+)?"|Version: *"v' internal --include='*.go' | grep -v _test`. Resources reached through discovery need nothing.
     3. A graduated one (as `metrics.k8s.io/v1` in 1.37): add the new version at the front of its list, keep the old one as a fallback, and add a test case for each. A removed one: drop it once no cluster kubewing supports serves only that version.
     4. Update "built against Kubernetes 1.X" in Manual.md's "Supported Kubernetes versions".
   - Node: `.node-version` should be a supported release, an LTS (even majors). The report says when it's past its end of life. Install that Node locally too: with Homebrew, `brew upgrade node` while its `node` formula is that major, else the versioned formula (`brew install node@26`, then `brew unlink node && brew link --overwrite node@26`, since `node@` formulae are keg-only). The native modules in `node_modules` are prebuilt N-API binaries and survive the switch; still, `make deps`, `make test` and `make e2e` afterwards.
   - Actions: the report prints the new `uses:` line (commit and version comment) to paste into the workflow. Read the action's release notes first; a dispatched run of the workflow (Actions → release → Run workflow) tries it without a release.
   - A newer Go minor: `go` in `go.mod` (and `toolchain`).
6. A dependency change gets a line in `Changelog.md` only if users notice it (a fixed bug, a security fix in what kubewing does, a new minimum macOS).

Held on purpose:

- `ghostty-web` on 0.4.0: the shared terminal adapter uses its public VT, canvas, input and fit APIs. The bundled WASM in `frontend/src/term/vendor/` adds scrollback wrap access and fixes combining characters at a pending wrap; its README records the source revisions and rebuild procedure (`bash scripts/build-ghostty.sh` with Zig 0.15.2). Normal builds use the checked-in asset. On upgrades, check byte-based scrollback, graphemes while scrolled, keyboard/mouse protocols, clipboard settings, live config reloads and the bundled WASM asset. `make e2e GREP='Ghostty|terminal|shell|^logs'` covers these paths; also try the native app for WKWebView input, fonts and clipboard.

- `marked` on 4.x: glide-data-grid brings that version anyway, and its lexer is all the release notes need (see Architecture.md).
- `dompurify` (an override in `package.json`): monaco-editor's, pinned to a fixed version. Raise it when `npm audit` reports it, and drop the override once Monaco brings a newer one itself (`npm ls dompurify`).
- `npm outdated` lists vitest's "Latest" as 4.x: that's npm's `latest` tag lagging behind 5.x, not a downgrade.
- `npm audit` fixes that "require `--force`" downgrade a dependency: don't. Note them and wait for the dependency's fix.

## Releases

### Changelog

`Changelog.md` records what changed for users, newest first: entries go under `## [Unreleased]`, grouped as `### Added` (new features), `### Changed` (changed behavior), `### Fixed` (bugs) and `### Removed`. One line per change, written for users like the manual (no internal names). Tests, refactoring, CI and tooling get no entry. The released sections (`## [X.Y.Z] - YYYY-MM-DD`) are written by `make release`, not by hand.

### Releasing

A release is a pushed tag `vX.Y.Z` (or a release candidate `vX.Y.Z-rc.N`). `make release` creates it locally, pushing it is up to you. First make sure `Changelog.md`'s `## [Unreleased]` section lists the release's changes:

```sh
make release BUMP=minor RC=1   # v0.2.0-rc.1; again: v0.2.0-rc.2, …
make release BUMP=minor        # v0.2.0: promotes the candidates (the same commit or a later one)
make release BUMP=patch        # v0.2.1
make release BUMP=major DRY=1  # only shows the next tag and its notes
git push --atomic origin main v0.2.0   # publishes a final (and its changelog commit)
git push origin v0.2.0-rc.1    # publishes a candidate
```

- The bump counts from the newest final release (no release yet: from `0.0.0`, so the first `BUMP=minor` is `v0.1.0`). Candidates count per version, so `BUMP=minor RC=1` after `v0.2.0-rc.2` is `v0.2.0-rc.3`.
- It refuses unless you're on `main` with a clean working tree and `main` equals `origin/main` (the tag must point at a commit GitHub has), and one commit gets one release (only a final may join its own candidates). It runs `make test` first (`SKIP_TESTS=1` skips it).
- The release notes are `Changelog.md`'s `## [Unreleased]` section (it refuses an empty one). Check them with `DRY=1` first: nothing asks before tagging, since nothing is published before the push. A final then stamps the section (`## [Unreleased]` stays, empty, above `## [X.Y.Z] - date`) and commits that as `release: vX.Y.Z`, so the tag points at that commit; a candidate commits nothing and its notes are the whole section so far. The annotated tag's message carries the notes. A tag pushed by mistake: `git push origin :refs/tags/vX.Y.Z` before the workflow publishes, else delete the release on GitHub too.
- Pushing the tag runs `.github/workflows/release.yml` on a macOS arm64 runner: it checks the tag is annotated and on `main`, runs `make test` and `make dist VERSION=X.Y.Z`, then uploads the unsigned zip and `.sha256` as a workflow artifact for 7 days. A separate `publish` job uses the protected `release` environment (see Release signing). If required reviewers are configured, it waits here: open the run under **Actions → release**, choose **Review deployments**, select `release`, check the tag and commit, then **Approve and deploy**. Approve within the artifact's 7-day retention period, or rerun the build. The job rechecks the tag, signs on a fresh runner with fresh Go caches, and publishes the zip, `.sha256` and `.sig` with the tag message as notes. Candidates become pre-releases; a final is marked latest. Then `release-list.yml` uploads the updater's release list (`releases.json`) to the latest release. It runs again by itself when you edit or delete a release on GitHub, and can also be started by hand (Actions → release-list → Run workflow).
- Started by hand (Actions → release → Run workflow), `release.yml` only builds an **unsigned** workflow artifact for 7 days, even when dispatched against a tag. It skips the signing/publishing job and does not request environment approval.
- Nothing in the repository holds the version (the changelog's headings only record it): `make` reads it from the tag (`git describe`: `0.2.0`, `0.2.0-3-gabc1234` after it, `-dirty` with changes; `0.0.0-dev` without tags) or takes `VERSION=`. It goes into the binary (`internal/app.Version`, shown by `-version` and the About box) and the bundle's `Info.plist`; `build/darwin/Info.plist` is the template.
- The zip is ad-hoc signed (`codesign -s -`), not notarized (needs a paid Apple developer account). See the [manual](Manual.md#installing) for what users do on first launch.

### Release signing

The updater installs only zips signed with the release key (see [Architecture.md](Architecture.md#updates)). For a new installation, generate the key once, before the first release that ships the updater:

```sh
go run ./internal/update/cmd/releasesign -keygen
```

- The private key goes into the **`release` environment's** secret `KUBEWING_SIGNING_KEY`, using the setup below. Keep a copy offline, e.g. in a password manager: nothing else can sign releases the installed apps accept.
- The public key goes into `build/release-key.pub` (one line), committed. `make` builds it into the binary. A build without the file checks for updates but can't install them.
- The workflow refuses to publish without the secret and the committed public key. The signer checks they match; local `make sign` uses the same signer.
- Rotating: the apps out there only trust the key they were built with. Ship the new public key in a release still signed with the old key, and switch the secret only after that.

#### GitHub setup for a solo maintainer

These are repository settings; committing the workflow does not configure them. GitHub makes **required reviewers** available for public repositories and private repositories on eligible Enterprise plans. Private repositories on Free/Pro/Team cannot use this manual approval gate ([GitHub documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments#required-reviewers)). Environment secrets and deployment tag restrictions for private repositories require Pro, Team or Enterprise. With tag restrictions but no required reviewer, eligible tag pushes proceed to signing automatically.

1. In **Settings → Environments**, create `release`. Under **Deployment branches and tags**, select **Selected branches and tags** and add a rule of type **Tag** with pattern `v*`. Leave the branch allowlist empty.
2. Where available, enable **Required reviewers** and select your own GitHub account (`dguendisch`). Leave **Prevent self-review** unchecked so you can approve runs you initiate. Disable **Allow administrators to bypass configured protection rules**; you can still give normal reviewer approval. If Required reviewers is unavailable, this configuration has no manual approval gate.
3. Under that environment's **Environment secrets**, add `KUBEWING_SIGNING_KEY` using the **existing** private key from your offline copy. When migrating, keep `build/release-key.pub` unchanged and do not generate a replacement key: installed apps trust the current key. GitHub cannot show or export an existing secret's value. If you have lost the offline copy, recover it before migrating.
4. In **Settings → Secrets and variables → Actions → Repository secrets**, delete the repository-level `KUBEWING_SIGNING_KEY` after saving it in the environment. A copy left at repository scope would still let branch workflows obtain the key without using the environment.
5. In **Settings → Rules → Rulesets → New tag ruleset**, create an **Active** ruleset targeting `v*`. Enable **Restrict creations**, **Restrict updates** and **Restrict deletions**. Add only **Repository admin** to the bypass list with **Always allow**, so you can push release tags as the solo administrator; do not grant write-role, app or automation bypasses. This also lets you remove a mistaken tag. GitHub administers this bypass by role, so keep that role restricted to the release maintainer.
6. Push the workflow changes to `main` before creating the next release tag. A manual workflow run should produce only the unsigned artifact and skip `publish` and `list`. For the next intended release, push the tag normally and, if required reviewers were configured, approve the waiting `publish` job after checking its tag and commit. Confirm the published release has the zip, `.sha256` and `.sig`.

Tag checks inside a workflow cannot protect against a writer who changes that workflow on their own ref. The environment's tag allowlist, the tag ruleset, removal of the repository secret and (where supported) required review provide the controls outside that ref. Approval still means trusting the reviewed release commit and its build inputs; it does not inspect the resulting binary.

### Trying the updater

`make try-update` starts the app with a fake release list, so you don't need to publish releases to see the update UI. The app poses as 0.1.0 and reads `testdata/releases.json`; `CURRENT=` and `RELEASES=` change either. It runs as a kubewing of its own (`-new-process`), beside an installed one. The automatic check runs 10 s after the start, and **kubewing → Check for Updates…** works too. Update goes through the dialog's confirmation and a pretend download, verify and install, then fails with "simulated", leaving everything untouched. The skipped version and last check are kept in memory only, so `update.json` stays as it was. To see candidates offered, set `update.prereleases: true` in the config.

The flags behind it are `-releases <file>` and `-releases-current <version>`. The headless backend (`make headless`, E2E) takes them too, but checks only on request (`__kw.dispatch("update.check")` in the browser console) and offers "download…" only. To try a real install: build the app with an older `VERSION=` (and the release key), copy it to a folder you own, and start it from there.

## Docs

- [README.md](README.md): what kubewing is and its highlights, nothing exhaustive.
- [Manual.md](Manual.md): every user-facing feature. A finished feature is documented here.
- [Architecture.md](Architecture.md): design, decisions, internals.
- [Plan.md](Plan.md): only what's not done yet. A finished item leaves it (into the manual).
