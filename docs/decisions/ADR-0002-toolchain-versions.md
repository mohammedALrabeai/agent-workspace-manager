# ADR-0002 — Toolchain versions and dependency overrides

- Status: Accepted
- Date: 2026-12-02

## Context

On 2026-12-02 the newest TypeScript is 7.0.2 (native compiler). typescript-eslint 8.74.0 supports
TypeScript `>=4.8.4 <6.1.0`. vitest 5.x requires `@types/node >=22`, while the minimum supported VS Code
(1.94, matching the official Claude Code extension's `engines.vscode`) runs extensions on Electron 30 /
Node 20. The first `npm install` reported 1 high and 8 moderate advisories, all in dev/test tooling
(`serialize-javascript`, `glob`, `minimatch`, `diff` via mocha, test-cli, vsce, l10n-dev).

## Decision

- TypeScript **6.0.3** (latest version supported by type-aware linting), strict mode.
- vitest **4.1.12** + `@types/node` **20.19.x** so the type checker rejects Node 22-only APIs.
- `@types/vscode` **1.94.0** = our `engines.vscode` floor.
- esbuild target `node20`, CommonJS bundle, `vscode` external.
- npm `overrides` force patched transitive versions: `serialize-javascript@7.1.4`, `minimatch@11.0.10`,
  `glob@15.0.0`, `diff@8.0.4`. Result: `npm audit` reports 0 vulnerabilities.
- All dev dependencies are pinned to exact versions; `package-lock.json` is committed; CI uses `npm ci`.
- GitHub Actions are pinned to full commit SHAs.

## Consequences

- Revisit when typescript-eslint supports TypeScript 7 (track in ROADMAP).
- The overrides must be re-validated whenever test-cli/mocha/vsce are upgraded (the e2e suite and
  `vsce package` act as the regression check).
