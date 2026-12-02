# Known Issues and Limitations

Updated 2026-12-02. User-facing limitations come from `docs/research/COMPATIBILITY_LIMITATIONS.md` §7.

## Product limitations (by design or upstream)
| ID | Limitation | Source |
|---|---|---|
| KI-01 | The official Claude Code panel follows one account per VS Code profile; per-window panel accounts need separate profiles | ADR-0010, upstream #71620 |
| KI-02 | The panel account cannot be verified; it is shown as "applied" | ADR-0007 |
| KI-03 | Environment credentials (API keys, OAuth tokens, provider flags) override folder sign-ins | COMPAT §1.7 |
| KI-04 | Projects whose paths differ only in non-Latin letters or punctuation share one Claude Code history folder | SESSION §2.2 |
| KI-05 | Renaming/moving an account folder signs it out on macOS (Keychain slot keyed by path string) | ADR-0009 |
| KI-06 | Claude Desktop shares the default account and may sign it out | COMPAT #101990 |
| KI-07 | Shell start-up files can override the terminal account when shell integration is off | MULTI_WINDOW F-D5 |
| KI-08 | Remote windows, WSL, containers, VS Code for the Web and forks are not supported in v1 | COMPAT §6 |
| KI-09 | Claude Code deletes transcripts older than `cleanupPeriodDays` (default 30) | SESSION §5 |
| KI-10 | Verification requires Claude Code ≥ 2.1.317 | ADR-0012 |

## Engineering issues
| ID | Issue | Status |
|---|---|---|
| EI-01 | Windows/Linux real-host tests written but executed only in CI (no CI run yet — repository not pushed) | Open |
| EI-02 | VSCODE_API_CAPABILITIES.md not independently verified (usage limit) | Open |
| EI-03 | `--resume <path> --fork-session` minimum version assumed (2.1.317); manual validation MV-06 | Open |
