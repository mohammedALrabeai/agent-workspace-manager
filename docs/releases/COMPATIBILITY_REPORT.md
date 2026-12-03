# Compatibility report — 1.0.0-rc.1

Date: 2026-12-03. "Tested" means executed by us and observed; "CI" names the GitHub Actions run.

## Platforms

| Platform                                      | Unit, integration, security, compatibility | End-to-end in a real VS Code               | Packaging                               |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------ | --------------------------------------- |
| macOS arm64 (development machine, macOS 26.5) | 4693 passed, 7 skipped                     | 22 passed on VS Code 1.149.0, 22 on 1.94.0 | built, verified, installed, uninstalled |
| macOS arm64 (CI `macos-latest`)               | 4693 passed, 7 skipped                     | 22 + 22 passed                             | —                                       |
| Linux (CI `ubuntu-latest`, under xvfb)        | 4691 passed, 9 skipped                     | 22 + 22 passed                             | built and verified                      |
| Windows (CI `windows-latest`)                 | 4615 passed, **85 skipped**                | 22 + 22 passed                             | —                                       |
| macOS Intel                                   | not tested                                 | not tested                                 | —                                       |

CI runs: 47109656783 (commit `ac1daf3`) and 47111622087 (release commit `ff97d59`), both green on all
three platforms with the totals above. The numbers of the final commit of the
release candidate are in `docs/progress/TEST_REPORT.md`.

### What the Windows result means, and what it does not

- The first CI run on Windows failed with 63 tests in 16 files. Every one was analysed: **none was a
  defect a Windows user would have met.** 57 were tests that were not portable (POSIX paths or POSIX
  assumptions in fixtures) and 6 were properties of the Windows environment (variables libuv always
  passes to a child process, 8.3 short path names of the temp folder, a just-ended process still holding
  its working folder). The tests were corrected, none was deleted or weakened, and no test was skipped to
  get a green run.
- Two small product changes came out of it, both without effect on real runs: path containment in the
  file-system layer always uses the host's separators, and the command layer takes its path syntax from
  the injected platform instead of the host module.
- **85 tests do not run on Windows.** They were written for POSIX behaviour (permission bits, symbolic
  links without elevation, POSIX path fixtures) and are guarded with `skipIf`. The guards were not
  audited one by one: some of them may hide behaviour that has a Windows counterpart worth testing.
- **Two issues were found by reading the code** during this work and are open
  (`docs/progress/KNOWN_ISSUES.md`): EI-13 — file identities are compared as JavaScript numbers, but NTFS
  file ids can exceed 2^53, so two different entries could in rare cases be taken for the same one in a
  no-replace check; EI-14 — a strict child environment on Windows still carries a handful of system
  variables that libuv adds.
- An npm-installed `claude.cmd` whose path contains `( ) & % ! ^` (for example under
  `C:\Program Files (x86)\…`) is refused on purpose (AWM-CMP-007), because `cmd.exe` cannot be given
  such a path safely. `claude.exe` is not affected.
- **Nothing was tried by hand on Windows or Linux**, and nothing with a real Claude Code installation
  there: credentials storage, junctions, long paths, OneDrive folders and right-to-left paths are covered
  by simulated tests only. Manual validation MV-12 is open.

## VS Code

| Version                                                          | Result                                                           |
| ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| 1.94.0 (minimum, `engines.vscode ^1.94.0`)                       | end-to-end suite passes on macOS, Windows and Linux              |
| 1.149.0 (stable at test time)                                    | end-to-end suite passes on macOS, Windows and Linux              |
| Remote SSH, WSL, dev containers, Codespaces, VS Code for the Web | not supported in this version; detected, explained, limited mode |
| Cursor, Windsurf, VSCodium and other forks                       | not tested, not claimed                                          |

## Claude Code

| Item                                             | State                                                                                                                                                                                                                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supported range for sign-in checks               | 2.1.317 … 2.1.334 (newer versions are allowed and flagged "untested")                                                                                                                                                                                           |
| How it was tested                                | A fake CLI that reproduces the documented output formats and variants (`tests/fixtures/fake-claude`, `tests/compatibility/claude-cli/**`); the real CLI was only probed with `--version`, `--help` and `auth status` in empty temporary folders during research |
| Official Claude Code extension                   | Detected read-only; panel account needs version 2.1.284 or newer; never installed in test instances                                                                                                                                                             |
| `--resume <path> --fork-session` minimum version | assumed 2.1.317 from the changelog; needs MV-06                                                                                                                                                                                                                 |
| Real accounts                                    | not tested (MV-01 … MV-12)                                                                                                                                                                                                                                      |

Version gates and platform specifics: `docs/specifications/COMPATIBILITY_MATRIX.md`.

## Languages

English and Arabic: 104 manifest strings and 1019 runtime strings each, checked for identical keys,
placeholders, command links and code spans, and for the absence of bidi control characters. The Arabic
interface was not reviewed inside a running VS Code set to Arabic (right-to-left layout is VS Code's own).
