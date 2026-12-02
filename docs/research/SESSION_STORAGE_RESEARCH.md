# Claude Code local session storage: layout, listing, resume, retention, and safe sharing between accounts

| | |
| --- | --- |
| Project | Agent Workspace Manager (`intshar.agent-workspace-manager`), Phase 00: Discovery & Technical Validation |
| Area | How Claude Code stores, lists and resumes local conversations, and what that means for history sharing between accounts |
| Date | 2026-12-02 |
| Versions examined | Claude Code CLI **2.1.221** (npm global install, native binary); Claude Code **2.1.334** (binary bundled in the VS Code extension `anthropic.claude-code` 2.1.334, plus its `extension.js`); Agent SDK (TypeScript) **0.3.334** package (read, not executed); docs at code.claude.com fetched 2026-12-02 |
| Status | Research only. No product code. |

## 0. Method, labels, and safety statement

**Labels.** Each finding carries one label and a confidence level:

- **VERIFIED**: stated in official documentation, or observed in a local experiment. Read-only inspection of the installed Claude Code binaries counts as a local experiment, and the inspected binary is always named.
- **REPORTED**: GitHub issues, or the official changelog (the brief places the changelog in this tier).
- **INFERRED**: my own reasoning from code reading or indirect evidence.
- **Confidence**: High, Medium, or Low.

