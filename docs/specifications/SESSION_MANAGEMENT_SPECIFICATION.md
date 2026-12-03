# Session Management Specification

Version 1.0 · 2026-12-02 · Normative. Evidence: SESSION_STORAGE_RESEARCH.md §2–§5, §7, §8.

## 1. Model

A session is identified by **(config folder, session id)**. Its transcript is
`<config>/projects/<encoded cwd>/<uuid>.jsonl`; the encoded folder name is a lossy hint (Arabic/punctuation
collisions), the **recorded cwd** decides which workspace a session belongs to.

## 2. Discovery (read-only)

- Enumerate only registered accounts' folders. `lstat` every entry; never follow links; record link anomalies.
- Candidate project folders: the encoded name of each workspace folder (realpath + NFC + Claude's rule),
  plus a 200-character prefix scan for long names. Sessions whose recorded cwd differs are excluded and the
  collision is reported.
- Read at most the first and last 64 KiB of each transcript with O_NOFOLLOW; parse tolerantly; derive title
  (custom → sidecar → AI title), label fallbacks, cwd (relocated first), branch, created/modified, versions,
  owner organization and `restricted` markers; hide sessions without real messages and subagent files.
- Cache by (path, inode, size, mtime). Never read `history.jsonl`. Never write into config folders while
  discovering.
- Previews (first prompt, ≤ 200 chars) only when `sessions.showPreviews` is on; never logged.

## 3. Listing and filtering

Window account's sessions by default (Isolated policy); other accounts only under a sharing grant.
Filters: account, workspace folder, text (title/preview/branch/id). Per-account cap
(`sessions.maxPerAccount`, newest first). History map: counts per account for the workspace.

## 4. Resume

- Same account: dedicated terminal `claude --resume <uuid>` with the account environment, cwd = recorded cwd
  (falls back to the workspace folder with a warning if missing).
- Continue latest: `claude --continue` in the workspace folder.
- Warn when the transcript changed in the last 60 s ("may be open elsewhere"); concurrent resume forks
  history.
- A session stored in another account is never resumed in place: see the history sharing specification.

## 5. Kinds of sessions

Only local conversations are managed. Archived (VS Code panel flag), running, background and cloud sessions
are not moved or controlled; the documentation explains the difference.

## 6. Integrity

Health: ok / empty / corrupted / unsupported-format; duplicates across accounts flagged; the extension never
edits, renames, tags or deletes transcripts.
