# Detect Claude Code

The extension looks for the Claude Code command-line tool on your `PATH`, in the standard install locations
and (if you allow it) inside the official Claude Code extension.

- It runs only `claude --version` for detection, using an empty probe folder — never one of your accounts.
- Sign-in checks require Claude Code **2.1.317 or newer**, because older versions could sign you out when a
  status check was interrupted.
- If nothing is found, install Claude Code from the official documentation at code.claude.com.
