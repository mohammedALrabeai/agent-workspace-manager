# ADR-0001 — Local-first, zero runtime dependencies

- Status: Accepted
- Date: 2026-12-02

## Context

The extension handles account isolation and private conversation data. The specification requires a
local-first product with no backend, no telemetry, minimal dependencies and no remote transmission by the
extension itself (§03, §06, §21). Every runtime dependency enlarges the supply-chain attack surface and the
VSIX.

## Decision

- The shipped extension uses only Node.js built-ins and the `vscode` API. No runtime npm dependencies.
- All network traffic comes exclusively from the official Claude Code CLI/extension started by the user.
- Development tooling (TypeScript, ESLint, vitest, esbuild, vsce, test-cli) is dev-only and never bundled.
- Adding a runtime dependency requires a new ADR with a security review.

## Consequences

- Small, auditable bundle (`dist/extension.js`), `vsce package --no-dependencies`.
- We implement small utilities ourselves (file locking, ZIP reading for VSIX verification, redaction).
- `npm audit` findings can only come from dev tooling (handled in ADR-0002).
