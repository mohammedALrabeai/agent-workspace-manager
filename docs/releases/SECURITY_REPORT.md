# Security report — 1.0.0-rc.1

Date: 2026-12-03 · Scope: the extension sources at the release-candidate commit, its package and its
repository. This is an internal engineering report. **No external, independent audit has been performed.**

## Summary

| Area                                                       | Result                                                                             |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Critical security criteria (`RELEASE_CRITERIA.md`, Gate 2) | Met by automated tests on macOS; Restricted Mode also needs the manual check MV-11 |
| Adversarial reviews                                        | Two rounds; every confirmed finding fixed with regression tests (below)            |
| Dependencies                                               | Zero runtime dependencies; `npm audit --audit-level=high`: 0 findings              |
| Secrets in the repository and in the package               | None found by the scanner (repository) and the VSIX verifier (package)             |
| Open                                                       | External audit; real-account validation; Windows and Linux hosts                   |

## What the product does not do, and how that is enforced

| Guarantee                                                                          | Enforcement                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No network code, no telemetry                                                      | `tests/security/policy/product-invariants.security.test.ts` scans the product sources for network modules and globals, telemetry APIs, `openExternal` and Settings Sync registration; `package.json` has no `dependencies`                                              |
| No credential handling                                                             | Same test: credential file names only in the denylist (`src/shared/sensitive-files.ts`), no keychain or secret-storage access, no read of `.claude.json`; backup and import exclude sensitive files (`tests/security/backup-recovery/sensitive-files.security.test.ts`) |
| No sign-out, no token set-up, no headless prompts                                  | Same test: no `logout`, `setup-token`, `-p`/`--print` argument is ever built; `tests/security/claude-cli/launch-args.security.test.ts`                                                                                                                                  |
| No automatic switching on usage limits                                             | Same test: no usage-limit or rate-limit detection exists; accounts change only through explicit commands                                                                                                                                                                |
| No shell execution                                                                 | ESLint bans `exec`, `execSync` and `shell: true`; processes start only in `src/infrastructure/process` with argument arrays; `tests/security/process/**`                                                                                                                |
| No silent deletion                                                                 | ESLint bans raw `rm`; removal only through the owned-roots helper; undo and restore move to the quarantine; `tests/security/fs/remove-owned.security.test.ts`                                                                                                           |
| No modification of Claude Code, the official extension, or the process environment | Invariant test (no `process.env` write, no write below the official extension); the official extension is only detected                                                                                                                                                 |
| Untrusted workspaces cannot act                                                    | Central trust gate per command (`src/ui/commands/guards.ts`) plus assertions in services; all 15 settings are machine-scoped and restricted; workspace content never selects a program or builds a command                                                              |

## Threat model

`docs/security/THREAT_MODEL.md` lists threats T01–T23 with their mitigations and tests. For this report
each mitigation was checked against the code. One change resulted:

- **T19 (test API abused by another extension):** the internal test API was returned whenever the
  environment variable `AWM_TEST_MODE=1` was set for the VS Code process. It is now returned only when
  VS Code itself runs the extension in its test harness (`ExtensionMode.Test`) **and** the variable is set.
  An installed extension never returns it (`tests/unit/composition/activation.test.ts`).

## Adversarial review 1 — file system, process and platform packages

Fixed before the release candidate: 2 high-severity findings (a phantom lock after a concurrent stale-lock
takeover; a process start failure under file-descriptor exhaustion that was not reported) and 9 medium or
low findings. Integrator fixes in the same round: a symlink escape in backup restore (directories created
through a link that replaced a recorded parent), retention deleting backups still needed by interrupted
operations, and failed journals that could not be resolved.

## Adversarial review 2 — data safety of storage, backup, recovery and session import

Nine findings; six were reproduced with throwaway tests before any fix. All are fixed, each with
regression tests that fail on the previous code.

