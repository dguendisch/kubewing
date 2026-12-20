# Docs

- A finished feature is documented in `Manual.md` (in its chapter, written for users: no internal names) and its item leaves `Plan.md`, which lists only what's not done. Open follow-ups go to Plan.md's "Follow-ups of done features".
- Design decisions and internals go to `Architecture.md`; build/test changes to `Development.md`.
- `README.md` keeps only the highlights.

# Changelog

- Every significant user-facing change (a new feature, changed behavior, a fixed bug users could hit, a removal) gets a line in `Changelog.md` under `## [Unreleased]`, in `### Added`, `### Changed`, `### Fixed` or `### Removed`. Write it for users, as in `Manual.md`: one line, no internal names. Tests, refactoring, CI and tooling get none.
- It's the source of the GitHub release notes and the updater's "what's new". Never write the `## [X.Y.Z] - date` headings by hand: `make release` stamps them.

# Tests

- e2e (Playwright): run only `make e2e` from the repo root, outside the sandbox. Chromium needs Mach ports, so it can't run inside the macOS sandbox.
- Start the command with `make e2e`, with any flags after it as make variables (`make e2e GREP='…'`). A permission rule auto-approves only commands that begin that way. Don't put anything in front of it (no `cd … &&`, no env vars like `GREP=… make e2e`, no `make -C`), and don't chain or pipe it (`&&`, `;`, `| tail`). Read the output from the tool result instead.
- After a fix, rerun only what's affected instead of the whole suite: `make e2e GREP='<title regex>'`, `make e2e FAILED=1` (the last run's failures) or `make e2e ARGS=e2e/app.spec.ts:<line>`. Adding `ARGS=--list` only lists the matching tests, which also works inside the sandbox.
- Never call `npx playwright test` or `npx playwright install` directly. The browsers are already in `.cache/ms-playwright`, and only the Makefile points Playwright there (`PLAYWRIGHT_BROWSERS_PATH`). Without it, Playwright wrongly reports the browsers as missing.
- Unit tests (`npx vitest run` in `frontend/`) run fine inside the sandbox.
