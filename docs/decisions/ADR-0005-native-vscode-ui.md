# ADR-0005 — Native VS Code UI instead of webviews

- Status: Accepted
- Date: 2026-12-02

## Context

§06 and §17 require native components first; webviews only for needs native UI cannot meet. Webviews add
CSP/security surface, theming and accessibility work, and are what some competitors use.

## Decision

- Activity Bar container with tree views (Accounts, Workspaces, Sessions, Settings & Tools, Diagnostics),
  a status bar item, Quick Picks/Input Boxes for flows, modal confirmations for sensitive operations,
  `viewsWelcome` empty states, and a contributed **walkthrough** for first-run onboarding.
- Diagnostics reports and sharing previews open as untitled Markdown documents (reviewable, editable,
  never auto-saved or auto-sent).
- No webview in v1.

## Consequences

- Theme, high-contrast, keyboard and screen-reader support come from VS Code itself; we must still set
  accessibility labels and never convey state by colour alone.
- Arabic UI follows VS Code's own RTL capabilities (native widgets mirror text direction where supported);
  custom RTL layout is not needed because there are no custom views.
