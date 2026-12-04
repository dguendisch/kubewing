#!/bin/bash
# Playwright's backends: stage fixtures, never repair them in application code.
# One backend per worker ($1, default 1), each with its own fixtures, on port 7777+i.
set -eu
cd "$(dirname "$0")/../.."

workers=${1:-1}
umask 077
tmp=$(mktemp -d "${TMPDIR:-/tmp}/kubewing-e2e.XXXXXX")
pids=
cleanup() {
  for pid in $pids; do kill "$pid" 2>/dev/null || true; done
  for pid in $pids; do wait "$pid" 2>/dev/null || true; done
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Make supplies the repo-local Go caches. Build first so the tracked process
# is the backend itself, not go run (which can leave its executable behind).
export GOPROXY=off GOFLAGS=-mod=mod
go build -o "$tmp/backend" .

for ((i = 0; i < workers; i++)); do
  dir="$tmp/$i"
  port=$((7777 + i))
  mkdir "$dir" "$dir/garden" "$dir/garden/sessions" "$dir/state"
  # a copy: kubewing writes favorites.yaml into its config directory
  cp -R testdata/config "$dir/config"
  cp testdata/garden/gardenctl-v2.yaml "$dir/garden/"
  for target in testdata/garden/sessions/*/target.yaml; do
    [ -f "$target" ] || continue
    session=$(basename "$(dirname "$target")")
    mkdir "$dir/garden/sessions/$session"
    cp -p "$target" "$dir/garden/sessions/$session/target.yaml"
    chmod 600 "$dir/garden/sessions/$session/target.yaml"
  done
  : > "$dir/kubeconfig"
  # TMPDIR: includes headless shells' separate temporary tree in the launcher's cleanup
  TMPDIR="$dir" KUBECONFIG="$dir/kubeconfig" "$tmp/backend" -headless "127.0.0.1:$port" \
    -tapes testdata/tapes -catalog testdata/catalog.yaml \
    -config "$dir/config" -garden "$dir/garden" \
    -releases testdata/releases.json -releases-current 0.1.0 -state "$dir/state" &
  pid=$!
  pids="$pids $pid"
  # Playwright polls only the last backend: wait for each earlier one here
  if ((i < workers - 1)); then
    until curl -sf "http://127.0.0.1:$port/healthz" >/dev/null; do
      kill -0 "$pid" 2>/dev/null || exit 1
      sleep 0.1
    done
  fi
done
wait
