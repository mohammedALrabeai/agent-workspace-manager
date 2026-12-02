# Import the account you already use

Importing does **not** sign you out and does not move anything.

- **Default account** — the one Claude Code uses when `CLAUDE_CONFIG_DIR` is not set. It is imported as
  "Default" and is always started *without* the variable (pointing at `~/.claude` explicitly would select a
  different, empty sign-in).
- **Existing folders** — for example `~/.claude-clients/client-01`. The exact path you signed in with is
  kept, because Claude Code ties each sign-in to that exact folder path.