| ID  | Severity        | Defect                                                                                                                                                                                                                         | Fix                                                                                                                                                                                                                                                                                                                     |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | High            | If VS Code closed while a conversation was being copied into another account, "Roll Back" reported success and left a truncated conversation under its real name in the target account; it could not be removed or re-imported | A step is journaled as "started" before it runs; recovery undoes an interrupted step with an identity check and ends "failed" when it cannot prove what it would remove. Copies are written under a temporary name and published without replacing, so a crash never leaves a partial conversation under its final name |
| F2  | Medium          | The "restricted conversation" check looked only at the first and last 64 KiB of a transcript                                                                                                                                   | An import scans the whole transcript once and fails closed on a restricted marker anywhere, on a read error and on an unparsable ownership record                                                                                                                                                                       |
| F3  | Medium          | The user's consent was not bound to the content: a conversation that changed after the confirmation was imported anyway                                                                                                        | The plan records size, modification time and SHA-256; the import refuses with AWM-SES-008 when they differ, and the bytes that are hashed are the bytes that are copied                                                                                                                                                 |
| F4  | Medium          | With an account folder on another volume, a failed copy could leave a partial file while the journal said "rolled back"                                                                                                        | Copy imports to such targets are blocked at planning time (continuing by fork stays available); a cleanup failure ends the journal "failed"                                                                                                                                                                             |
| F5  | Medium (latent) | Registry content written by a newer build under the same schema version was stripped by the next write, or made the whole file "corrupt" (moved aside, registry shown empty)                                                   | Such a file makes the store read-only; it is neither stripped nor moved. Only unparsable or otherwise damaged files are moved aside                                                                                                                                                                                     |
| F6  | Medium          | Undoing a copy quarantined whatever was at the target path, even a conversation the user had continued since                                                                                                                   | The undo verifies that the item is still the copy the step made (SHA-256 or tree digest); otherwise the journal ends "failed" and the file stays                                                                                                                                                                        |
| F7  | Low             | Restoring the registry file bypassed the registry lock and could replace a newer-version file                                                                                                                                  | The restore runs under the registry lock, is refused for a newer-version file, and stages the content so the file is never away during a copy                                                                                                                                                                           |
| F8  | Low             | Backups of failed rollbacks were not protected from retention, and failed journals were not offered again                                                                                                                      | They are protected until resolved and listed in "Recover Interrupted Operations"                                                                                                                                                                                                                                        |
| F9  | Low             | A backup folder whose marker was not written yet could be taken for abandoned by another window                                                                                                                                | A folder without a marker is abandoned only after 5 minutes and is looked at again right before removal                                                                                                                                                                                                                 |

## Residual risks (accepted, documented)

- Time-of-check to time-of-use windows in path checks: Node has no `openat`. Mitigated by private (0700)
  folders owned by the extension.
- Shell start-up files can override the terminal environment when shell integration is off (KI-07).
- Claude Code may change its file formats or its sign-in status output in any release; the compatibility
  adapter gates by version and reports untested newer versions.
- The account used by the official Claude Code panel cannot be verified from outside that extension; it
  is shown as "applied (not verified)".
- Restore and rollback trust absolute paths recorded in the extension's own manifests and journals; an
  attacker able to write those files already has the user's own file access.
- Liveness of journals, backup markers and locks is judged by process id; a reused id after a reboot can
  hide an interrupted operation for up to 24 hours.
- On Windows, the sensitive-name check of a restore does not cover trailing-dot or alternate-data-stream
  spellings. Windows has not been tested on a real host yet.

## Repository hygiene

- Secret, personal-path, bidi and control-character scan of the working tree: clean.
- The complete git history was searched before the first push for the developer's home path, e-mail
  addresses and token-shaped strings. It contains only synthetic test values (marked as such).
- Commits carry the GitHub noreply address instead of a personal e-mail address.
- The repository is private until the owner approves publication.

## Not covered

- An external penetration test or audit.
- Real Windows and Linux hosts, and a real two-volume set-up (simulated in tests).
- Behaviour with real Claude Code accounts (manual validation MV-01…MV-12).
- Restricted Mode in a real extension host: the VS Code test runner always disables Workspace Trust
  (covered by unit and security tests; manual check MV-11).
