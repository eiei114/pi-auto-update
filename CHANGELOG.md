# Changelog

## [Unreleased]

## [0.1.20] - 2026-12-29

### Changed

- Dependabot: chore(deps-dev): bump the npm-dependencies group across 1 directory with 2 updates (#53).

## [0.1.19] - 2026-12-16

### Fixed

- Refuse unexpected `/auto-update-now` arguments instead of starting a full update. The
  command handler discarded its argument string, so `/auto-update-now --extensions` or
  `/auto-update-now extensions`, which a user may reasonably type after reading the
  README's two-step description, silently ran both steps including the slow system-wide
  `pi update`. A non-empty trimmed argument now notifies one line —
  `auto-update-now takes no arguments; it runs pi update --extensions then pi update` —
  guarded by `ctx.hasUI`, and runs no `pi.exec` call. The argument-free path is unchanged:
  same `runUpdates`, same in-flight join notice, same failure and success notifications.

## [0.1.18] - 2026-12-13

### Fixed

- Keep the successful step's line when the other update step fails. `runUpdates`
  collected the successful step summaries and then dropped them in the failure
  branch, so a run where `pi update --extensions` printed output and `pi update`
  failed reported only the failure and the user could not tell whether the
  extensions step ran at all. The warning now lists the successful step lines
  first, then the failures, then the Windows-lock notices, in the same
  `extensions` then `Pi` order and the same `label: line` shape the completion
  notification uses. A run where every step failed keeps its previous
  notification byte for byte, the first line stays `Pi auto-update failed`, and
  the deferred/notice branches, the timeout wording, the exit handling, the skip
  reasons and the headless `ctx.hasUI` guard are unchanged.

## [0.1.17] - 2026-12-08

### Changed

- Pin the development Pi SDK to `1.8.0` and re-record `docs/verification/pi-sdk-smoke.json`
  from a real `npm run smoke:pi` run against those pins, so the committed record, the README
  verification statements and the pins in `package.json` agree again. The extension's shipped
  behaviour, `engines.node` floor and the release workflows are unchanged.

## [0.1.16] - 2026-12-07

### Changed

- `/auto-update-now` during a running update now notifies `Pi auto-update is
  already running; this request joined it.` (info, guarded by `ctx.hasUI`)
  instead of joining silently. The joined request still waits for the single
  in-flight run, the run's own completion or failure notification stands
  unchanged, and a rejecting run surfaces its error to the joined caller. The
  startup path, its skip reasons, the timeout and the Windows lock detection
  are unchanged.

## [0.1.15] - 2026-12-05

### Changed

- `package.json` now declares `engines.node >=22.19.0`, the Node floor the README
  already states, so npm can warn at install time on an older Node instead of the
  extension failing later. `tests/readme-pin.test.mjs` fails when the README floor
  and the manifest floor disagree.

## [0.1.14] - 2026-12-05

### Changed

- A step that Pi kills at its own timeout now names the limit: the failure line
  reads `<label>: terminated after 15 minutes; run pi <args> from a shell to see
  where it stops`, with the number derived from `UPDATE_TIMEOUT_MS` instead of a
  hard-coded value. Nonzero-exit wording, the Windows-lock notices and the
  success/notice/failure ordering are unchanged.

## [0.1.13] - 2026-12-04

### Added

- Test the environment switches that must not skip: every non-skipping `PI_OFFLINE` and
  `PI_AUTO_UPDATE` value still runs both update steps, and uppercase `TRUE`/`YES`/`FALSE`/`NO`
  skip through the case-insensitive patterns. `PI_AUTO_UPDATE=off` runs updates, because the
  shipped pattern is `/^(0|false|no)$/i`.
- Fail the test suite when the committed smoke report drifts from the `package.json` SDK pins,
  and re-record `docs/verification/pi-sdk-smoke.json` from a real win32 Pi host against the
  1.7.0 pins so the report names the head it actually covered.
- Fail the test suite when the newest released `CHANGELOG.md` heading disagrees with
  `package.json.version`, so a version bump cannot ship without a changelog section.

### Fixed

- Defer the `pi update` step when Windows package files are locked. `EBUSY`
  (`-4082` or `4294963214`) now reports a `Pi: deferred` notice telling the
  user to close all Pi runtimes and run `pi update` from a shell, instead of a
  generic `Pi: exit ...` failure. Notices still render after successful step
  summaries and are appended to failures, the extensions notice text is
  unchanged, and non-Windows behaviour is unchanged.
- Classify `-4082` only as the libuv error-code token, so a path segment such
  as `dev-4082\` in an unrelated update failure is reported as `exit ...`
  instead of being mistaken for a Windows package lock.

## [0.1.12] - 2026-12-03

### Changed

- The completion notification now reports the last output line of each
  successful update step (`extensions` first, then `Pi`), reusing the existing
  300-character diagnostic cap. Runs where neither step prints anything keep
  the previous fixed completion sentence, and failure/deferred wording is
  unchanged.

## [0.1.11] - 2026-11-15

### Changed

- Sync the README install pin example and Release section with the current
  package version and `docs/release.md` flow, and list `scripts/` and `tests/`
  in the package contents table. `tests/readme-pin.test.mjs` keeps the pin
  example aligned with `package.json`. The Release step now also tells maintainers
  to update the README install pin in the same pull request, because `npm test`
  compares it against `package.json.version`.

## [0.1.10] - 2026-11-07

### Changed

- Pin the development Pi SDK to 1.5.0 and verify the extension against the actual Pi host.

## [0.1.9] - 2026-11-07

### Fixed

- Read Pi SDK smoke-test expectations from the pinned manifest so SDK upgrades do not fail on stale version literals.

## [0.1.8] - 2026-10-16

### Changed

- Pin the development Pi SDK to 1.2.0 and verify the extension against the actual Pi host.

## [0.1.7] - 2026-10-12

### Changed

- Pin the Pi SDK 1.1.0 development toolchain and add an actual Pi RPC compatibility smoke.
- Require an explicit workflow dispatch before starting the release flow.

## 0.1.5 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

All notable changes to this project are documented here.

## [0.1.6] - 2026-09-30

### Changed

- Update `@earendil-works/pi-*` dependencies to `0.99.1`.

## [0.1.4] - 2026-08-24

### Added

- Add an installed-package startup smoke test that packs the npm package, installs it into an isolated Pi agent directory, loads it through Pi's package resource loader, and verifies offline startup does not invoke update commands.

### Changed

- Document the installed-package smoke verification command for development handoff.

## [0.1.3] - 2026-08-13

### Fixed

- Defer Windows extension updates while an active Pi/intercom runtime may hold package files open.
- Treat known Windows package-lock errors (`EBUSY`, `-4082`, and `4294963214`) as deferred updates and continue checking Pi itself.

## [0.1.2] - 2026-08-13

### Fixed

- Invoke the Windows `pi.cmd` shim through `cmd.exe` so startup and manual updates work with npm and pnpm installations.
- Fix the publish guard's workflow path handling on Windows.

## [0.1.1] - 2026-08-11

### Changed

- Align the README with the current Pi extension template, including the standard badge set, install paths, quick start, package contents, docs, security, and project links.
- Include `docs/` in the published package so README release links remain available from npm.

## [0.1.0] - 2026-08-11

### Added

- Run `pi update --extensions` and then `pi update` at Pi process startup.
- Skip automatic updates in offline mode or when `PI_AUTO_UPDATE=0`.
- Add `/auto-update-now` for manual update checks.
- Report progress and non-fatal failures in the Pi UI.
