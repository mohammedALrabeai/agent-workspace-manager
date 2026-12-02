# CLAUDE.md

All repository rules live in AGENTS.md (shared with other coding agents):

@AGENTS.md

## Claude Code specifics

- Your own session may be running with a real account's `CLAUDE_CONFIG_DIR` exported. Treat that value as
  off-limits: never read the folder it points to and never run `claude` without overriding it.
- Prefer the repository scripts (`npm run …`) over ad-hoc commands so results are reproducible.
- Scratch experiments go to your session scratchpad or `os.tmpdir()`, never into the repository or a home folder.
