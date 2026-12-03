# Final delivery report — Agent Workspace Manager 1.0.0-rc.1

Date: 2026-12-03 · Publisher: Intshar Marketing Agency · Extension ID: `intshar.agent-workspace-manager`

## 1. What is delivered

| Item    | Value                                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Package | `agent-workspace-manager-1.0.0-rc.1.vsix` (in the repository root; not committed)                                             |
| Size    | 227,888 bytes, 23 entries                                                                                                     |
| SHA-256 | `203e59ff8ce4f442923a315956cbc9857b08a493b0ed2a33b6e089647ea17dd5` (also in `agent-workspace-manager-1.0.0-rc.1.vsix.sha256`) |
| Source  | `github.com/mohammedALrabeai/agent-workspace-manager` (private), branch `main`                                                |
| Status  | **Release candidate.** Not a stable release. **Not published anywhere.**                                                      |

Install for a trial: Extensions view → `…` → **Install from VSIX…**, or
`code --install-extension agent-workspace-manager-1.0.0-rc.1.vsix`. Use a separate VS Code profile for the
first trial and read `docs/user-guide/QUICK_START.md`.

## 2. What the product does

It keeps several Claude Code accounts signed in side by side (one Claude Code configuration folder per
account), remembers which account each project uses, switches the account of a window only when the user
asks, lists and resumes local conversations, and lets the user continue a conversation in another account
after an explicit, informed confirmation. Interface in English and Arabic. Details: `README.md`,
`docs/user-guide/`.

## 3. Evidence

| Question                          | Answer                                                                                                                                                        | Where                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Does it build cleanly?            | TypeScript strict 0 errors, ESLint 0 errors, formatting clean                                                                                                 | `QA_REPORT.md`                 |
| Is it tested?                     | 4,700 automated tests in 193 files (4,693 run on macOS, 0 failing), coverage 99.35 % of statements; 22 end-to-end tests in a real VS Code on two versions     | `docs/progress/TEST_REPORT.md` |
| On which platforms?               | macOS, Windows and Linux in CI, end-to-end tests included; by hand: macOS only                                                                                | `COMPATIBILITY_REPORT.md`      |
| Is the package what it should be? | 23 allow-listed files, no secrets, installs and uninstalls cleanly, the end-to-end tests pass against its unpacked content                                    | `QA_REPORT.md`                 |
| Is it safe?                       | No network code, no credential handling, no shell, no silent deletion (enforced by tests); two adversarial reviews with all findings fixed; no external audit | `SECURITY_REPORT.md`           |
| Are the acceptance criteria met?  | 45 criteria mapped: most met by automated tests, several also waiting for manual validation, 2 for the owner                                                  | `ACCEPTANCE_CRITERIA.md`       |

## 4. Deviations from the original specification

1. **No symbolic links for shared history.** Current Claude Code ignores or refuses links under its
   `projects` folder. Sharing is a read-only view plus an explicit import (fork or copy) instead.
2. **No per-window account for the official Claude Code panel.** That extension reads its account folder
   from a setting that applies to the whole VS Code profile. Terminals are per window; the panel changes
   only on an explicit, profile-wide confirmation and is shown as "applied (not verified)".
3. **Status bar label** is the account name with an account icon, not "Claude: …", to stay clear of
   Anthropic's trademarks. Needs the owner's sign-off.
4. **Bundle size** about 508 KiB instead of the first internal target of 400 KiB (about 105 KiB are the
   interface strings in the bundle); the budget is now 600 KiB and enforced by the build.
5. **181 tasks** in the registry instead of "at least 200": tasks are recorded as they were really
   done, not padded.

## 5. What is NOT done — read this before any release decision

**Never tested with real Claude Code accounts.** Every automated test uses a fake Claude Code program and
temporary folders, as the owner required. Signing in, the real `auth status` output, real conversations
and the official panel following an account have not been observed once. The manual validation plan
MV-01 … MV-12 (`docs/marketplace/PUBLISHING_CHECKLIST.md`) is the owner's to run and is the main gate
between this candidate and a stable 1.0.0.

Also open:

- **Windows and Linux by hand.** CI is green on both, but 85 POSIX-only tests are skipped on Windows and
  nobody has used the extension on either platform. Two Windows items are open in `KNOWN_ISSUES.md`
  (EI-13, EI-14).
- **Restricted Mode in a real window** (MV-11): covered by unit and security tests only.
- **No external security audit.**
- **No screenshots** in the README or for the Marketplace page.
- **Performance and screen-reader checks** were not carried out.
- **Limitations by design** are listed in the README and in `docs/progress/KNOWN_ISSUES.md`: one panel
  account per VS Code profile; environment credentials override folder sign-ins; no remote, WSL,
  container or web windows; copy imports to an account folder on another volume are blocked.

## 6. Decisions and actions for the owner

| #   | Needed                                                                                                                    | Why                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1   | Run MV-01 … MV-12 with accounts you are authorized to use                                                                 | Only a person with real accounts can validate the core promise                                              |
| 2   | Approve the licence (MIT is in place as a proposal)                                                                       | Legal                                                                                                       |
| 3   | Approve the product icon, or choose the Intshar mark                                                                      | Shown in the Marketplace and in VS Code                                                                     |
| 4   | Provide support, security and privacy contact addresses                                                                   | `SECURITY.md` and `PRIVACY.md` still say "pending"                                                          |
| 5   | Confirm the Arabic trade name for legal notices                                                                           | The Arabic texts say "وكالة قمة الانتشار للتسويق"; the supplied logo says "قمة الإنتشار للتسويق الإلكتروني" |
| 6   | Sign off the status bar label style and the legal items in `docs/research/LEGAL_COMPLIANCE.md` §10                        | Trademark and terms                                                                                         |
| 7   | Take screenshots with demo account names                                                                                  | README and Marketplace page                                                                                 |
| 8   | Transfer the repository to the Intshar organization and make it public before publishing; then update `package.json` URLs | The Marketplace page links into the repository                                                              |
| 9   | Create the `intshar` publisher and approve publication                                                                    | Nothing is published without this                                                                           |

After these: set the version to `1.0.0`, rebuild, re-run the gates, and follow
`docs/marketplace/PUBLISHING_CHECKLIST.md`.

## 7. Where everything is

| Topic                        | Path                                                                      |
| ---------------------------- | ------------------------------------------------------------------------- |
| Current state and open items | `docs/progress/PROJECT_STATE.md`, `docs/progress/KNOWN_ISSUES.md`         |
| Tasks                        | `docs/progress/TASK_REGISTRY.md`                                          |
| Test results                 | `docs/progress/TEST_REPORT.md`                                            |
| Release gates and reports    | `docs/releases/`                                                          |
| User documentation           | `docs/user-guide/` (English), `docs/user-guide/ar/USER_GUIDE.md` (Arabic) |
| Marketplace material         | `docs/marketplace/`                                                       |
| Architecture and decisions   | `docs/architecture/`, `docs/decisions/`                                   |
| Research                     | `docs/research/`                                                          |
| Security                     | `docs/security/`, `SECURITY.md`, `PRIVACY.md`                             |