**How the binaries were read.** Since 2.1.x the npm package `@anthropic-ai/claude-code` ships a Bun-compiled Mach-O binary (`bin/claude.exe`) and no `cli.js`. The JavaScript source is embedded in the binary as text. I searched it with my own read-only script (`$SCRATCH/tools/find.mjs`), which prints text windows around a string. This document only describes behaviour in my own words and cites stable strings and identifiers. Minified function names change with every build and are not cited as stable. The official docs warn that the transcript format "is internal to Claude Code and changes between versions" ([D1](#appendix-b-source-index)). Every bundle-derived statement is therefore tied to the version it was read from.

**Safety statement.**

- **Real config folders.** I read no real config folder, with one narrow exception: the structure of this project's own session folder, `$CLAUDE_CONFIG_DIR/projects/-Users-<user>-Documents-<project>/`. From it I took file and folder names (ids masked), sizes, permission bits, the top-level key names of each record type, and the values of enum, boolean, and version fields. No message text, prompts, paths, ids, or tokens were printed or stored.
- **`claude` invocations.** The only commands run were `--version` and `--help`, each against a fresh scratch `CLAUDE_CONFIG_DIR` with `CLAUDECODE` unset.
- **Out of scope actions.** No login, logout, or model request. No Keychain access.
- **Blocked experiment.** One planned experiment was not executed, because the environment's safety policy blocked it. It would have written synthetic transcripts into a scratch config tree and listed them with the Agent SDK. See [Appendix A](#appendix-a-experiment-log).
- **Path placeholder.** `$SCRATCH` stands for the scratch folder `/private/tmp/claude-<uid>/<encoded-project>/<session>/scratchpad/claude-sessions`.

---

## 1. Executive summary

1. **Where transcripts live.** Every conversation is stored as JSONL at `<configDir>/projects/<encoded-cwd>/<sessionId>.jsonl`. `<configDir>` is `CLAUDE_CONFIG_DIR`, or `~/.claude` when that variable is unset. All history-related state is scoped to the config dir: transcripts, `history.jsonl`, `file-history/`, and `.claude.json`, which moves inside the config dir when `CLAUDE_CONFIG_DIR` is set. The exceptions are the per-session scratchpad and pasted images under the system temp folder (§2.4) and, on macOS, the Keychain credentials. Separate config dirs are therefore isolated by default. **VERIFIED** (D1, D2, D5). High.
2. **The folder name is lossy, and Arabic paths collide.** The cwd is resolved with realpath and NFC-normalized. Then every UTF-16 code unit outside `[A-Za-z0-9]` becomes `-`, and names longer than 200 characters are truncated and given a hash suffix.
   - Every Arabic letter becomes `-`, so sibling folders with Arabic names of the same length share one storage folder. The same has been reported for Korean, CJK, Greek, and Cyrillic.
   - `my_app`, `my-app`, `my.app`, `my app` and `my/app` also collide.
   - **VERIFIED** (D1 plus local vector experiment L5), **REPORTED** (#91735, #93743, #76617, #30244). High.
3. **Cheapest reliable session metadata.** The official lister (Agent SDK, VS Code extension) reads only the first and last 64 KiB of each transcript.
   - Claude Code periodically re-appends metadata records (`custom-title`, `ai-title`, `tag`, `last-prompt`, `relocated`, `session-owner`, …) at the end of the file.
   - Title order: custom title, then AI title. Fallback label order: last prompt, then summary, then first prompt.
   - **VERIFIED** (D1, D8, bundle 2.1.334, changelog 2.1.239). High.
4. **Account and organization identity is inside session files (current builds; absent in 2.1.221).** Transcripts written by 2.1.334 contain `session-owner` records with `accountUuid`, `organizationUuid` and an optional `via` (`"login"` or `"console"`). They have an optional `restricted: ["ldr"]` marker for organizations with limited data retention. Claude Code 2.1.334 has a guard (`ResumeRefusedError`). By its message texts it (a) refuses a `restricted` session on any sign-in outside that session's organization, with no copy offered, and (b) lets another account's unrestricted session continue on a sign-in to a limited-retention organization only as a copy (`--fork-session`). The same error class refuses a conversation that carries a `hybrid-organization` record under any other organization, even when forking. That refusal behaviour is INFERRED from bundle code and strings, Medium. These strings and records are absent from 2.1.221 and present in the installed 2.1.332, 2.1.333 and 2.1.334 bundles. **VERIFIED** (local structure inspection L3, bundle grep L7, verifier V4). High for presence.
5. **How resume finds a session.**
   - By ID: searches the current project and its worktrees, then every other project **under the same config dir**. This needs version 2.1.223 or later; the CLI on PATH (2.1.221) only searches the current project and its worktrees. Duplicate copies make the lookup fail, and Claude Code reports not found.
   - In another config dir: the ID is never found.
   - By absolute `.jsonl` path: works across config dirs. **Without `--fork-session`, the resumed process keeps writing to the original file, which is a cross-account write.**
   - **VERIFIED** (D1, D4, D6) for scope; **INFERRED** (bundle) for the write-in-place behaviour, Medium-High.
6. **Retention.**
   - `cleanupPeriodDays` defaults to 30 days, minimum 1. Setting `0` fails validation since 2.1.89; earlier, `0` silently disabled transcript persistence.
   - The sweep runs in the background after a session starts and deletes silently.
   - It is keyed on file mtime and covers transcripts plus sidecars (`file-history`, `plans`, `tasks`, …).
   - `history.jsonl` and auto memory are not age-swept.
   - **VERIFIED** (D2, D3), **REPORTED** (#62250, changelog). High.
7. **Symlinks and junctions for `projects/<slug>` are broken in current Claude Code.**
   - Large tool-result saves are refused ("tool-results path refused"), and spilled shell output cannot be read back.
   - `/resume` finds nothing in multi-worktree repos, and since 2.1.287 in other cases.
   - Auto-memory writes are treated as writes to a sensitive file when `projects/` is a symlink: they need a manual approval each time in interactive sessions, are denied in headless runs, and allow rules cannot clear them (#112052, 2.1.331).
   - Symlinked directories are skipped by the cross-project ID lookup, by listings, and by the retention sweep.
   - Symlinked transcript *files* are invisible to the SDK and VS Code lister, which opens files with `O_NOFOLLOW`.
   - **VERIFIED** (bundle 2.1.334), **REPORTED** (#106669, #96690, #98899, #112052). High.
8. **How Claude Code writes transcripts.**
   - Normal operation: append-only, files created with mode `0600`.
   - Occasional in-place truncation or rewrite.
   - Opt-in "local GC" compaction rewrites through a temp file plus rename.
   - `/cd` moves a transcript by rename and sets aside any same-ID file at the destination as `*.jsonl.superseded-<ts>`.
   - **VERIFIED** (D2, D5, bundle, L4). High.
9. **No file lock between processes.** Two processes appending to one session fork the `parentUuid` chain. A later resume silently drops one branch. Some entry points consult the live-session registry `<configDir>/sessions/`: the VS Code "open somewhere else" notice, `--bg` (starts a copy instead) and `--desktop --resume` (refuses). A plain terminal or `-p` resume of a session that is open elsewhere is not stopped (#97833, reproduced on 2.1.316). Every registry check reads only the active config dir, so none of them can see the same session open under another account. **VERIFIED** (D1, D9; `extension.js` 2.1.334 registry watcher on `<configHome>/sessions`; bundle 2.1.334 strings, V2), **REPORTED** (#97833). High.
10. **Recommendation.** Use no live shared folders and no links of any kind.
    - *Per-Project sharing*: read-only cross-account discovery plus **explicit import**. Preferably run `claude --resume <absolute path> --fork-session` under the target account. Alternatively, do a checked copy-import of the `.jsonl` file and its session sidecar folder.
    - *Global sharing*: a read-only cross-account index only.
    - *Never share*: credentials, `.claude.json`, settings, hooks, plugins, MCP configuration, `history.jsonl`, or auto memory.

---

## 2. (a) Folder layout and the cwd encoding

### 2.1 Config root

| Finding | Label | Conf. | Source |
| --- | --- | --- | --- |
| The config root is `CLAUDE_CONFIG_DIR` if set, otherwise `~/.claude` (`%USERPROFILE%\.claude` on Windows). With `CLAUDE_CONFIG_DIR` set, `.claude.json` moves inside it. | VERIFIED | High | D2 ("every `~/.claude` path on this page lives under that directory instead. The same applies to `.claude.json`"), D5 |
| The docs present `CLAUDE_CONFIG_DIR` as the way to run multiple accounts side by side (example alias `claude-work`). It cannot be set from project or local settings. | VERIFIED | High | D5 (`CLAUDE_CONFIG_DIR` row) |
| The config-dir path is NFC-normalized internally. | VERIFIED (bundle 2.1.334) | Medium | config-dir getter next to the `"teams"` path helper |
| Each config dir has its own background-session supervisor (`daemon/`, `jobs/`), running as a separate instance. | VERIFIED | High | D12 ("Where state is stored") |
| With the subprocess environment scrub on, `CLAUDE_CONFIG_DIR` is removed from the environments of the child processes Claude Code starts (Bash, hooks, stdio MCP servers). Anthropic handles it like credential-adjacent data. | VERIFIED | High | D5 (environment scrub table) |

### 2.2 How `<encoded-cwd>` is computed (own description)

Steps, as found in both the 2.1.221 and 2.1.334 binaries and matching the docs:

1. **Resolve the cwd once at startup.** Take `process.cwd()`, resolve it with `realpath` (except `/`), and normalize the result to **NFC**. If `realpath` fails, use the NFC-normalized raw cwd.
   - **VERIFIED** (bundle 2.1.334: the start-up cwd helper does realpath then `normalize("NFC")`; 2.1.221 does the same synchronously when it initialises its start-up state, with the same NFC-only fallback; V2).
   - **REPORTED**: #98899 ("Claude resolves the cwd to the physical path"); changelog 2.1.50 fixed sessions becoming invisible "when the working directory involved symlinks, because the session storage path was resolved at different times".
   - High.
2. **Optional override (2.1.234 or later).** If `CLAUDE_CONFIG_DIR` is set **and** `CLAUDE_CODE_PROJECT_DIR_NAME` matches 1–64 characters from `[A-Za-z0-9_-]` and is not a Windows device name (`con`, `prn`, `aux`, `nul`, `com0-9`, `lpt0-9`), that name is used verbatim.
   - The variable is ignored when `CLAUDE_CONFIG_DIR` is unset.
   - It is read only from the launching environment, never from a settings `env` block.
   - **VERIFIED** (D1 "Name the project directory yourself", D5, bundle validation pattern). High.
3. **Replace characters.** Replace **every UTF-16 code unit** that is not `A–Z`, `a–z` or `0–9` with `-`.
   - Case is preserved, runs are not collapsed, nothing is lower-cased.
   - **VERIFIED** (D1: "non-alphanumeric characters replaced by `-`"; bundle). High.
4. **Truncate long names.** If the result is longer than **200** characters, keep the first 200 and append `-` plus the base-36 form of the absolute value of a 32-bit "multiply by 31" string hash. The hash is computed over the full NFC path, before sanitizing, using UTF-16 code units. The result is at most about 207 characters.
   - **VERIFIED** (D1: "truncates the name to 200 characters and appends a hash of the full path"; bundle shows the hash function and the base-36 suffix). High for the rule, Medium for exact hash parity until it is cross-checked against real data.
5. **Folder.** The storage folder is `<configDir>/projects/<name>`. For names over 200 characters, version 2.1.224 and later still finds folders by their 200-character prefix but checks each candidate before using it. This fixes "long (>200 char) project paths resolving to another project's session directory under a shared sanitized prefix". **REPORTED** (changelog 2.1.224), **VERIFIED** (bundle: prefix scan followed by a per-candidate check). High.

**Test vectors.** These come from my own re-implementation of steps 3 and 4, with pure string processing and no filesystem access (L5). The verifier re-derived every row except the 230-character pair with an independent implementation (V3), and found the same sanitizer, 200-character cut and base-36 hash in the 2.1.221 binary, the 2.1.334 binary and the 2.1.334 `extension.js` (V2). The vectors show the consequences of the documented rule; a parity check against folders that Claude Code actually creates is still to be done (Open question 1).

| Input path | Length (UTF-16) | Encoded folder name |
| --- | --- | --- |
| `/Users/me/work/app` | 18 | `-Users-me-work-app` |
| `/Users/me/work/my_app`, `my-app`, `my.app`, `my app`, `my/app` | 21 | **all** `-Users-me-work-my-app` (collision) |
| `/Users/me/مشاريع/مشروع` | 22 | `-Users-me-------------` |
| `/Users/me/مشاريع/عميلة` | 22 | `-Users-me-------------` (**collides** with the row above) |
| `/Users/me/أحمد` (NFC, `أ` = U+0623) | 14 | `-Users-me-----` |
| `/Users/me/أحمد` (NFD, `ا` + U+0654) | 15 | `-Users-me------` (different from NFC) |
| `/Users/me/😀proj` (astral character, 2 code units) | 16 | `-Users-me---proj` |
| `C:\Users\Dev\My Project` | 23 | `C--Users-Dev-My-Project` |
| `c:\Users\Dev\My Project` | 23 | `c--Users-Dev-My-Project` (drive-letter case kept) |
| `\\server\share\repo` (UNC) | 19 | `--server-share-repo` |
| `/mnt/c/Users/Dev/My Project` (WSL) | 27 | `-mnt-c-Users-Dev-My-Project` |
| Two paths of 230 sanitized characters that share the first 200 | 230 | same 200-character prefix, suffixes `-fo4de3` and `-yvhv47`; the hash is case-sensitive |

**Platform and script notes.**

- **Arabic, and any non-Latin script.** The encoding is not injective. Sibling folders whose names have the same length map to one storage folder, and Claude Code then silently shares transcripts and auto memory between them. This is reported for Korean, CJK, Greek and Cyrillic (#91735, #93743, #76617) and follows directly from the rule for Arabic (L5). Letters with hamza or madda (`أ إ آ ؤ ئ`) have canonical decompositions, so an NFD path produces a different name. Claude Code normalizes to NFC, and the extension must do the same. **VERIFIED** (rule plus vectors), **REPORTED**. High.
- **Since 2.1.239, Claude Code filters by the recorded cwd** for `-c` and the resume picker when folder names collide: "Fixed `claude -c`/resume picking up sessions from a different directory whose path differed only by characters like `_`, `-`, or `.`" (changelog 2.1.239). Folder-level storage remains shared: auto memory and the sweep still treat the collided folder as one project. **REPORTED**. High.
- **Renaming or moving a project folder orphans its history.** The next session computes a new folder name. `/cd` relocates a *running* session (D1). **REPORTED** (#91735, #112914), **VERIFIED** (D1). High.
- **Windows.**
  - `:` and `\` become `-`, giving `C--…`. Drive-letter case is preserved by the transform. NTFS treats `C--x` and `c--x` as the same folder, but string comparisons inside the extension would not; changelog 2.1.325 fixed a related trust bug when "the session was recorded with a different drive-letter case".
  - Windows-native and WSL sessions of the same project use different config roots and different names.
  - With a long config prefix, the full transcript path (prefix, about 207-character folder, 36-character UUID, `.jsonl`) can exceed 260 characters.
  - The Windows *scratchpad* uses a different, 16-character hash scheme (D2), which is not related to `projects/`.
  - **VERIFIED** (rule), **REPORTED** (changelog 2.1.325), **INFERRED** (MAX_PATH risk). Medium.
- **macOS.**
  - `realpath` turns `/tmp/…` into `/private/tmp/…` and resolves symlinked folders to their physical path.
  - On case-insensitive APFS, Node's native `realpath(3)` returns the on-disk case (L6: `fs.realpathSync.native('/USERS/…')` returned the canonical case, while the JS `fs.realpathSync` kept the case as typed). Bun's behaviour is assumed to match the native call but was not tested.
  - The extension should use `fs.realpathSync.native(p).normalize('NFC')` and compare case-insensitively on macOS and Windows. The official extension 2.1.334 does the same: its path matching treats `darwin` and `win32` as case-insensitive by default (`extension.js`, `caseInsensitivePaths` option; V2).
  - **VERIFIED** (L6), **INFERRED** (Bun parity). Medium.
- **Symlinked cwd.** The same folder reached through a symlink resolves to the physical path, so one storage folder is used. An issue against 2.1.170 reports different folders depending on how the cwd was reached (#97237). This may be version- or surface-specific. **REPORTED**. Medium.

### 2.3 What lives inside `projects/<encoded-cwd>/`

| Path (relative to `projects/<encoded-cwd>/`) | Purpose | Label / source |
| --- | --- | --- |
| `<sessionId>.jsonl` | Main transcript: messages, tool calls and results, metadata records, and records of the requests sent to the model ("the system prompt, tool definitions, and parameters") | VERIFIED D2 |
| `<sessionId>/subagents/agent-<id>.jsonl` (+ `agent-<id>.meta.json`; workflow runs nest under `subagents/workflows/<run>/` with a `journal.jsonl`) | Subagent transcripts in the same format, removed together with the parent | VERIFIED D2; L3 (structure observed on 2.1.334) |
| `<sessionId>/tool-results/` | Large tool outputs spilled to files, and full-size images returned by MCP tools | VERIFIED D2; L3 |
| `<sessionId>/mcp-tasks/` | State a resumed session needs to follow running MCP tasks | VERIFIED D2 |
| `<sessionId>/workflows/scripts/*.js` | Workflow scripts belonging to the session | VERIFIED L3 |
| `<sessionId>/archived.json`, `<sessionId>/custom-title.json` | VS Code / Desktop sidecars: archive flag `{archived, at}`, and a title `{customTitle, by, at}` where `by` is one of user, command, peer, host, remote, hook, auto, collision, carried | VERIFIED (extension.js 2.1.334 path and schema); Medium |
| `<sessionId>.jsonl.superseded-<ts>`, `<sessionId>.orphaned-<ts>-<suffix>.jsonl` | Earlier transcripts set aside instead of being overwritten (for example by `/cd` relocation); hidden from the picker | VERIFIED D2; bundle (`relocateSessionTranscript`) |
| `<sessionId>.jsonl.compact.tmp.<hex>` | Temporary file during a transcript compaction rewrite | VERIFIED (bundle, sweep allow-list) |
| Other per-session sidecars (`.cast`, `.ccr-tip.json`, `.precompact.json`, `.dir-sync*.json`, `.cloud-worktrees.json`, `bridge-pointer.json`) | Features such as recordings, remote/cloud sessions and Desktop | INFERRED (names from the 2.1.334 sweep allow-list); Low |
| `memory/MEMORY.md` + topic files | **Auto memory**. Keyed to the **git repository root** (the project root outside a git repository), so all worktrees and subdirectories share it; transcripts are keyed to the exact cwd. The two can therefore sit in *different* `<encoded>` folders. Can be relocated with the `autoMemoryDirectory` setting | VERIFIED D10, D3 |

Observed permissions on 2.1.334 (L4): transcript `-rw-------` (0600), session sidecar folder `drwx------`, project folder `drwxr-xr-x`. The bundle confirms that transcripts are created with mode `0o600`: the append path opens with `O_WRONLY|O_APPEND|O_CREAT` and mode 384 (V2). In the code paths the verifier read, 2.1.334 creates a missing project folder with mode `0o700` (`/cd` relocation, append fallback), so folder modes depend on which version and code path created the folder.

### 2.4 Per-session data outside `projects/`

| Path under `<configDir>/` | Contents | Swept by age? | Source |
| --- | --- | --- | --- |
| `file-history/<sessionId>/` | Pre-edit file snapshots used by `/rewind` and checkpoint restore. Keeps the 100 most recent checkpoints | yes | VERIFIED D2, D13 |
| `plans/` | Plan-mode files | yes | VERIFIED D2 |
| `tasks/` | Task lists, one folder per list | yes (since 2.1.117) | VERIFIED D2; changelog 2.1.117 |
| `todos/` | Legacy, no longer written | contents removed | VERIFIED D2 |
| `session-env/` | Per-session environment metadata | yes | VERIFIED D2 |
| `shell-snapshots/` | Aliases, functions and shell options applied by the Bash tool; removed on clean exit | yes | VERIFIED D2 |
| `debug/` | Per-session debug logs | yes | VERIFIED D2 |
| `paste-cache/`, `image-cache/<sessionId>/` (legacy), `uploads/<sessionId>/`, `dev-mods/<sessionId>/` | Large pastes, images, remote attachments, session-written mods | yes | VERIFIED D2 |
| `sessions/` | One small file per **running** process, used to detect concurrent sessions and crashes. Not part of the age sweep | no (removed on exit) | VERIFIED D2 |
| `jobs/<id>/`, `daemon/roster.json` | Background-session (agent view) state | keep | VERIFIED D2, D12 |
| System temp `/private/tmp/claude-<uid>/<encoded-cwd>/<sessionId>/scratchpad/` (macOS), plus a per-session `images/` folder for pasted and attached images (versions after 2.1.274) | Per-session scratchpad and images. **Not inside the config dir**: they are keyed by OS user, encoded cwd and session ID. The parent folder is common to all accounts of the same OS user; each session's subfolder is separate. `claude purge` does not touch them | scratchpad: deleted with the transcript; images: swept by age | VERIFIED D2 |

### 2.5 Global files in each config dir (privacy relevance)

| File | Contents | Retention | Share? |
| --- | --- | --- | --- |
| `history.jsonl` | Every prompt typed, with `display` text, pasted content (small pastes stored inline as text, larger ones as `contentHash` references into `paste-cache/`), `timestamp`, **absolute `project` path** and `sessionId` (entry shape: VERIFIED bundle 2.1.334, V2). Used for up-arrow, `Ctrl+R` and `!` completion | **Never age-swept** (only under the HIPAA configuration). Plaintext | **Never** (D2; #98575) |
| `.claude.json` (+ `backups/`) | Account details, per-project trust, personal MCP servers, UI state. Written atomically (changelog 1.0.45) | backups rotate | **Never** |
| `settings.json`, `keybindings.json`, `rules/`, `skills/`, `agents/`, `commands/`, `output-styles/`, `workflows/`, `themes/`, `plugins/` | User configuration. Hooks in settings run commands; plugins can carry secrets | n/a | **Never** (out of scope for history) |
| `.credentials.json` (Linux and Windows; macOS uses the Keychain) | Login credentials | keep | **Never** (hard rule) |
| `stats-cache.json`, `usage-data/`, `remote-settings*.json`, `policy-limits.json`, `cache/`, `feedback-bundles/` | Account-bound caches and reports | various | **Never** |
| `agent-memory/` | Memory of user-scope subagents | keep | No by default |

### 2.6 Observed structure of one real session folder (2.1.334, VS Code entrypoint; L3)

- Main transcript `<uuid>.jsonl` (about 1.4–2.3 MB while in use, 462 records) and sidecar folder `<uuid>/`.
- `<uuid>/subagents/workflows/<run>/` holds seven `agent-<id>.jsonl` files (0.5–1.4 MB each), each with an `agent-<id>.meta.json`, plus a `journal.jsonl`.
- `<uuid>/tool-results/` holds 2 files.
- `<uuid>/workflows/scripts/` holds 1 script.
- An empty `memory/` folder.
- Keys in `agent-*.meta.json`: `agentType, description, inWorkflowRun, isBuiltIn, model, modelNotNamed, pickedEffortModel, requestNonInteractive, requestShape, spawnDepth, workflowPhase`.

---

## 3. (b) JSONL record types and the cheapest reliable metadata

### 3.1 Record types

There are two sources. First, the record-type merge table embedded in the 2.1.334 binary, which gives each type a rule: replayed as transcript, "last-wins", "accumulate", or "boundary-cleared". Second, local observation (L3). The format is internal and changes between versions (D1).

| Record `type` | Role | Observed top-level keys (L3, 2.1.334) or bundle evidence |
| --- | --- | --- |
| `user`, `assistant` | Conversation messages forming a `parentUuid` chain | `type, uuid, parentUuid, sessionId, timestamp, cwd, gitBranch, version, entrypoint, isSidechain, userType, message, …` (assistant also has `requestId, effort, …`; user also has `permissionMode, promptId, toolUseResult, isMeta, origin, …`) |
| `system` (`subtype` such as `compact_boundary`) | System notes; a compaction boundary marks where a resumed session restarts | bundle (`compact_boundary`), D8 (`includeSystemMessages`) |
| `attachment` | Attached context (files, queued commands, …) | L3 |
| `summary` | Legacy conversation summary `{summary, leafUuid}`; still read as a fallback label | bundle (last-wins), D1 |
| `custom-title` | User-set name (`-n`, `/rename`, picker `Ctrl+R`, SDK `renameSession`, panel rename) | D8 ("appending a custom-title entry"), bundle |
| `ai-title` | AI-generated title (small/fast model, summarizing the first prompt) | L3 (`aiTitle`), D1 |
| `last-prompt` | Most recent prompt (display form) plus `leafUuid` | L3 (`lastPrompt, leafUuid`) |
| `tag` | User tag (SDK `tagSession`) | D8, bundle |
| `relocated` | `relocatedCwd` after `/cd` moved the session | bundle (`relocateSessionTranscript`) |
| `pr-link` | Link to a PR created by the session (`--from-pr`) | bundle (string `"type":"pr-link"`), D4 |
| `session-owner` | **Account identity**: `accountUuid, organizationUuid, via` (`"login"` observed; the bundle also accepts `"console"`), optional `restricted` (only value known: `"ldr"`). For sign-ins that are not a claude.ai login, `accountUuid` can hold a placeholder such as `ANTHROPIC_PROFILE` or a credential variable's name instead of a UUID | L3 keys; bundle 2.1.334 owner normaliser (V2), Medium for the placeholder detail |
| `hybrid-organization`, `memory-mode`, `history-suppression` | Further organization or account markers (`organizationUuid`; an optional account field; `vetoedAgainstAccountUuid`). A `hybrid-organization` record makes 2.1.334 refuse to resume the conversation under any other organization (and under none if the conversation ran under more than one). The check runs before the fork decision | bundle 2.1.334, Medium |
| `file-history-snapshot`, `file-history-delta` | Checkpoint bookkeeping that points into `file-history/<sessionId>/` | L3 |
| `queue-operation` | Prompt queue `operation: enqueue / dequeue` | L3 |
| `api-request`, `api-request-blob`, `api-request-shape` | Records of requests sent to the model (system prompt, tools, parameters) | L3; D2 ("a record of a request Claude Code sent the model") |
| `content-replacement`, `data-flow-records`, `tools-used`, `atis-latch`, `mode`, `permission-mode`, `repl-mode`, `agent-name`, `agent-color`, `agent-setting`, `worktree-state`, `cost-state`, `fork-context-ref`, `continued-in`, `derived-from`, … | Other internal state | bundle merge table; several observed in L3 |

Enum values seen locally (L3): `userType="external"`, `entrypoint="claude-vscode"` (the bundle also has the SDK values `sdk-ts`, `sdk-py`, `sdk-cli`), `version="2.1.334"`, and `isSidechain=false` in the main transcript but `true` in subagent files.

### 3.2 Cheapest reliable metadata for a session list

This is how the official lister works: the Agent SDK `listSessions`, bundled into the VS Code extension, and the extension's own panel list. **VERIFIED** (extension.js 2.1.334; D8; changelog 2.1.239 notes that "custom session titles disappearing from `/resume` after more than ~64 KB of conversation was written following the rename"). High.

1. **List files.** List `<config>/projects/<encoded>/` and keep `*.jsonl` files whose basename is a UUID. Skip `agent-*`, `*.superseded-*`, `*.orphaned-*` and `*.compact.tmp.*`.
2. **Open safely.** Open the file read-only with **`O_NOFOLLOW | O_NONBLOCK`** on POSIX, or check `lstat().isFile()` first on Windows. Require a regular file.
3. **Read two windows.** Read only the **first 64 KiB (head)** and the **last 64 KiB (tail)**. Claude Code re-appends its metadata records near the end of the file when the session file is created, after a set amount of new data has been written since the last re-append, on resume, after compaction, and at exit. The tail therefore holds the current values. The official lister caches a file's result under a key of inode, size, mtime and ctime, and only for files unchanged for 10 minutes (`extension.js` 2.1.334, V2).
4. **Skip subagent transcripts.** Drop the file if its first line has `"isSidechain":true`.
5. **Derive the fields.**

| Field | Derivation |
| --- | --- |
| Title | `custom-title` from the tail, then the `<id>/custom-title.json` sidecar, then `custom-title` from the head; if none, `ai-title` from the tail, then from the head |
| Display label | title, then `last-prompt` (tail), then `summary` (tail), then the first prompt, then `"Image"` / `"Document"` |
| First prompt | The first `type:"user"` line in the head that is not a `tool_result`, not `isMeta`, and not `isCompactSummary`. Slash-command-only sessions fall back to the command name. The CLI truncates to 200 characters |
| cwd | `relocated.relocatedCwd` from the tail, then the first `cwd` in the head, then the project path |
| gitBranch | last value in the tail, then first value in the head (the "git branch at the end of the session") |
| createdAt | first `timestamp` in the head |
| lastModified | file mtime. The picker reorders on content changes; see changelog 2.1.239 |
| tag | `tag` from the tail |
| Archived (VS Code) | `<id>/archived.json` |
| Owner (present in 2.1.332–2.1.334, absent in 2.1.221; first version unknown) | `session-owner` from the tail (last-wins) |
| Creator version | head `version` (a tail `version` gives the last writer) |

6. **Hide empty sessions.** Hide sessions without real user or assistant messages, such as files that hold only `file-history-snapshot` records.

### 3.3 Title shown by each surface

| Surface | Rule | Label |
| --- | --- | --- |
| CLI picker (`claude --resume`, `/resume`) | "the first of these that exists: the name you set, the AI-generated session title, a conversation summary, or one of your prompts" | VERIFIED D1 |
| Agent SDK `SDKSessionInfo.summary` | "custom title, most recent prompt, auto-generated summary, or first prompt". `customTitle` falls back to the AI-generated title | VERIFIED D8 |
| VS Code panel | "new sessions receive AI-generated titles based on your first message", with hover **Rename** and **Archive**. Inactive sessions auto-archive after 14 days (`claudeCode.archiveInactiveSessions`, 2.1.265 or later). Groups are saved per workspace folder | VERIFIED D9 |
| Generated title | A background request to the small/fast model. It does not run for `claude -p` from a shell, or when `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1`. Accepting a plan replaces it. It also works as a `--resume` handle | VERIFIED D1, D5 |

### 3.4 Is account or org identity in session files?

- **Yes, in current builds.** `session-owner` records with `accountUuid` and `organizationUuid` were observed in a 2.1.334 transcript, 18 times in one session (re-appended); `via="login"` was observed. **VERIFIED** (L3). High. The record writer is present in the installed 2.1.332, 2.1.333 and 2.1.334 bundles and absent from 2.1.221, so it arrived somewhere in 2.1.222–2.1.332 (V4).
- **No e-mail address appears as a key.** Only key names were inspected. Values inside `message` can of course contain anything the user typed or a tool printed. **VERIFIED** (keys), High. **INFERRED** (content), High.
- **2.1.221 does not contain the strings** `"session-owner"`, `hybrid-organization`, `ResumeRefusedError` or `"ldr"` (L7). Sessions written by older versions therefore have no owner record. **VERIFIED**. High.
- **Guard for limited-retention organizations.** 2.1.334 keeps a list of restricted markers that contains only `"ldr"`. Its user messages say:
  - a session that belongs to an organization keeping conversations for a limited time can continue only on a sign-in to that organization; no copy is offered;
  - another account's unrestricted session, opened on a sign-in to such an organization, can continue only *in a copy* (the message tells the user to add `--fork-session`), and the original will not get the new work.
  - The guard acts only when a limited-retention marker is involved on one side. Between two ordinary accounts it refuses nothing.
  - **INFERRED** (bundle code and strings near `ResumeRefusedError`, including the owner normaliser that intersects markers with `["ldr"]`; V2). Medium.
- **Hybrid organizations.** The same error class refuses a conversation that ran under a `hybrid-organization` when the current sign-in is in any other organization ("Claude Code resumes the conversation only under that organization"). The check runs before the fork decision, so `--fork-session` does not help. **INFERRED** (bundle 2.1.334, V2). Medium.
- **Session moves between sign-ins.** Changelog 2.1.325: "Fixed more cases of a session moving to another sign-in in the background; these moves are now refused, with a message saying what works". Changelog 2.1.323 fixed specific cases (named profiles, API keys or tokens from the shell). **REPORTED**. Medium.

---

## 4. (c) Resume semantics

| Entry point | What it searches or does | Notes and versions | Label |
| --- | --- | --- | --- |
| `claude --continue` / `-c` | The most recent session in the **current directory**, including sessions that added this directory with `/add-dir`, and background sessions that have finished (2.1.257 or later) | Skips `claude -p`, SDK and `/loop`-first sessions; `claude -p --continue` includes them | VERIFIED D1, D4 |
| `claude --resume` (no argument) / `/resume` | Picker. Default: the current worktree, plus sessions that `/add-dir`'d it. `Ctrl+W` widens to all worktrees; **`Ctrl+A` widens to every project directory under the current config dir**; `Ctrl+B` filters to the current branch | `-p` and SDK sessions are hidden (2.1.90 or later) | VERIFIED D1; changelog 2.1.90, 2.1.108 |
| `claude --resume <session-id>` | From any directory. Searches (1) the current project and its git worktrees, then (2) **every other project directory under the same config dir**. Succeeds only if exactly one other project has a transcript with messages for that ID: "a hand-copied duplicate makes Claude Code report not-found rather than resume an arbitrary copy" | Cross-project search requires 2.1.223 or later. **The CLI on PATH (2.1.221) searches only the current project and its worktrees.** The cross-project scan keeps only real directories, so symlinked project folders are skipped (bundle) | VERIFIED D1, D4, D6; bundle |
| `claude --resume <name>` | Exact name across the current repository and its worktrees. An ambiguous name opens the picker (CLI) or reports an error (`/resume <name>`). The generated title works as a handle too; the default display name (`dir-xx`) does not | `-n` added in 2.1.76; `/rename` and resume by name in 2.0.64 | VERIFIED D1; changelog |
| `claude --resume <absolute path to .jsonl>` | Resumes "the session stored in the `.jsonl` transcript file at that absolute path". **The path may be in any folder, including another config dir** (the verifier found no check against the config dir in the bundle) | Without a fork, the transcript's own folder becomes the session folder and the process **keeps appending to the original file**; both 2.1.221 and 2.1.334 do this. With `--fork-session`, a new ID is written to the active config dir (see below). A malformed recorded ID is resumed under a fresh ID (2.1.261). In 2.1.334 the owner and hybrid-organization guards (§3.4) can refuse the resume or require `--fork-session`; 2.1.221 has no such guard | VERIFIED D1, D4 (path support); **INFERRED** (code reading of both bundles: write location, V2), Medium-High |
| `--fork-session` | With `--resume` or `--continue`, creates a new session ID; the original stays unchanged | "Allow for this session" grants are not carried into the new process; plan mode is not restored with a fork | VERIFIED D1, D4 |
| `/branch [name]` | Copies the transcript up to now and switches the running process to the copy | Same process, so grants carry over | VERIFIED D1 |
| `--session-id <uuid>` | Sets the ID of a new session. With `--resume`/`--continue` plus `--fork-session`, sets the fork's ID | Changelog 2.0.73 | VERIFIED D4, REPORTED |
| `/cd <dir>` | Moves a running session to the new directory's project storage by rename. A same-ID transcript already at the destination is set aside as `.superseded-<ts>` | The silent-overwrite bug was fixed in 2.1.251 | VERIFIED D1, D2; REPORTED changelog 2.1.251 |
| VS Code panel "Session history" | Lists the sessions of the workspace from the config dir the CLI reports. The extension asks the CLI for its config home and follows it | Panel rename once used the default `~/.claude` when `CLAUDE_CONFIG_DIR` came from `claudeCode.environmentVariables` (#112381, open) | VERIFIED D9; bundle (extension.js); REPORTED |

**Session file in a different config dir than the active one.**

- **By ID or name: not found.** Every lookup walks `<activeConfigDir>/projects` only, and the error is `No conversation found with session ID: <id>`. The VS Code panel and the picker likewise never show other config dirs' sessions. **VERIFIED** (D6: "Same machine only"; the Ctrl+A wording in D1 "every project directory under that config directory"; bundle 2.1.334: the ID scan reads only `<activeConfigDir>/projects` and keeps only real directories, V2). High. D1 and D4 also say "every other project on this machine"; in the bundle that means every project folder of the active config dir.
- **By absolute path: found.** Use it only together with `--fork-session`, as Section 7 explains. **INFERRED**. Medium-High.

**Files needed for a resumed session to work.**

| File | Needed? | Effect if missing |
| --- | --- | --- |
| `<id>.jsonl` | **Required.** Official cross-host guidance: persist `…/projects/<encoded-cwd>/<session-id>.jsonl` and restore it "inside any directory under `~/.claude/projects/`" (D6) | Not resumable |
| `<id>/subagents/**` | Strongly recommended | Subagent transcripts and background-subagent continuations are lost. The SDK store restores them only when it can enumerate subkeys (D7) |
| `<id>/tool-results/**` | Recommended | Messages that point to spilled outputs are left with missing files. The paths may be absolute paths under the *source* config dir (Open question 4) |
| `<id>/mcp-tasks/**` | Only if MCP tasks were running | Cannot follow running MCP tasks |
| `file-history/<id>/**` | Optional | Conversation resumes, but `/rewind` of file changes to older checkpoints fails ("Claude Code saves checkpoints with the conversation", D13). The SDK's `forkSession()` does not carry checkpoints (D8). A CLI `--resume … --fork-session` hard-links (or copies) the old session's backups into the new ID, but it looks for them only under the active config dir's `file-history/`, so a fork from another config dir gets none (bundle 2.1.334, INFERRED, V2) |
| `<id>/custom-title.json`, `<id>/archived.json` | Optional | UI title and archive state |
| Task lists, plans | Optional | Changelog 2.1.328: "a session that resumes in a new Claude config directory no longer loses its task list" (self-hosted runners), so Claude Code itself treats them as session state. Changelog 2.1.316 mentions restoring a session's plan |
| Recorded `cwd` equal to the target directory | Needed for the picker and `-c` | Since 2.1.239 the picker and `-c` filter by recorded cwd; foreign-cwd sessions show as other-project sessions |

**What a resume restores** (D1): conversation history (from the last compaction), model, permission mode (with exceptions; `bypassPermissions` is never restored), active goal, session-scoped scheduled tasks, and notes about unfinished background work. **What it does not restore**: `--mcp-config`, `--plugin-dir`, `--add-dir`, `--settings`, `--fallback-model`, and tool flags. A long transcript resumed after a break can show a "Resume this conversation?" usage-estimate dialog on Pro, Max and Ultra plans (D1). **VERIFIED**. High.

---

## 5. (d) Retention: `cleanupPeriodDays`

| Finding | Label | Conf. | Source |
| --- | --- | --- | --- |
| Default **30** days; whole number, **minimum 1**. **`0` fails validation**; before 2.1.89 it "silently disabled transcript persistence". For long retention, use a large value such as `3650` | VERIFIED / REPORTED | High | D3; changelog 2.1.89 |
| Scope "Any file": user, project, local, managed, `--settings` | VERIFIED | High | D3 |
| The sweep runs **in the background after a session starts** and deletes **without a message**; old sessions simply disappear from `/resume` | VERIFIED | High | D3 |
| The cutoff is compared with the **file mtime** (resuming a session refreshes it; touching or copying with a new mtime resets the age) | VERIFIED / REPORTED | High | Bundles 2.1.221 and 2.1.334: the sweep deletes a file when its `stat().mtime` is older than the cutoff (V2); #62250 |
| Swept items: transcripts, set-aside copies, `<id>/subagents`, `<id>/tool-results`, `<id>/mcp-tasks`, `file-history`, `plans`, `debug`, `paste-cache`, `image-cache`, `uploads`, `dev-mods`, `session-env`, `tasks`, `shell-snapshots`, `backups`, feedback drafts, usage data, trash folders, … | VERIFIED | High | D2 |
| **Not swept**: auto memory (`projects/<p>/memory/`, removed only after being empty for the whole period; before 2.1.228 the sweep could delete files under it), **`history.jsonl`** (except under the HIPAA configuration), `stats-cache.json`, remote-settings caches, `sessions/`, `jobs/`, `daemon/` | VERIFIED | High | D2, D10 |
| Desktop and Cowork transcripts are exempt by default (2.1.248 or later) unless `desktopSessionCleanupPeriodDays`, managed `cleanupPeriodDays`, or HIPAA applies | VERIFIED | High | D2, D3 |
| The sweep **pauses** when the retention value cannot be determined safely (unreadable settings, settings errors) and is **skipped in `-p --bare`**. Before 2.1.101, `--setting-sources` without `user` made cleanup ignore the user's value and delete history older than 30 days | VERIFIED / REPORTED | High | D2; changelog 2.1.101 |
| A managed value wins over the developer's (HIPAA guide). A system-level `managed-settings.json` applies to **every** config dir on the machine. Server-managed settings are per signed-in organization | VERIFIED / INFERRED | Medium | hipaa-setup doc; D2 |
| Retention is per config dir: each account's sweep walks only its own `projects/` | VERIFIED (bundle: sweep root is `<config>/projects`) | High | bundle 2.1.221 and 2.1.334 |
| In both 2.1.221 and 2.1.334, the projects sweep enumerates entries as directory entries and **skips** project folders and transcript files that are symlinks or junctions. It follows a symlink only when it is the `projects/` root itself | VERIFIED (code reading of both bundles, V2) | Medium-High | bundle (sweep root is `<configDir>/projects`; entries kept only if `isDirectory()` / `isFile()`); corroborated in spirit by changelog 2.1.280 (Windows cleanup used to delete relocation junctions). Windows junction enumeration in Bun was not tested |
| Users report silent loss of long conversations, and mass deletions after updates (Windows Desktop) | REPORTED | High | #62250, #59248, #81021, #62272, #69140 |

**Risk for shared history when accounts have different retention values.**

- **Copy model.** Each account's copy ages independently under its own `cleanupPeriodDays`, measured from the copy's mtime. Predictable.
- **Link model, whole `projects/` linked.** The sweep of *each* account runs over the shared data, so **the shortest effective retention of any account wins**. This includes server-managed or machine-managed values that the user may not control. Data is lost silently.
- **Link model, per-project link.** Current versions skip the link, so **nobody** sweeps the shared data. That avoids deletion but loses the retention guarantees users and organizations expect, which matters for orgs that set a limited retention. The behaviour also differs by version and by platform (junctions).
- **Imported sessions.** An imported copy that keeps an old mtime is deleted by the target's next sweep if it is older than the target's cutoff.
- **Label.** INFERRED from the facts above. High.

---

## 6. (e) Sharing mechanics: risk analysis

### 6.1 How Claude Code writes session files

| Operation | Mechanism | Effect on a symlinked or hard-linked file | Label / source |
| --- | --- | --- | --- |
| Normal transcript writes | Batched **append** (`flags: "a"`, mode `0600`); metadata re-appended near the end | Follows a file symlink; works on a hard link | VERIFIED (bundle 2.1.334 "transcript stream append failed" writer; L4) |
| Full write of a new file (fork, branch) | Write with `"w"`, which truncates and writes in place | Follows the link | VERIFIED (bundle) |
| Tombstone (row) removal | In-place rewrite limited to rows in the last 64 KiB of the file; otherwise skipped. Torn last lines are sealed by appending | Follows the link | VERIFIED (bundle log strings about tombstone removal); changelog 2.1.69 ("now truncated in place"); changelog 2.1.288 ("same session rewrote the file during the load") |
| Local GC compaction (`CLAUDE_CODE_TRANSCRIPT_LOCAL_GC=1`, `-p` and SDK only, 2.1.287 or later) | Writes `<file>.compact.tmp.<hex>`, then **renames it over** the transcript, with inode and size checks | **Replaces** a file symlink with a regular file and breaks a hard link | VERIFIED D5; bundle (`performCompactTranscript`) |
| `/cd` relocation | **Rename** into the new project folder; a same-ID file already at the destination is set aside as `.superseded-<ts>` | Moves the link itself; for shared folders, it moves data across | VERIFIED D1, D2; bundle (`relocateSessionTranscript`) |
| `.claude.json`, `settings.json` | Atomic writes (temp file plus rename) | Symlinked config files have known problems | REPORTED changelog 1.0.45; #78162 |

### 6.2 Options for sharing `projects/<encoded-cwd>` between accounts

| Mechanism | Works for transcripts today? | Known failures | Verdict |
| --- | --- | --- | --- |
| **Directory symlink** (macOS/Linux) | Partly: appends work through the link | Tool-result saves refused with a "tool-results path refused" error (≥~2.1.263; #106669 quotes the full message; #97062; bundle) · spilled shell output is not read back, because the reader requires every folder below `projects/` to be a real folder (bundle) · `/resume` shows nothing with 2+ worktrees (#96690) and in general since 2.1.287 (#98899) · cross-project `--resume <id>` and all-projects listings skip it (bundle) · the sweep skips it (bundle) · when `projects/` itself is the link, auto-memory writes are treated as sensitive-file writes: approval needed each time, denied in headless runs, not clearable by allow rules (#112052, 2.1.331) | **Do not use** |
| **Directory junction** (Windows) | Same as a symlink: "A Windows junction reports as a symbolic link to `lstat`" (#106669) | Same as above, plus older Windows cleanup deleted relocation junctions (changelog 2.1.280) | **Do not use** |
| **File symlink** per transcript | No for listing | The SDK and VS Code lister opens with `O_NOFOLLOW`, so the session is **invisible** (bundle extension.js) · the sweep skips it · compaction or relocation replaces or moves the link | **Do not use** |
| **Hard link** per transcript | Fragile | Breaks silently on any rename-based rewrite · some readers refuse multiply-linked files (`nlink > 1` checks in the 2.1.334 bundle for tool-results and Write) · no cross-volume support | **Do not use** |
| **Copy** (import or mirror) | Yes: real files, Claude Code semantics intact | Data is duplicated · histories diverge if both sides continue · ID duplicates *within* one config dir make `--resume <id>` "not found" (D1) · mtime decides retention | **Use, explicitly and per session** |
| `CLAUDE_CODE_PROJECT_DIR_NAME` | Not a sharing mechanism: it only renames the folder *inside one* config dir | Merges all projects if it is set globally (D1 rule 1) | Not for sharing; see Section 8 for collision avoidance |
| `autoMemoryDirectory` setting | Supported way to relocate **auto memory**, not transcripts | Honoured from project and local settings only under workspace trust (D3) | The only non-link option if memory sharing is ever offered |

**Inventory of symlink and realpath checks in 2.1.334** (bundle strings, VERIFIED, Medium-High):

- Tool-results folder creation walks every path component below `<config>/projects` and refuses links.
- Reading back spilled output requires the real path to match the expected one.
- `history.jsonl` must be a regular file; the storage layer refuses to read or write it through a symlink. See also changelog 2.1.334: `claude purge` reports a symlinked history file as not deleted.
- Auto-memory and team-memory keys refuse escaping through symlinks.
- Agent memory is not loaded when "it or its folder is a link".
- Transcript readers use `O_NOFOLLOW`.

The direction of travel is clear: Anthropic keeps hardening this storage area against links (#112914 asks for stable IDs instead). **INFERRED**. High.

### 6.3 Concurrency: two processes on one session

- **No inter-process lock on a transcript.** "If you resume the same session in two terminals or two `claude -p` runs at the same time, both write to one transcript. When you resume that session later, messages from one of them can be missing. To keep both conversations, add `--fork-session` to each `claude` command." (D1). **VERIFIED**. High.
- **Mechanism.** Both processes append children under the same parent, the `parentUuid` chain forks, and the next resume follows the branch written last; the other branch stays in the file but is dropped from the conversation (#97833, 2.1.283). **REPORTED**. High.
- **Detection is per config dir.** VS Code shows "This session is still open somewhere else…" and offers **Open here anyway** (D9). The extension's live-session watcher reads only `<configHome>/sessions/` (`extension.js` 2.1.334, V2). The CLI's own checks (`--bg` starts a copy, `--desktop --resume` refuses) also read `<configDir>/sessions`. A process of *another* account using a linked or shared copy is therefore invisible to all of them, and a plain terminal or `-p` resume is not checked at all (#97833). **VERIFIED** (bundle and `extension.js` code reading), **REPORTED** (#97833 comment: each `CLAUDE_CONFIG_DIR` "has its own `sessions/` registry"). High.

### 6.4 Other per-project state that sharing would expose

- **Auto memory** (`memory/`). It is keyed to the git root, not the cwd, so it can live in a different encoded folder. It is not age-swept, and it holds the user's role, preferences and corrections: cross-account and cross-organization leakage. (D10)
- **Collided folders.** Non-ASCII or punctuation collisions already merge unrelated projects' memory and transcripts *within* one account (#91735). Linking such a folder spreads that contamination across accounts.
- **What transcripts contain.** Transcripts hold file contents, command output and pasted text, and can hold the system prompt, CLAUDE.md contents and tool definitions (D2, "Plaintext storage"). Sharing a transcript shares all of this.
- **Feedback upload.** A session continued in account B can be uploaded through B's `/feedback` or the session-quality survey: "uploads your conversation transcript, any subagent transcripts…" (D11). The imported part of account A's conversation then leaves the machine under B's identity.

### 6.5 Version skew

- **Two binaries on this machine.** The CLI on PATH is 2.1.221 and the VS Code-bundled binary is 2.1.334. Pointed at the same config dir, they write different record sets (2.1.221 writes no `session-owner`), apply different symlink rules, and resolve `--resume <id>` with different scope. **VERIFIED** (L1, L2, L7). High.
- **Coupling between binaries.** #94866 documents CLI and Desktop runtimes at different versions coupling consent, config schema and retention through one root (closed for inactivity, not fixed). The changelog shows the same class of problem: 2.1.277 "Fixed being unexpectedly logged out when an older Claude Code build (for example an IDE extension's bundled CLI) runs on the same machine as the current one", and 2.1.261 fixed feature flags of a newer version applying to an older version on the same machine. Every account and every shared artifact multiplies this. **REPORTED**. Medium.

---

## 7. (f) Recommendations

### 7.1 Read-only discovery (all policies)

- **Roots.** Enumerate only the config dirs the extension manages. Never open `~/.claude` or any other folder unless the user registered it.
- **Directory entries.** Use `lstat`. Record symlinks and junctions as anomalies, warn about them, and never follow them.
- **Reading each transcript.** Read the **head and tail windows** (64 KiB each, with `O_NOFOLLOW` on POSIX). Never read whole transcripts for listing. Parse lines tolerantly: drop the partial first line of the tail window and ignore unknown `type`s. Cache by `(inode, size, mtime, ctime)`, as the official lister does (§3.2).
- **Matching sessions to a workspace.** Match by the **recorded `cwd`** (relocated cwd first), not by folder name. Compare the workspace's `realpath.native` and NFC form, case-insensitively on macOS and Windows. Also look in the folders of the repo's git worktrees, and in the git-root folder for auto memory.
- **Fields.** Derive the title and fields exactly as in §3.2. Show `version`, `entrypoint` and the owner (session-owner organization or account, when present).
- **Do not use `history.jsonl`** for listing: it is privacy-heavy and was reported as an unreliable index (#92009).
- **Isolated default.** Show only the active account's sessions for the workspace. Cross-account rows appear only when Per-Project or Global sharing is enabled, and they show metadata first, with content only on an explicit preview.
- **Write nothing in any config dir while discovering**, including renames and tags. Keep the extension's own labels, groups and provenance in VS Code `globalStorage`.
- **Agent SDK as an oracle.** `listSessions`, `getSessionInfo` and `getSessionMessages` (D8) exist, but they read `CLAUDE_CONFIG_DIR` from the process environment, so multi-account use needs one process per account. Using them in tests to check parity of the extension's own reader is fine; bundling them is a licensing and size question for the legal area.

### 7.2 Explicit single-session import (A to B, same machine, same project path)

**Preferred: a CLI-native fork, run as the target account.** The extension opens a terminal (or a panel session) with `CLAUDE_CONFIG_DIR=<B>`, cwd set to the project, and the command `claude --resume "<A>/projects/<enc>/<id>.jsonl" --fork-session`.

- Claude Code reads A's file and writes a *new* session ID into B's store. In 2.1.334 the limited-retention (`ldr`) and hybrid-organization guards run inside Claude Code and may refuse the import. 2.1.221 has neither guard, so the extension must apply its own checks (rules 1–3 below) before it runs the command with any version. **INFERRED**. Medium-High.
- Never omit `--fork-session` for a transcript outside B's config dir. Without it, B's process would append to A's file.
- Preconditions:
  - the source is not running anywhere (§6.3);
  - B is signed in;
  - the user has confirmed a dialog that names both accounts and organizations and warns that the content (including any secrets in tool output) moves into B's history, and that B's usage will be charged when the session continues.
- Limits: checkpoints, subagent files and tool-result files are not copied, and absolute paths inside the messages may still point to A's folders (Open question 4).

**Fallback: a checked file copy, for when the user wants the same session ID and the sidecars.**

| Copy | Copy? |
| --- | --- |
| `<A>/projects/<enc>/<id>.jsonl` to `<B>/projects/<enc>/<id>.jsonl` | **yes** (required) |
| `<A>/projects/<enc>/<id>/subagents/**` | yes, if present |
| `<A>/projects/<enc>/<id>/tool-results/**` | yes, if present (check path references; see Open question 4) |
| `<A>/projects/<enc>/<id>/mcp-tasks/**` | no (running tasks belong to A) |
| `<A>/file-history/<id>/**` | only if the user asks for `/rewind` support (it holds file contents) |
| `custom-title.json` | optional |
| `archived.json` | no |
| `history.jsonl` lines, `.claude.json` project entries, `memory/`, `plans/`, `tasks/`, `session-env/`, `shell-snapshots/`, `debug/`, `paste-cache/` | **no** |

Rules for the copy:

1. **Refuse limited-retention and hybrid-organization sessions.** Refuse if any `session-owner` record has `restricted` (for example `"ldr"`), or if any `hybrid-organization` record names an organization other than B's (2.1.334 refuses to resume such a conversation under another organization, §3.4). Warn and require confirmation if the owner's organization differs from B's. Treat a placeholder `accountUuid` (not a UUID) as "owner unknown".
2. **Refuse duplicate IDs.** Refuse if B already has `<id>.jsonl` in *any* project folder; a duplicate breaks `--resume <id>` (D1).
3. **Require the same project path.** Refuse if the recorded `cwd` differs from the target workspace path (v1 supports same-path imports only).
4. **Write atomically.** Write each file to a temp name inside the same B folder, then rename. Create files with mode `0600` and folders with `0700`. Never write into A.
5. **Set the copy's mtime to now.** Otherwise B's sweep may delete it at once. Remember that it then becomes B's `--continue` target for that folder.
6. **Record provenance** (source account, source path, hash, time) in the extension's storage, **not** inside the transcript. A "tamper with transcript" class of action is something Claude Code's own auto mode now blocks (changelog 2.1.205).

### 7.3 Per-Project shared store (opt-in)

- **No live shared folder and no links.** Section 6.2 explains why.
- **"Shared view plus explicit import".**
  - For a project bound with sharing on, the extension shows sessions from all participating accounts. It reads their own `projects/<enc>/` folders read-only, through §7.1.
  - "Continue in this account" runs §7.2 (fork preferred).
  - Every account keeps its own real folder, its own retention, and its own concurrency guard.
- **If a persistent exchange area is required** (for example so sessions survive the source account's retention), use an **extension-owned snapshot store** outside every config dir, for example `globalStorage/<projectId>/<sessionId>/`.
  - Export means copying closed sessions there, read-only, with mode 0600.
  - Import into an account always goes through §7.2.
  - The extension owns this store's retention, shows it in the UI, and must never let Claude Code write to it.
- **Auto memory** stays per account. Sharing it would need its own opt-in through `autoMemoryDirectory` (D3, D10) and an organization check, never a link.

### 7.4 Global sharing (advanced, off by default)

- **Provide only a read-only cross-account index** (all projects, all managed accounts) and the same explicit import.
- **Never link or point several accounts at one `projects/` root.** It triggers #112052, merges sweeps (shortest retention wins), mixes organizations' data (limited-retention orgs), breaks ID uniqueness across projects, and hides concurrent writers.
- Before enabling it, show the retention values of all accounts (when readable without touching protected files) and the organization of each.

### 7.5 Never share, copy, mirror or link

- **Credentials**: macOS Keychain items, `.credentials.json`, OAuth or setup tokens, `apiKeyHelper` output.
- **Configuration**:
  - `.claude.json` and `backups/` (account details, trust decisions, MCP servers);
  - `settings.json` and `settings.local.json` (hooks run commands, permissions, `env`);
  - `plugins/` (installed plugin records, data, options and secrets);
  - MCP configuration;
  - `skills/`, `agents/`, `commands/`, `rules/`, `output-styles/`, `workflows/`, `keybindings.json`, `themes/` (configuration, not history).
- **Session and process state**: `history.jsonl`, `paste-cache/`, `image-cache/`, `uploads/`, `debug/`, `shell-snapshots/`, `session-env/`, `sessions/`, `jobs/`, `daemon/`, `teams/`, `tasks/`, `plans/`.
- **Account-bound caches**: `remote-settings*.json`, `policy-limits*.json`, `stats-cache.json`, `usage-data/`, `feedback*`.
- **Auto memory and agent memory**, unless a separate explicit opt-in exists.
- **Any session whose `session-owner.restricted` is non-empty.**

---

## Appendix A. Experiment log

| ID | Command (generic form) | Result |
| --- | --- | --- |
| L1 | `env -u CLAUDECODE CLAUDE_CONFIG_DIR=$SCRATCH/help-cfg-221 claude --version` and `… claude --help` (also `claude project --help`, `claude project purge --help`) | `2.1.221 (Claude Code)`. Flags present: `-c`, `-r/--resume [value]` ("Resume a conversation by session ID, or open interactive picker…"), `--fork-session`, `-n/--name`, `--session-id`, `--no-session-persistence`, `--from-pr`. Subcommand `project purge [--all] [--dry-run] [-i] [-y] [path]`. **No files were created** in the fresh config dir |
| L2 | `env -u CLAUDECODE CLAUDE_CONFIG_DIR=$SCRATCH/help-cfg-334 ~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/resources/native-binary/claude --version` and `--help` | `2.1.334 (Claude Code)`. `--resume` now says "by session ID or name". Top-level `purge`, `attach`, `logs`, `rm`, `stop`. No files created |
| L3 | `node $SCRATCH/tools/structure.mjs "$CLAUDE_CONFIG_DIR/projects/-Users-<user>-Documents-<project>"` (refuses any other root; masks ids; prints keys and enum values only) | Structure and record types in §2.6 and §3.1, including `session-owner` keys `accountUuid, organizationUuid, sessionId, type, via` |
| L4 | `stat -f "%Sp %z"` on the same folder's files | Transcript `-rw-------`, session folder `drwx------`, project folder `drwxr-xr-x` |
| L5 | `node $SCRATCH/tools/encode-vectors.mjs` (pure string re-implementation, no filesystem access) | Vectors in §2.2, including Arabic and punctuation collisions and the NFC/NFD difference |
| L6 | `node -e "…fs.realpathSync.native('/USERS/<user>/DOCUMENTS/<project>') vs fs.realpathSync(…)"` | Native call returns the on-disk case; the JS implementation keeps the typed case |
| L7 | `grep -a -c -F '<string>'` on both binaries for `"session-owner"`, `hybrid-organization`, `ResumeRefusedError`, `"ldr"`, `tool-results path refused`, `history.jsonl is a symlink`, `CLAUDE_CODE_PROJECT_DIR_NAME`, … | 2.1.334 has all of them; 2.1.221 lacks the owner records and limited-retention strings, the symlink refusals, and `CLAUDE_CODE_PROJECT_DIR_NAME` |
| L8 (**not executed**) | Planned: in a scratch config tree, write synthetic transcripts and check `@anthropic-ai/claude-agent-sdk@0.3.334` `listSessions`/`getSessionInfo` results for the encoding, title order, symlink visibility and duplicate-ID behaviour | Blocked by the session's safety policy (it would have created transcript-like files). The package was downloaded to `$SCRATCH/sdkpkg/` and only read. Recommended for Phase 01 in a sandbox (Open question 1) |

Bundle reading used `$SCRATCH/tools/find.mjs` and `$SCRATCH/tools/strs.mjs` (read-only windowed string search) on:
`~/.nvm/…/@anthropic-ai/claude-code/bin/claude.exe` (2.1.221), `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/resources/native-binary/claude`, and `…/extension.js` (2.1.334). Search anchors that are stable across builds: `transcript stream append failed`, `relocateSessionTranscript`, `performCompactTranscript`, `tool-results path refused`, `a folder below the projects folder is a link`, `history.jsonl is a symlink`, `No conversation found with session ID`, `custom-title.json`, `archived.json`, the record-type merge table containing `"session-owner":"last-wins"`.

## Appendix B. Source index

Docs (fetched 2026-12-02 as Markdown):

- **D1** Manage sessions: https://code.claude.com/docs/en/sessions
- **D2** Explore the .claude directory (application data, retention sweep, plaintext storage, `claude purge`): https://code.claude.com/docs/en/claude-directory
- **D3** Settings reference (`cleanupPeriodDays`, `desktopSessionCleanupPeriodDays`, `autoMemoryDirectory`): https://code.claude.com/docs/en/settings-reference
- **D4** CLI reference: https://code.claude.com/docs/en/cli-reference
- **D5** Environment variables (`CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PROJECT_DIR_NAME`, `CLAUDE_CODE_SKIP_PROMPT_HISTORY`, `CLAUDE_CODE_TRANSCRIPT_LOCAL_GC`, `CLAUDE_CODE_DISABLE_TERMINAL_TITLE`): https://code.claude.com/docs/en/env-vars
- **D6** Agent SDK, Work with sessions: https://code.claude.com/docs/en/agent-sdk/sessions
- **D7** Agent SDK, Persist sessions to external storage: https://code.claude.com/docs/en/agent-sdk/session-storage
- **D8** Agent SDK TypeScript reference (`listSessions`, `getSessionMessages`, `getSessionInfo`, `renameSession`, `tagSession`, `forkSession`): https://code.claude.com/docs/en/agent-sdk/typescript
- **D9** Use Claude Code in VS Code (Resume past conversations, open-elsewhere notice, archive, groups): https://code.claude.com/docs/en/vs-code
- **D10** Memory (auto memory storage location): https://code.claude.com/docs/en/memory
- **D11** Data usage: https://code.claude.com/docs/en/data-usage
- **D12** Agent view (where state is stored): https://code.claude.com/docs/en/agent-view
- **D13** Checkpointing: https://code.claude.com/docs/en/checkpointing
- Changelog: https://code.claude.com/docs/en/changelog (generated from https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md). Entries cited by version: 0.2.117, 1.0.45, 2.0.64, 2.0.73, 2.1.50, 2.1.69, 2.1.76, 2.1.89, 2.1.90, 2.1.101, 2.1.108, 2.1.117, 2.1.126, 2.1.205, 2.1.224, 2.1.228, 2.1.234, 2.1.239, 2.1.248, 2.1.251, 2.1.261, 2.1.280, 2.1.287, 2.1.288, 2.1.316, 2.1.323, 2.1.325, 2.1.328, 2.1.334
- HIPAA setup (local data, managed retention): https://code.claude.com/docs/en/hipaa-setup

GitHub issues (anthropics/claude-code, read 2026-12-02):

- #106669 (tool-results refused through a junction or symlink, since ~2.1.263)
- #96690 (`/resume` empty with a symlinked or junctioned slug and 2+ worktrees)
- #98899 (symlinked session folder not found since 2.1.287)
- #112052 (auto-memory writes refused when `CLAUDE_CONFIG_DIR/projects` is a symlink, multi-account launchers)
- #97062 (macOS repro of the tool-results refusal, cited in #96690)
- #112914 (path-literal keys: renames, collisions, symlink duplicates)
- #97237 (symlinked cwd yields different folders, 2.1.170)
- #91735, #93743 (non-ASCII collisions)
- #76617 (Cyrillic)
- #30244 (lossy normalization)
- #97833 (concurrent resume forks the transcript)
- #62250, #59248, #81021, #62272, #69140 (retention and silent deletion)
- #98575 (`history.jsonl` unbounded and not swept)
- #94866 (version skew on one shared root)
- #92009 (VS Code index desync, older versions)
- #112381 (VS Code rename ignores `CLAUDE_CONFIG_DIR` from `claudeCode.environmentVariables`)
- #78162 (atomic settings write and symlinks)
- #113469 (Desktop sidebar mixes accounts without labels)

---

## 8. Design implications for Agent Workspace Manager

1. **Isolation is the native model.** One config dir per account already isolates transcripts, prompt history, retention, background supervisor and auto memory (§2, §5). The "Isolated" default needs no file manipulation at all.
2. **Do not reuse the competitor's link-based sharing approach.** The competitor shares `projects/` and other folders through symlinks or junctions. Current Claude Code breaks that in at least four ways: tool results, `/resume` and auto memory (reported in issues), and the sweep and cross-project ID lookup that skip linked folders (bundle code reading) (§6.2). A no-links design is both safer and a differentiator.
3. **Session identity is (configDir, sessionId); the project match is the recorded cwd.** Treat the encoded folder name only as a hint. Arabic, CJK and punctuation collisions are certain for the target audience (§2.2).
4. **Re-implement the encoder in the extension and test it** against the vectors in §2.2. Steps: `realpathSync.native`, NFC, replace each UTF-16 code unit, 200 characters plus the base-36 hash. Pair it with a scan fallback that reads recorded `cwd` values, because hash parity is not yet verified against real data and could change.
5. **Version-aware behaviour.** Detect the Claude Code version per account and per surface (CLI on PATH, VS Code-bundled binary, Desktop). Gate features: cross-project `--resume <id>` needs 2.1.223 or later, `CLAUDE_CODE_PROJECT_DIR_NAME` 2.1.234 or later, and owner records exist only in newer builds (present in 2.1.332–2.1.334, absent in 2.1.221; the first version is still open). Warn when two different versions write to the same account.
6. **Never write into transcripts or session sidecars**, and never rename or tag through file edits. Use Claude Code's own commands (`/rename`, `-n`) in a session the user starts, and keep the extension's metadata in `globalStorage`.
7. **Imports run through Claude Code** (`--resume <path> --fork-session` under the target account) whenever possible. The extension only checks preconditions: not running, no duplicate, same cwd, organization, limited-retention and hybrid-organization checks, user consent. File-copy import is a fallback with the exact file list from §7.2.
8. **A cross-config-dir `--resume <path>` without `--fork-session` is a defect class.** Lint every command the extension builds for it.
9. **Respect limited-retention and hybrid organizations.** If `session-owner.restricted` is non-empty, hide the session's content from other accounts and block export or import. Block import into an account whose organization differs from any `hybrid-organization` record in the session.
10. **Retention UX.**
    - Show each account's effective `cleanupPeriodDays` when it can be learned safely (Open question 6).
    - Show the age of each session against that cutoff, and warn before importing an old session into an account with a short retention.
    - The extension's own snapshot store, if built, needs explicit retention controls.
11. **Concurrency guard.** Before import, export or any "continue in another account", make sure the session is not open in any managed account. A check of each config dir's `sessions/` registry, mtime stability, and the extension's own process tracking are candidates; the format is internal (Open question 5). Prefer forks to continuing the same ID in two places.
12. **Discovery cost.** Head and tail reads (64 KiB) per file, cached by inode, size, mtime and ctime. Folder watchers only on the managed `projects/<enc>/` folders. No full-file reads, and no reading of `history.jsonl`.
13. **The official panel shows only the active account's history.** Users switching accounts per workspace will see the panel's list change. The extension's own tree view should explain this, and offer the cross-account view only under sharing policies.
14. **Privacy copy in the UI.** Transcripts are plaintext and can contain secrets, the system prompt and file contents (D2). Every sharing dialog must say so. Imported content becomes the target account's data, including for `/feedback` uploads (D11).
15. **Windows.** Handle long paths (folder names up to about 207 characters), drive-letter case, junctions (treat them as links), and WSL as a separate environment with its own config roots.
16. **A possible collision fix: `CLAUDE_CODE_PROJECT_DIR_NAME`.**
    - Launching Claude for a bound workspace with `CLAUDE_CODE_PROJECT_DIR_NAME=awm-<stable project id>` (with `CLAUDE_CONFIG_DIR` set) would remove Arabic and punctuation collisions, and would survive folder renames.
    - It cannot be set per workspace through the machine-scoped `claudeCode.environmentVariables`.
    - It changes auto-memory keying, and splits history from sessions started outside the extension, although `--resume <id>` and `Ctrl+A` still find them (D1).
    - Evaluate in Phase 01; do not ship in v1 without a prototype.

---

## 9. Open questions

1. **Hash parity.** Does my encoder (§2.2) produce byte-identical folder names to Claude Code for long and non-ASCII paths on macOS, Windows and Linux? The planned Agent SDK listing experiment was blocked in this session. Re-run it in a disposable VM or OS user, with synthetic data only.
2. **Exact write target of `--resume <abs path>` without a fork.** Is the "keeps appending to the original file" reading correct in 2.1.334? Does `--fork-session` leave the source file byte-identical, with no metadata re-append or torn-tail seal? Verify with two scratch accounts in a sandbox. The verifier found the same adoption logic (the transcript's folder becomes the session folder unless forking) in both 2.1.221 and 2.1.334, by code reading only.
3. **Limited-retention behaviour.** Which organizations get `restricted: ["ldr"]`? Under which conditions does 2.1.334 refuse a resume outright, and when does it force a copy? Can the extension read the active account's organization and limited-retention status without touching protected files (for example from `claude auth status --json`; this belongs to the auth research area)?
4. **Absolute paths inside transcripts.** Do transcripts embed absolute paths to `<config>/projects/<enc>/<id>/tool-results/…`, scratchpads or task outputs? Are they rewritten on fork, `/branch` or relocation (`repointTaskOutputSymlinks` hints at path dependencies)? This decides whether a copy-import must also copy, or must not copy, `tool-results/`.
5. **The `sessions/` registry format.** Is it stable enough to detect "session open in another account" without reading process memory? Is `claude agents --json --all` per config dir a better supported signal? It is only documented for background sessions.
6. **Effective retention without reading settings files.** Can the extension learn each account's effective `cleanupPeriodDays` (user, project, server-managed, machine-managed) safely? Is there a CLI query, or must the UI ask the user?
7. **Bun `realpath` case behaviour.** Does Bun's `realpath` on macOS and Windows canonicalize case and drive letters the same way as Node's native `realpath`? This affects which folder name a mixed-case VS Code workspace path maps to.
8. **Symlink skipping in the 2.1.221 sweep.** Does the sweep in the CLI on PATH really skip symlinked project folders on all platforms (Windows junction enumeration in Bun)? Code reading only; there is no experiment. The verifier's reading of the 2.1.221 sweep found the same `isDirectory()` / `isFile()` filters as in 2.1.334, so the open part is Windows junction enumeration.
9. **VS Code panel config dir.** Does the extension's panel list follow `claudeCode.environmentVariables` consistently in 2.1.334 for rename, archive and groups? #112381 is still open.
10. **Version introducing `session-owner`.** Which version first wrote `session-owner` records? This decides the version gate for ownership-based UI. Changelog searches did not find it. The verifier narrowed it to 2.1.222–2.1.332: the installed 2.1.332 and 2.1.333 bundles already contain the writer (V4).
11. **Plans and task lists in a copy-import.** Should plan files (`plans/`) and task lists (`tasks/`) be carried? How are they linked to a session ID in the current format?
12. **Licensing of the Agent SDK.** May a free, closed-or-open extension bundle the SDK (`"license": "SEE LICENSE IN README.md"`) for its session helpers? This belongs to the legal area.

---

## Verification log

An adversarial verifier re-checked the 15 critical claims of this document on 2026-12-02. The verifier fetched the cited docs again, read the cited GitHub issues, and read both Claude Code binaries, the installed 2.1.332 and 2.1.333 bundles, and the 2.1.334 `extension.js` (read-only). L3 and L4 were not re-run, because they read a real config folder, which the verifier's brief forbids. Statements that rest only on L3 or L4 stay as the author reported them.

`$VSCRATCH` stands for `/private/tmp/claude-<uid>/<encoded-project>/<session>/scratchpad/verify-claude-sessions`.

### Verifier experiments

| ID | Command (generic form) | Result |
| --- | --- | --- |
| V1 | `env -u CLAUDECODE CLAUDE_CONFIG_DIR=$VSCRATCH/cfg-221 claude --version`, and the bundled binary with `$VSCRATCH/cfg-334` | `2.1.221 (Claude Code)` and `2.1.334 (Claude Code)`; no files were created in either folder |
| V2 | `node $VSCRATCH/tools/ctx.mjs <file> '<anchor>'` and `node $VSCRATCH/tools/count.mjs <file> '<string>'…` (read-only windowed reads) on 2.1.221 `claude.exe`, 2.1.334 `native-binary/claude` and 2.1.334 `extension.js`. Anchors: `replace(/[^a-zA-Z0-9]/g,"-")`, `normalize("NFC")`, `"isSidechain":true`, `custom-title.json`, `relocatedCwd`, `type:"session-owner"`, `ResumeRefusedError`, `tengu_transcript_id_scan_fallback`, `No conversation found with session ID`, `.superseded-`, `.compact.tmp.`, `"sessions")` | Code paths quoted in the table below |
| V3 | `node $VSCRATCH/tools/enc.mjs` (independent pure-string encoder, no filesystem access) | Reproduces every §2.2 vector except the 230-character pair, whose inputs are not given. `أ إ آ ؤ ئ` are 2 UTF-16 code units each in NFD |
| V4 | `node $VSCRATCH/tools/count.mjs <binary> '"session-owner"' ResumeRefusedError hybrid-organization 'tool-results path refused' CLAUDE_CODE_PROJECT_DIR_NAME tengu_transcript_id_scan_fallback` on 2.1.221, 2.1.332, 2.1.333 and 2.1.334 | 2.1.221: all 0. 2.1.332, 2.1.333 and 2.1.334: all present |
| V5 | `node -e` comparing `fs.realpathSync.native` with `fs.realpathSync` on `$VSCRATCH/fsx/casetest/sub` (on disk: `CaseTest/Sub`) | Native call returns the on-disk case; the JS implementation keeps the typed case (L6 reproduced) |
| V6 | `curl -sSL https://code.claude.com/docs/en/<page>.md` into `$VSCRATCH/docs/`; `node $VSCRATCH/tools/clsearch.mjs <changelog> '<regex>'`; `gh issue view <n> -R anthropics/claude-code --json …` (read-only) | Doc quotes, changelog entries and issue bodies cited below |

### Claim verdicts

| Claim | Verdict | Evidence (one line) |
| --- | --- | --- |
| C1 Config dir moves transcripts, `history.jsonl`, `file-history`, `.claude.json`; docs present it for multiple accounts | confirmed | D5 `CLAUDE_CONFIG_DIR` row ("All settings, session history, and plugins… running multiple accounts side by side"), D2 intro (every `~/.claude` path plus `.claude.json`), D1. The temp-dir scratchpad and images and the macOS Keychain stay outside the folder (§2.4) |
| C2 Lossy folder name, 200-character cut plus hash, Arabic, CJK and punctuation collisions | confirmed | Same sanitizer, cut and Java-style hash in 2.1.221, 2.1.334 and `extension.js` (V2); V3 vectors; #91735 (CJK, Korean and Greek in comments), #93743 (Korean), #76617 (Cyrillic), #30244 |
| C3 Start-up cwd is realpath'd and NFC-normalized; NFD and NFC give different names | confirmed | 2.1.334 start-up helper: realpath (except `/`), then NFC, with NFC(raw cwd) as fallback; 2.1.221 does the same synchronously in its start-up state (V2); changelog 2.1.50; #98899; V3 |
| C4 Lister reads 64 KiB head and tail with `O_NOFOLLOW`; title, label, cwd and branch order; periodic metadata re-append | confirmed | `extension.js` 2.1.334 reader (`O_RDONLY\|O_NOFOLLOW\|O_NONBLOCK`, 65536-byte windows) and field derivation exactly as in §3.2; re-append at file creation, about every 32 KiB, on resume, after compaction and at exit (bundle); D8; changelog 2.1.239 |
| C5 `session-owner` records; `ResumeRefusedError` guard; absent from 2.1.221 | partially-correct | Record writer and strings confirmed (V2, V4). The copy-only path applies to another account's *unrestricted* session opened on a limited-retention sign-in, while a *restricted* session is refused outright. The same error class also refuses `hybrid-organization` sessions, even with `--fork-session`. `via` may be `"login"` or `"console"`. §1 item 4 and §3.4 corrected |
| C6 Resume by ID: current project and worktrees, then other projects of the active config dir (2.1.223+); duplicates give not-found; 2.1.221 predates it | confirmed | D1, D4 ("Before v2.1.223, the ID search covered only the current project directory and its git worktrees"), D6; bundle ID scan reads only `<activeConfigDir>/projects`, keeps `isDirectory()` entries, returns nothing on a second hit; 2.1.221 lacks the scan fallback but has the worktree fallback |
| C7 Path form works across config dirs; no fork means a write into the source folder; fork writes a new ID into the active dir | confirmed | Code reading of both 2.1.221 and 2.1.334: absolute `.jsonl` paths are accepted, and without a fork the session folder is set to the transcript's own folder; with a fork it is not. Not executed. Added caveat: 2.1.334 guards can refuse or require a fork (§4 table) |
| C8 `cleanupPeriodDays` default 30, minimum 1, `0` invalid since 2.1.89; silent background mtime sweep; scope; per config dir | confirmed | D3 `cleanupPeriodDays`; changelog 2.1.89; D2 sweep tables (`history.jsonl` and auto memory kept); bundles 2.1.221 and 2.1.334 delete when `stat().mtime` < cutoff, with the sweep rooted at `<configDir>/projects` |
| C9 Linked `projects/<slug>` breaks tool results, `/resume`, auto memory; ID lookup and sweep skip links | confirmed | #106669 (since about 2.1.263), #97062, #96690, #98899 (2.1.287), #112052 (2.1.331) read in full; bundle strings `tool-results path refused`, `a folder below the projects folder is a link`; `isDirectory()` filters in the ID scan and the sweep. Auto-memory wording refined: approval prompt or denial as a sensitive file |
| C10 File-level links fail: `O_NOFOLLOW` lister, local GC temp-plus-rename, `nlink` checks | confirmed | `extension.js` open flags; bundle `performCompactTranscript` writes `<file>.compact.tmp.<hex>` and renames it over the transcript; D5 (`-p` and SDK only, 2.1.287 or later); bundle readers and in-place writers refuse files with more than one link |
| C11 Appends with mode 0600; `/cd` renames and sets aside `.jsonl.superseded-<ts>` | confirmed | Bundle append opens `O_WRONLY\|O_APPEND\|O_CREAT` with mode 384; relocation sets the destination aside as `<path>.superseded-<ms>` (and refreshes its mtime), then moves the transcript and its sidecar folder; D2; changelog 2.1.251. L4 `stat` not re-run |
| C12 Nothing prevents two writers; branch dropped on resume; VS Code check is per config dir | partially-correct | Fork-and-drop confirmed (D1, #97833). Per-config-dir registry confirmed (`extension.js` watcher on `<configHome>/sessions`; CLI registry `<configDir>/sessions`). "Nothing prevents" is overstated: running background sessions, `--bg`, `--desktop` and the VS Code notice do check; only plain terminal and `-p` resumes are unchecked. §1 item 9 and §6.3 corrected |
| C13 Auto memory keyed to the git repo, not age-swept, movable with `autoMemoryDirectory` (project and local only under trust) | confirmed | D10 Storage location (repository-derived, shared by worktrees; project root outside git), D10 and D2 sweep exclusion, D3 `autoMemoryDirectory` (workspace trust rule; also ignored from repository settings under `blockReadsOutsideWorkingDirectories`) |
| C14 `history.jsonl` content, plaintext, never age-swept except under HIPAA | confirmed | D2 "Kept until you delete them" and "Plaintext storage"; bundle entry schema `display, pastedContents, inlinePastes?, timestamp, project, sessionId?`; #98575. Refined: small pastes are stored inline as text, larger ones as `contentHash` references |
| C15 2.1.221 and 2.1.334 differ; skew causes coupling | partially-correct | V4 confirms the missing owner records, symlink refusals and `CLAUDE_CODE_PROJECT_DIR_NAME` in 2.1.221. But 2.1.221 resume-by-ID searches the current project *and its git worktrees*, not only the current project. #94866 plus changelog 2.1.277 and 2.1.261 confirm the coupling |

### Other corrections made while skimming

- §3.2 and §3.4: the owner record's version gate changed from "2.1.33x" to "present in 2.1.332–2.1.334, absent in 2.1.221" (V4).
- §4 "Files needed": "Forks never include checkpoints (D8)" was too broad. D8 covers the SDK's `forkSession()`. A CLI fork copies backups, but only from the active config dir.
- §4: the "Same machine only" quote is from D6, not D1.
- §5: mtime keying and symlink skipping in the sweep were upgraded from REPORTED and INFERRED to VERIFIED by code reading of both bundles.
- §6.3: per-config-dir detection was upgraded from INFERRED to VERIFIED (`extension.js`, bundle).
- §3.4: the changelog quote about sign-in moves belongs to 2.1.325; 2.1.323 fixed narrower cases.
- §1 item 1: named the state that stays outside the config dir (temp-dir scratchpad and images, macOS Keychain).
- §2.3: auto memory uses the project root outside a git repository (D10).
- §7.1 and §8 item 12: the cache key now includes ctime, matching the official lister.
- §8 item 2: separated the issue-reported failures from the ones found by code reading.
- §2.3, §2.4 and §3.2: added project-folder creation mode `0o700`, the temp-dir `images/` folder, and the official lister's cache key (inode, size, mtime, ctime, after 10 quiet minutes).
- §7.2, §8: added the hybrid-organization refusal, placeholder `accountUuid` values, and the fact that 2.1.221 has no owner guard.
