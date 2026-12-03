# Publishing checklist

For the owner (Intshar Marketing Agency). The extension is **not** published automatically: the release
workflow is manual, runs in a protected environment and needs an approval.

## 1. Decisions

Chosen by engineering at the owner's request (2026-12-03); the owner may still change them
(`docs/progress/PROJECT_STATE.md` lists the reasons):

- [x] Licence: MIT.
- [x] Product icon: the original mark in `resources/icons/icon.png`.
- [x] Status bar label: account name only, no product-name prefix (ADR-0014).
- [x] Publisher name in all notices: "Intshar Marketing Agency".
- [x] Support through the issue tracker; security reports through GitHub private vulnerability reporting.
- [x] Repository URL: `github.com/mohammedALrabeai/agent-workspace-manager` (private for now).

Only the owner can do these:

- [ ] Transfer the repository to the Intshar organization, make it public, enable "Private vulnerability
      reporting", and update `package.json` (`repository`, `bugs`, `qna`).
- [ ] Confirm the publisher's legal name and signatory for the Marketplace publisher agreement.
- [ ] Legal review of the notices and the trademark position (`docs/research/LEGAL_COMPLIANCE.md` §10).

## 2. Manual validation with real, authorized accounts

Automated tests use a fake Claude Code program and never touch real accounts. The following checks need a
person with at least two accounts they are authorized to use. They are defined in
`docs/research/TECHNICAL_FEASIBILITY.md` §5; record the results in `docs/progress/TEST_REPORT.md`.

- [ ] MV-01 Import the default account and run Verify: the identity is shown, nothing is signed out.
- [ ] MV-02 Add "Client A" and complete the sign-in in the opened terminal: the account is verified with
      the client identity, and the default account is still signed in.
- [ ] MV-03 Verify both accounts: different identities, both "verified".
- [ ] MV-04 Assign project A to the default account and project B to Client A, open both in two windows:
      each window's Claude Code terminal reports its own account.
- [ ] MV-05 "Use This Account in the Claude Code Panel" in window B, confirm, reload: the panel uses
      Client A in all windows of the profile.
- [ ] MV-06 Enable per-project sharing and use "Continue in Another Account" on a conversation: a new
      session appears under the target account, and the source conversation file is unchanged.
- [ ] MV-07 Import a copy of a conversation: the copy is listed under the target and can be resumed.
- [ ] MV-08 Close VS Code during a copy import: on the next start "Recover Interrupted Operations" offers
      a rollback, and the rollback succeeds.
- [ ] MV-09 "Restore Original VS Code Settings": `claudeCode.environmentVariables` is back to its
      original value.
- [ ] MV-10 Remove "Client A" from the manager: folder, conversations and sign-in are untouched.
- [ ] MV-11 Open an untrusted folder: browsing works; switching, launching and importing are blocked.
- [ ] MV-12 Repeat MV-02 and MV-04 on Windows 11 and Linux before announcing those platforms.

Also check by hand, once per release:

- [ ] Install the VSIX in a clean VS Code profile: the getting-started guide opens once and the
      diagnostics run without errors.
- [ ] Uninstall the extension after "Restore Original VS Code Settings": the accounts keep working with
      Claude Code directly.

## 3. Technical gates (see `docs/releases/RELEASE_CRITERIA.md`)

- [ ] `npm run verify` is green (typecheck, lint, every test project, secret scan).
- [ ] `npm run test:coverage` meets the thresholds (85 % overall, 90 % for critical modules).
- [ ] `npm run test:e2e` is green on VS Code stable and on 1.94.0.
- [ ] CI matrix (macOS, Windows, Linux) is green on the release commit.
- [ ] `npm run package` produces the VSIX without warnings; `node scripts/verify-vsix.mjs <file>` passes.
- [ ] SHA-256 of the VSIX is recorded in the release notes.
- [ ] `CHANGELOG.md` has the release entry; `package.json` version is `1.0.0`.

## 4. Publisher set-up (once)

1. Create the publisher `intshar` at <https://marketplace.visualstudio.com/manage> with the agency's
   Microsoft account, and verify the domain `intshar.sa` for the verified-publisher badge.
2. Prefer **trusted publishing** from GitHub Actions (OpenID Connect) over a long-lived personal access
   token: add the repository and the `release.yml` workflow as a trusted publisher for the extension, and
   protect the `marketplace` environment with required reviewers. No secret is then stored in the
   repository.
3. If a personal access token must be used instead, create it only when needed, scope it to
   _Marketplace → Manage_, give it a short lifetime, store it only as an environment secret, and revoke it
   after the release.

## 5. Publish

1. Push the release commit (version `1.0.0`, changelog entry) and tag it `v1.0.0`.
2. Start the **Release (manual)** workflow by hand on that commit with _publish_ turned on.
3. The workflow rebuilds, re-runs the gates, packages and verifies the VSIX and attaches it with its
   SHA-256 checksum. It publishes only after a maintainer approves the protected `marketplace`
   environment.
4. Open the Marketplace page: check the icon, description, screenshots, links, licence, Q&A link and the
   "Free" label.
5. Install from the Marketplace into a clean profile and run the diagnostics.

## 6. After publishing

- [ ] Attach the VSIX and its SHA-256 to the GitHub release.
- [ ] Watch the issue tracker; answer security reports according to `SECURITY.md`.
- [ ] Track Claude Code releases: the supported range is listed in
      `docs/specifications/COMPATIBILITY_MATRIX.md` and must be re-validated when Claude Code changes its
      sign-in status output or storage layout.

## Unpublishing

`vsce unpublish intshar.agent-workspace-manager` removes the extension and its statistics permanently.
Prefer publishing a fixed version; unpublish only for a serious security or legal problem.
