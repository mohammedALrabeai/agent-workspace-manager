# Verify your accounts

Verification runs `claude auth status` for an account folder and reports the e-mail, organization and plan
Claude Code knows about. It runs **only when you ask** (or when you switch), one account at a time.

Labels you will see:

- **Verified** — Claude Code confirmed the expected account recently.
- **Verification required** — the last check is older than your configured limit.
- **Mismatch** — the folder is signed in to a different account than expected.
- **Signed out** — sign in again with *Sign In with Claude Code (Terminal)*.
