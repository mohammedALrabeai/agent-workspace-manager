# Security Policy

## Supported versions

Only the latest released version of Agent Workspace Manager receives security fixes.

## Reporting a vulnerability

Please report suspected vulnerabilities privately — do not open a public issue.

- Preferred: GitHub private vulnerability reporting on the project repository ("Security" tab → "Report a
  vulnerability").
- If that is not available to you, contact the publisher through <https://intshar.sa>, say only that you
  have a security report for Agent Workspace Manager, and ask for a private channel. Do not send technical
  details through a public form.

Include the extension version, VS Code version, operating system, Claude Code version, steps to reproduce
and the impact. **Never include credentials, tokens or real conversation content** — redact them, or use the
built-in _Export Diagnostic Report_ (redacted by default).

We aim to acknowledge reports within 5 business days and to publish a fix or mitigation for confirmed issues
as soon as practical, crediting reporters who wish to be named.

## Security design

The extension never handles credentials, has no network code, never runs a shell and never deletes user
data silently. See `docs/security/SECURITY_MODEL.md` and `docs/security/THREAT_MODEL.md`.
