# Contributing

Thank you for helping improve Agent Workspace Manager.

## Ground rules

Read [AGENTS.md](AGENTS.md) first — it contains the non-negotiable safety rules (never touch real Claude
accounts while developing, no credential handling, no shell execution, no silent deletion) and the
engineering conventions. Architecture: [docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md);
decisions: [docs/decisions/](docs/decisions/).

## Setup

```bash
npm ci
npm run typecheck && npm run lint
npm run test:all          # unit, integration, security, compatibility
npm run test:e2e          # real VS Code extension host (downloads VS Code)
npm run build && npm run package
npm run secrets:scan
```

Node.js 22 or newer is required for the tooling; the extension itself targets VS Code ≥ 1.94 (Node 20).

## Pull requests

- One focused change per pull request, with tests that assert behaviour.
- All quality gates green (CI runs macOS, Windows and Linux).
- New user-visible text: English in code/manifest and the Arabic translation in `l10n/bundle.l10n.ar.json` /
  `package.nls.ar.json`.
- Update `CHANGELOG.md` and, for design changes, add an ADR in `docs/decisions/`.

By contributing you agree that your contributions are licensed under the project licence.
