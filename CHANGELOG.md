# Changelog

All notable changes to this project are documented here. The format follows Keep a Changelog; versions
follow Semantic Versioning.

## [Unreleased] — 0.1.0 (development)

### Added

- Project foundation: strict TypeScript, esbuild, ESLint security guardrails, vitest projects, CI matrix,
  manual release workflow with Trusted Publishing, secret/bidi/control-character scanner.
- Phase 00 research (7 areas, adversarially verified) and technical feasibility synthesis.
- Architecture, ADR-0001…0015, specifications, security model, STRIDE threat model, testing strategy.
- Core infrastructure: safe file system (atomic writes, no-follow reads, owned-root deletion, locks),
  process runner (no shell, timeouts with never-kill abandon policy, output caps), platform/path service.
- Security validators, workspace trust guard, typed settings.
- UI contract: 55 commands, 5 views, walkthrough, English and Arabic manifest strings.

### Security

- No credential handling, no network code, no shell execution, no silent deletion by design.
