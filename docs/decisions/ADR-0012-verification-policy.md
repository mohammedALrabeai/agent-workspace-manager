# ADR-0012 — Verification policy: on demand, single-flight, never killed

- Status: Accepted
- Date: 2026-12-02
- Evidence: docs/research/COMPATIBILITY_LIMITATIONS.md §1.4, §1.5, §4.2 (#95822, #105645, #113207,
  #99816, #100995, #111467), §8 V2–V4, §10.5–10.7; docs/research/LEGAL_COMPLIANCE.md §2.2

## Context

`claude auth status --json` is the only official identity source. It writes files in the config dir and,
before CLI 2.1.317, an interrupted run could spend the refresh token and sign the user out. Its JSON shape
changes between versions (`configDirectory` ≥ 2.1.268, `loginExpiresAt` ≥ 2.1.318) and can carry trailing
ANSI sequences. Exit code 1 means "not logged in". Background polling is a compliance grey zone.

## Decision

- Verification runs only on explicit user actions (Verify, Switch, after Login, Diagnostics) and, if the
  user enables `agentWorkspaceManager.verification.verifyOnWindowOpen`, once per window opening. Never
  periodically.
- Single-flight per account; timeout ≥ 60 s; on timeout the extension stops waiting but **never kills**
  the CLI process.
- Requires CLI ≥ 2.1.317; older CLIs are reported as unsupported for verification (launching terminals is
  still possible with a warning).
- Tolerant parser: strip ANSI/VT sequences, take the first balanced JSON object, accept unknown keys,
  validate known ones; exit 1 → signed out; `authMethod` in {oauth_token, api_key, api_key_helper,
  third_party} → credentials come from the environment/helper, not the folder (env-override outcome);
  `configDirectory` (when present) must NFC-equal the value we passed, otherwise mismatch.
- Results are stored as "last known" with a timestamp. A window is "active" only with a successful
  verification of the selected account that is newer than `verification.maxAgeMinutes` (default 1440).
- Probe commands (`--version`, capability checks) run with `CLAUDE_CONFIG_DIR` pointing at the extension's
  own empty probe folder, never at a real account.

## Consequences

- Users see "verified 3 h ago" style labels and a Verify action rather than silent background checks.
