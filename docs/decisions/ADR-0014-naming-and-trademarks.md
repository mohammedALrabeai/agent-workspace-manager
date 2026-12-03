# ADR-0014 — Naming and trademark-safe labels

- Status: Accepted (owner sign-off pending: SO-01 in LEGAL_COMPLIANCE.md)
- Date: 2026-12-02
- Evidence: docs/research/LEGAL_COMPLIANCE.md §5, §9, §10

## Context

Anthropic allows factual plain-text references ("works with Claude Code") but not its marks as part of a
product/feature name or in a way suggesting endorsement. The specification suggested a status bar text such
as "Claude: Personal".

## Decision

- Product name: "Agent Workspace Manager". Publisher display: Intshar. No Anthropic or Microsoft logos.
- Status bar: `$(account) <Account label>` plus a state suffix (e.g. "· verify"), with the tooltip stating
  in plain text "Claude Code account for this window — Agent Workspace Manager". No "Claude:" prefix.
- Command category: "Agent Workspace"; views and walkthrough avoid third-party marks in titles.
- Disclaimers (English + Arabic) from LEGAL_COMPLIANCE.md §9 appear in README, Marketplace description,
  About/diagnostics and the last walkthrough step.

## Consequences

- Deviation from the specification's example label, recorded here and in PROJECT_STATE "decisions needing
  owner approval".
