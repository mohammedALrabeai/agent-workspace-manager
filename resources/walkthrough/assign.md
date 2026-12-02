# Assign an account to this workspace

When you open this project again, its terminals start with the assigned account automatically.

- The assignment is stored in the extension's local registry on this computer — never in `.vscode/` or any
  file that could be committed.
- If the assigned account is not available, the extension **does not** fall back silently: it asks you to
  pick an account.
- The Claude Code *panel* uses one account per VS Code profile. Use
  *Use This Account in the Claude Code Panel* when you want the panel to follow, or one VS Code profile per
  account for parallel windows.
