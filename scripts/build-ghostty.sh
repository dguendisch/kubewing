#!/usr/bin/env bash
# Rebuild the checked-in terminal WASM; normal app builds don't need Zig.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
vendor="$root/frontend/src/term/vendor"
cache="$root/.cache/ghostty-vt"
mkdir -p "$cache"

if [[ $(zig version) != 0.15.2 ]]; then
    echo "Rebuilding the terminal WASM requires Zig 0.15.2." >&2
    exit 1
fi

# The npm 0.4.0 release and its Ghostty submodule, respectively.
web=9e4e126d89ac3537d2b2ebec075849851566de9f
core=5714ed07a1012573261b7b7e3ed2add9c1504496
fetch() {
    local repo=$1 revision=$2 checksum=$3 archive="$cache/$2.tar.gz"
    if [[ ! -f "$archive" ]]; then
        curl -fLsS --retry 3 "https://codeload.github.com/$repo/tar.gz/$revision" -o "$archive.download"
        mv "$archive.download" "$archive"
    fi
    printf '%s  %s\n' "$checksum" "$archive" | shasum -a 256 --check
}
fetch coder/ghostty-web "$web" d2cedff4d77581b39703d0955bcce3b8607c266e85962ad8ce0bc14385008b8b
fetch ghostty-org/ghostty "$core" 55cee28558945de6e984bc183cd51f28eefdbf805544da2e70d4635476178790

work=$(mktemp -d "$cache/build.XXXXXX")
trap 'rm -rf "$work"' EXIT
# Zig 0.15's host build runner needs an SDK with generic arm64 stubs. Allow
# choosing an installed older SDK without changing the system Xcode selection.
if [[ -n ${GHOSTTY_MACOS_SDK:-} ]]; then
    mkdir "$work/tools"
    cat > "$work/tools/xcrun" <<'SH'
#!/usr/bin/env bash
if [[ "$*" == '--sdk macosx --show-sdk-path' ]]; then
    printf '%s\n' "$GHOSTTY_MACOS_SDK"
else
    exec /usr/bin/xcrun "$@"
fi
SH
    chmod +x "$work/tools/xcrun"
    export PATH="$work/tools:$PATH"
fi
tar -xzf "$cache/$web.tar.gz" -C "$work"
tar -xzf "$cache/$core.tar.gz" -C "$work"
cd "$work/ghostty-$core"
patch --batch -p1 -i "$work/ghostty-web-$web/patches/ghostty-wasm-api.patch"
patch --batch -p1 -i "$vendor/scrollback-wrap.patch"
patch --batch -p1 -i "$vendor/grapheme-wrap.patch"
zig build lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall --global-cache-dir "$root/.cache/zig"
install -m 644 zig-out/bin/ghostty-vt.wasm "$vendor/ghostty-vt.wasm"
shasum -a 256 "$vendor/ghostty-vt.wasm"
