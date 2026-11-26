# Terminal WASM

The checked-in `ghostty-vt.wasm` is Ghostty Web **0.4.0**'s native module with
`scrollback-wrap.patch` and `grapheme-wrap.patch` applied. Its JS, renderer, input and fit components still
come from the pinned npm package. Ordinary app builds need no Zig or downloads.
The notices in [ghostty-LICENSES.txt](../../../public/ghostty-LICENSES.txt) ship
with the frontend, including native dependencies.

The patch extends `ghostty_terminal_is_row_wrapped` to accept negative row indices:
`-1` is the newest history row, `-historyLength` the oldest. Nonnegative indices
still address the active screen. Out-of-range indices return false. The flag
means **continues the previous row**, contrary to the 0.4 TypeScript declaration's
"wraps to the next line" comment. `readRow` queries the next row and exposes the
forward-wrap flag that search and copy need, including at the history/screen
boundary. It preserves spaces at soft wraps and skips wide-character spacers.

The second patch fixes attaching a combining character when a wrap is pending:
the cursor still points at the last printed cell, so attaching to the previous
column corrupts a character such as `é` at the right margin. The patch also
handles a wide character's trailing spacer through the existing native logic.

Rebuild from the repository root with Zig **0.15.2** installed:

```sh
bash scripts/build-ghostty.sh
make test-fe
make e2e GREP='Ghostty|terminal|shell|^logs'
```

The script downloads checksum-verified source archives into `.cache/`, applies
the upstream WASM API patch and then our two small fixes, and builds with
`-Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall`. Zig verifies its pinned
dependency hashes. Source revisions:

- Ghostty Web: `9e4e126d89ac3537d2b2ebec075849851566de9f` (npm 0.4.0).
- Ghostty: `5714ed07a1012573261b7b7e3ed2add9c1504496` (that release's submodule).

The shipped module's SHA-256 is
`521ffb4aee1cced9e977564f87a40a4490c7cd4b8b72d65e0dc834c879233587`.

If a recent macOS SDK only supplies arm64e stubs, Zig 0.15 cannot link its host
build runner. Select an installed SDK with generic arm64 stubs for this build:

```sh
GHOSTTY_MACOS_SDK=/Library/Developer/CommandLineTools/SDKs/MacOSX13.1.sdk bash scripts/build-ghostty.sh
```

This only changes SDK discovery for the build; it leaves the system Xcode
selection alone. The output is still platform-independent WASM.

On an upstream upgrade, check wrap direction and history addressing before
dropping these patches. Keep the regression tests against the shipped WASM; they
cover reflow, hard line breaks, spaces, Unicode and the history boundary.
