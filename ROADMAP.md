# Roadmap

## Current

- Keep `package.json`, the newest `CHANGELOG.md` release heading, and the `README.md` install pin
  in step. `main` carries `0.1.13`, and `npm test` fails when either document disagrees with it.
- Windows package locks stay deferred instead of failed: an active Pi/`pi-intercom` runtime skips
  the extension step, and `EBUSY` (`-4082`, `4294963214`) turns either step into a `deferred`
  notice telling the user to close all Pi runtimes and rerun it from a shell.
- Bounded Multica maintenance: imported local issues plus small maintenance pull requests, each
  verified with `npm run ci` on `ubuntu-latest` and `windows-latest`.
- Verify startup behavior on macOS. Windows is covered by the `windows-latest` CI job and the
  real-host smoke recorded in `docs/verification/pi-sdk-smoke.json`.

## Shipped

- `pi-auto-update` is published to npm; `0.1.0` was the first release. Later versions go out
  only through the owner-run **Auto Release** flow, so npm `latest` can lag `main`.
- Windows installation and startup behavior verified against a real Pi host with Pi SDK 1.7.0.

## Later

- Optional update frequency controls if daily startup checks become too slow.
- Better per-package failure summaries when Pi exposes structured update results.
