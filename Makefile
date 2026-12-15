# All toolchain caches live in .cache/ inside the repo (see .cache/env.sh).
# Go modules: `make deps` downloads them (needs network; may need to run
# outside a sandbox because some modules ship .vscode/ folders).
SHELL := /bin/bash
ROOT  := $(CURDIR)
export GOPATH     := $(ROOT)/.cache/gopath
export GOMODCACHE := $(ROOT)/.cache/gopath/pkg/mod
export GOCACHE    := $(ROOT)/.cache/gobuild
export GOBIN      := $(ROOT)/.cache/bin
export GOFLAGS    := -modcacherw
export npm_config_cache := $(ROOT)/.cache/npm
export PLAYWRIGHT_BROWSERS_PATH := $(ROOT)/.cache/ms-playwright
# The oldest macOS kubewing runs on: Go's runtime needs 13 (and builds for it). Without this, cgo
# links for wails' 10.13 (11.0 on arm64) and builds our Objective-C for the SDK's own version, and ld
# warns about both. Keep it in step with LSMinimumSystemVersion in build/darwin/Info.plist.
MACOS_MIN := 13.0
export CGO_CFLAGS  := -O2 -g -mmacosx-version-min=$(MACOS_MIN)
export CGO_LDFLAGS := -O2 -g -mmacosx-version-min=$(MACOS_MIN)
NPM_BIN := frontend/node_modules/.bin

# The release tag is the only place the version lives (see scripts/release.sh): v0.2.0 → 0.2.0,
# commits after it 0.2.0-3-gabc1234, uncommitted changes -dirty. CI passes VERSION= from the tag.
VERSION ?= $(shell git describe --tags --match 'v[0-9]*' --dirty 2>/dev/null | sed 's/^v//')
ifeq ($(VERSION),)
VERSION := 0.0.0-dev
endif
# Info.plist's CFBundleShortVersionString takes numbers only: 0.2.0-rc.1 → 0.2.0
SHORT_VERSION := $(shell echo '$(VERSION)' | sed -E 's/^([0-9]+\.[0-9]+\.[0-9]+).*/\1/')
# The release signing key's public half (build/release-key.pub, see Development.md): without it a build
# checks for updates but can't install them.
RELEASE_KEY := $(shell cat build/release-key.pub 2>/dev/null)
LDFLAGS := -X github.com/dguendisch/kubewing/internal/app.Version=$(VERSION) -X github.com/dguendisch/kubewing/internal/update.PublicKey=$(RELEASE_KEY)
DIST := bin/kubewing-$(VERSION)-macos-arm64.zip

.PHONY: deps outdated update frontend build app dist sign release icon run try-update headless test test-go test-fe e2e golden-update lint

# `go mod download`, not `download all`: that adds go.sum lines for every module in the graph, also
# those no build of kubewing loads (wails' own CLI tooling), which `go mod tidy` then removes again.
deps:
	go mod download
	cd frontend && npm install
	cd frontend && ./node_modules/.bin/playwright install chromium

# The monthly dependency routine (Development.md, Dependencies; scripts/deps.sh). Both need network.
# outdated only reports (modules, toolchains, actions, vulnerabilities); update takes the safe part
# (minors and patches, k8s.io within its minor, wails held, npm releases older than AGE=7 days) and tests it.
outdated:
	AGE='$(AGE)' scripts/deps.sh outdated

update:
	AGE='$(AGE)' scripts/deps.sh update

frontend:
	cd frontend && ./node_modules/.bin/tsc -b && ./node_modules/.bin/vite build --mode production

build: frontend
	go build -trimpath -ldflags '$(LDFLAGS)' -o bin/kubewing .

# macOS shows a bare binary as a generic "exec" in the Dock; a minimal bundle gives it the real icon.
# Exec'ing the bundled binary (not `open`) keeps stdout/stderr and flags in this terminal.
# The binary goes in as a fresh file, not an overwrite: the kernel caches a binary's signature
# per vnode, and a changed binary under the old one is killed at launch (SIGKILL, Code Signature Invalid).
APP := bin/kubewing.app
app: build
	mkdir -p $(APP)/Contents/MacOS $(APP)/Contents/Resources
	cp build/darwin/Info.plist $(APP)/Contents/
	plutil -replace CFBundleShortVersionString -string '$(SHORT_VERSION)' $(APP)/Contents/Info.plist
	plutil -replace CFBundleVersion -string '$(VERSION)' $(APP)/Contents/Info.plist
	cp build/darwin/icons.icns $(APP)/Contents/Resources/
	rm -f $(APP)/Contents/MacOS/kubewing
	cp bin/kubewing $(APP)/Contents/MacOS/

