#!/usr/bin/env bash
# Run in the checkout being released. Use full refs so tags named origin/main
# or main cannot stand in for the remote branch. No signing key is needed here.
set -euo pipefail

tag=${1:?usage: check-release-tag.sh vX.Y.Z[-rc.N]}
die() { echo "::error::$*" >&2; exit 1; }

[[ $tag =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$ ]] ||
    die "invalid release tag: $tag"

# checkout may leave a lightweight tag. Fetch the annotation and main explicitly,
# also catching a tag moved while the build or environment approval was pending.
git fetch --force origin \
    "refs/tags/$tag:refs/tags/$tag" \
    'refs/heads/main:refs/remotes/origin/main'
[[ $(git cat-file -t "refs/tags/$tag") == tag ]] ||
    die "$tag isn't an annotated tag (use make release)"
[[ $(git rev-parse "refs/tags/$tag^{commit}") == $(git rev-parse HEAD) ]] ||
    die "$tag no longer points at the commit being released"
git merge-base --is-ancestor "refs/tags/$tag^{commit}" refs/remotes/origin/main ||
    die "$tag isn't on main"