# The downloadable release asset (built by .github/workflows/release.yml). Not notarized: no paid Apple
# account. An ad-hoc signature over the whole bundle (not just the binary, which the linker signs) keeps
# a download from being "damaged"; ditto, not zip, keeps the bundle's metadata intact.
dist: app
	codesign --force --deep --sign - $(APP)
	codesign --verify --deep --strict $(APP)
	rm -f $(DIST) $(DIST).sha256
	ditto -c -k --keepParent $(APP) $(DIST)
	cd bin && shasum -a 256 $(notdir $(DIST)) > $(notdir $(DIST)).sha256
	@echo "built $(DIST)"

# Signs the release zip for the updater ($(DIST).sig); the key is the KUBEWING_SIGNING_KEY secret.
sign:
	go run ./internal/update/cmd/releasesign $(DIST)

# Tags the next release locally (notes from Changelog.md; a final commits its stamped changelog first);
# pushing is yours, and the tag's push makes the GitHub release.
# BUMP=patch|minor|major, RC=1 for a release candidate, DRY=1 to only show, SKIP_TESTS=1.
release:
	BUMP='$(BUMP)' RC='$(RC)' DRY='$(DRY)' SKIP_TESTS='$(SKIP_TESTS)' scripts/release.sh

run: app
	./$(APP)/Contents/MacOS/kubewing -wait

# The update UI without publishing releases: a fake release list (RELEASES), posing as version CURRENT,
# installs only pretended. A kubewing of its own, beside an installed one.
RELEASES ?= testdata/releases.json
CURRENT  ?= 0.1.0
try-update: app
	./$(APP)/Contents/MacOS/kubewing -wait -new-process -releases $(RELEASES) -releases-current $(CURRENT)

# Headless backend for browser dev / E2E: replays testdata/tapes (or uses kubeconfig without TAPES=).
TAPES ?= testdata/tapes
headless:
	go run . -headless 127.0.0.1:7777 $(if $(TAPES),-tapes $(TAPES) -catalog testdata/catalog.yaml)

test: lint test-go test-fe

test-go:
	go vet ./...
	go test -race ./internal/... -skip 'TestBridgeBudgetUnderEventStorm'
	go test ./internal/bridge -run 'TestBridgeBudgetUnderEventStorm'

test-fe:
	cd frontend && ./node_modules/.bin/tsc -b && ./node_modules/.bin/vitest run

# Chromium needs Mach ports, so this cannot run inside the macOS sandbox.
# A targeted rerun: GREP= (a regex on test titles), FAILED=1 (only the last run's failures),
# ARGS= (anything else for `playwright test`, e.g. ARGS=e2e/app.spec.ts:123 or ARGS=--headed).
# GREP goes through the environment, so quotes and spaces in it need no escaping.
export E2E_GREP := $(GREP)
# WORKERS=n: n parallel workers (default 2), each with its own backend and Vite server
export E2E_WORKERS := $(WORKERS)
e2e:
	cd frontend && ./node_modules/.bin/playwright test $(if $(GREP),--grep "$$E2E_GREP") $(if $(FAILED),--last-failed --pass-with-no-tests) $(ARGS)

# Goldens are the spec: regenerate deliberately and review the diff on its own.
golden-update:
	go test ./internal/view -run TestGolden -update
	git diff --stat -- internal/view/testdata

lint:
	@test -z "$$(gofmt -l main.go internal)" || (gofmt -l main.go internal; exit 1)
	cd frontend && node scripts/lint-tokens.mjs

# build/appicon.png (1024x1024, transparent margin per the macOS icon grid) is the source;
# the favicon and .icns derived from it are committed, so builds need only the PNG.
# iconutil needs the system temp dir, so this cannot run inside the macOS sandbox.
icon:
	sips -z 64 64 build/appicon.png --out frontend/public/favicon.png >/dev/null
	rm -rf bin/icons.iconset && mkdir -p bin/icons.iconset
	for s in 16 32 128 256 512; do \
	  sips -z $$s $$s build/appicon.png --out bin/icons.iconset/icon_$${s}x$${s}.png >/dev/null; \
	  sips -z $$((s*2)) $$((s*2)) build/appicon.png --out bin/icons.iconset/icon_$${s}x$${s}@2x.png >/dev/null; \
	done
	iconutil -c icns bin/icons.iconset -o build/darwin/icons.icns
	rm -rf bin/icons.iconset
