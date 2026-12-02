# Competitor Analysis: Multi-Account and Session Tools for Claude Code

| Field | Value |
| --- | --- |
| Project | Agent Workspace Manager (publisher `intshar`, extension id `intshar.agent-workspace-manager`). Independent, free, local-first. Not affiliated with Anthropic or Microsoft. |
| Phase | 00: Discovery & Technical Validation |
| Area | Competitive landscape |
| Snapshot date | 2026-12-02. Install counts, ratings, stars and issue states were read between about 11:30 and 13:00 UTC that day and will drift. |
| Status | Research deliverable. It is not a design decision record. |

## Evidence conventions

Every non-trivial claim has a label, a source and a confidence level (High, Medium or Low).

- **VERIFIED**: from official documentation (Anthropic, Microsoft) or from a local experiment whose exact command is in section 1.2. Numbers taken from the Marketplace or Open VSX APIs count as local experiments.
- **REPORTED**: what a product says about itself (README, changelog, manifest description), or what users and maintainers say in reviews, issues or pull requests. These were not reproduced.
- **INFERRED**: my own conclusion drawn from the evidence above.

Source keys used below:

| Key | Meaning |
| --- | --- |
| `MP-API` | Visual Studio Marketplace gallery search API (`/_apis/public/gallery/extensionquery`), run 2026-12-02 |
| `MP-REV` | Marketplace public reviews API (`/_apis/public/gallery/publishers/<p>/extensions/<e>/reviews`) |
| `MP-MAN` / `MP-README` | The `package.json` (Code.Manifest asset) and README (Content.Details asset) of the latest version, downloaded from the Marketplace CDN |
| `OVSX` | Open VSX REST API (`https://open-vsx.org/api/...`) |
| `GH` | GitHub, read-only through the `gh` CLI (repo view, issue/PR view and list, README and file-tree API) |
| `DOC-CC` | Claude Code documentation at `https://code.claude.com/docs/en/<page>` (fetched as `.md`, 2026-12-02) |
| `DOC-VSC` | VS Code extension API documentation (`microsoft/vscode-docs`, main branch, 2026-12-02) |
| `TERMS` | Anthropic Consumer Terms of Service, `https://www.anthropic.com/legal/consumer-terms` (page says effective Oct 8, 2025; fetched 2026-12-02) |
| `LOCAL-KUON` | Local copy of `kuon.claude-account-profiles` 0.7.0: `readme.md`, `changelog.md`, `package.json`, `.vsixmanifest`, `LICENSE.txt` only. Its `dist/` code was not opened. |
| `KUON-SPIKE` | `docs/spike-results.md` in `github.com/kuon-bui/claude-mutil`: the competitor's own public technical spike notes (in Vietnamese), read through `GH` |

---

## 0. Executive summary

1. **The market is crowded and very young.** A keyword filter over Marketplace search results matched about 80 listings for Claude multi-account switching or management. 57 of them were first published on or after 2026-09-01 and 49 have fewer than 50 installs (VERIFIED, `MP-API`, High for the counts, Medium for the classification; a re-run during verification gave 76 to 90 matches depending on the exclusion terms, see the Verification log). At least 5 dedicated Claude Code account managers have more than 1,000 installs: `sairambkrishnan.claude-code-profile-switcher` (4,956, the largest; the keyword filter missed it because its short description says "configuration profiles"), vishalguptax (2,990, all-in-one), KrzysztofZander (1,572), faisalsannan (1,231) and leog (1,003 in search results, 998 in a direct lookup the same day, so right at the threshold) (VERIFIED, `MP-API`, High). Session and history browsers are older and larger: at least 16 have 1,000+ installs under a broad definition that includes Codex-only and multi-assistant history tools. The Claude-focused leaders (agsoft, es6kr, HizTam) have 10k to 12k Marketplace installs plus about 25k to 150k Open VSX downloads, and the multi-assistant SpecStory has 25,871 (VERIFIED, `MP-API`, `OVSX`, High).
2. **Anthropic documents and endorses config-directory isolation.** Its docs say: "To stay signed in to multiple accounts at once … give each account its own configuration directory" with `CLAUDE_CONFIG_DIR` (VERIFIED, `DOC-CC` authentication.md, High). A repository collaborator closed the multi-account feature request anthropics/claude-code#20131 as completed on 2026-08-17 by pointing to the same approach (REPORTED, `GH`, High). The VS Code extension request #55621 is still open (VERIFIED, `GH`, High).
3. **Most competitors still handle credentials.** 16 of the 27 account tools reviewed read, copy, swap or store credentials; 8 do not, and 3 are unclear (INFERRED classification of REPORTED README statements, Medium to High). They copy `.credentials.json`, Keychain items or session cookies, keep copies in SecretStorage, the Keychain or plaintext JSON, and some run their own OAuth refresh against unofficial endpoints. Examples: KrzysztofZander, michaelcummingsofficial, somshrestha, vishalguptax, realiti4/claude-swap, TranHoaiHung.agent-pool, NOLANSARL, zayaan-dev, aamiramin (REPORTED, READMEs, High). Anthropic's docs say developers "may not collect, store, or intermediate Claude.ai credentials or session tokens" (VERIFIED, `DOC-CC` legal-and-compliance.md, High).
4. **Limit evasion is a selling point for many competitors.** Several tools switch accounts automatically, or offer to, when a usage limit gets close. agent-pool ships with auto-switch on by default (VERIFIED, `MP-MAN`). Others: claude-swap `cswap auto`, Perpetual, ClaudeForever, kahuecosta (`onUsageLimit: switch`), UniCorp ("Continue with"). Anthropic states that advertised plan limits "assume ordinary, individual usage" (VERIFIED, `DOC-CC`, High). A no-auto-switch, no-limit-gaming stance is therefore a clear positioning choice (INFERRED, High).
5. **The most common user complaint is history that seems to vanish.** Under config-dir isolation each account sees only its own history. A 1-star review describes nearly losing 11 conversations spread across three directories, with no warning in the UI (REPORTED, `MP-REV` faisalsannan, High). Similar reports: FaisalSannan#6, Kahuecosta#2, realiti4/claude-swap#239. Isolation has to be made visible.
6. **Tools that change global settings break other things.** Problems reported: a `claudeCode.claudeProcessWrapper` left behind after uninstall stopped Claude Code from starting once the wrapper script was deleted (REPORTED, review and FaisalSannan#7); a window-scoped setting inserted unescaped into generated shell scripts is reported as a persistent code-execution path from a repository's `.vscode/settings.json` (REPORTED, FaisalSannan#4, open). That extension declares no `untrustedWorkspaces` capability, so VS Code keeps it disabled in Restricted Mode and the attack needs the folder to be trusted (or Workspace Trust to be off), which is common but not automatic (INFERRED from `DOC-VSC` workspace-trust, Medium). `CLAUDE_CONFIG_DIR` in the machine-scoped `claudeCode.environmentVariables` locks every window to one account (REPORTED by kuon, UniCorp, kahuecosta; consistent with established facts).
7. **The largest history viewers mix freemium and free models, and the biggest one raised trust problems.** The largest Claude-focused history viewer (agsoft, proprietary and freemium; 12,221 installs, 3.8 stars from 15 reviews) drew 1-star reviews about an undisclosed paywall and a source transcript that disappeared, and a 3-star review about a device ping (hostname, OS, device id) that could not be turned off (REPORTED, `MP-REV`, `GH`, High that these complaints exist). The next two, es6kr and HizTam, are MIT-licensed and free (VERIFIED, `MP-MAN`, `GH`). HizTam crashed or failed on very large histories (about 9 GB of Codex sessions; HizTam#21, HizTam#23), and both issues were fixed within days in 2.20.1 and 2.20.2 (REPORTED, `GH`, High). Scale is a real risk, not a permanent defect of that product.
8. **Nobody ships Arabic.** Among the VS Code account managers, the best-localized is kahuecosta with 6 translations besides English (de, es, fr, ja, pt-BR, zh-CN). The history viewer agsoft ships 7 translations (de, es, fr, ja, ko, zh-CN, zh-TW), and CC Switch has 8 locales including English. None includes Arabic (VERIFIED, `GH` file trees and the file list of the agsoft VSIX, High). Microsoft publishes no Arabic VS Code language pack. A community pack has 23,907 installs (VERIFIED, `MP-API`, High). At least four RTL patchers for the Claude Code panel have more than 1,000 installs each, led by `yechielby.claude-code-rtl` (17,456), then `AdirYad.claude-rtl-code` (1,421), `Digitizers.rtl-support` (1,221) and `bakhtarimohammad.claude-code-persian` (1,077). RTL users clearly want this (VERIFIED, `MP-API`, High).
9. **Our clearest differentiation** combines: no credential handling and no auto-switching; native VS Code UI; visible isolation with a history map; opt-in per-project sharing with preview, backup, journal and rollback; diagnostics that detect other tools' leftovers; clean uninstall by design; Arabic localization; open source with CI and supply-chain hygiene (INFERRED, see sections 10 and 11).

---

## 1. Method

### 1.1 What was searched

- **Visual Studio Marketplace** through its public gallery API. 15 queries: "claude account", "claude accounts switcher", "claude profile", "claude code profiles", "multiple claude accounts", "CLAUDE_CONFIG_DIR", "claude session manager", "claude history viewer", "claude code sessions", "claude conversation history", "claude code history", "claude resume session", "claude code multi account", "claude switch account", "claude chat history". Up to 100 results each, 577 unique extensions in total. I downloaded `package.json` and README assets for 27 relevant extensions and public reviews for 11.
- **Open VSX**: 7 search queries, plus a per-extension lookup for the 21 most relevant items.
- **GitHub** (read-only `gh`): 10 repository searches, metadata for about 30 repositories, issue and PR lists for 9 competitor repos, the full issue list of realiti4/claude-swap (199 issues), and anthropics/claude-code issues #20131, #30031, #43911 and #55621.
- **Web search**: 2 queries, used only to find leads. All claims were then checked against primary sources.
- **Official docs**: Claude Code docs (authentication, env-vars, vs-code, settings-reference, headless, security, permissions, legal-and-compliance), VS Code docs (extension manifest, contribution points, workspace trust) and the Anthropic Consumer Terms.
- **Local**: kuon 0.7.0 `readme.md`, `changelog.md`, `package.json`, `.vsixmanifest` and `LICENSE.txt`. Also a folder listing of the installed `anthropic.claude-code-2.1.334` package (no `package.nls.*` or `l10n/` folder found).

I did **not** run the `claude` binary, install or uninstall anything, change any setting, open any real Claude config folder, or read any competitor's bundled `dist`/`extension.js`. For GitHub competitors I read only READMEs, docs, file listings, issues and PRs. I copied no competitor text, code or assets. Everything below is paraphrased.

### 1.2 Local experiments (exact commands)

`$SCRATCH` is this session's scratchpad folder `.../scratchpad/competitors/` (full path omitted for privacy). All files were written there.

```bash
# E1  Marketplace search (repeated for each of the 15 queries, <q> = query text)
curl -sS -X POST 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery' \
  -H 'Accept: application/json;api-version=3.0-preview.1' -H 'Content-Type: application/json' \
  --data '{"filters":[{"criteria":[{"filterType":8,"value":"Microsoft.VisualStudio.Code"},{"filterType":10,"value":"<q>"}],"pageNumber":1,"pageSize":100,"sortBy":0,"sortOrder":0}],"assetTypes":[],"flags":914}'

# E2  Latest-version assets: the "source" URL of the asset types
#     Microsoft.VisualStudio.Code.Manifest and Microsoft.VisualStudio.Services.Content.Details
#     taken from versions[0].files[] of the E1 result, fetched with:  curl -sS --compressed <source-url>

# E3  Public reviews
curl -sS -H 'Accept: application/json;api-version=7.1-preview.1' \
  'https://marketplace.visualstudio.com/_apis/public/gallery/publishers/<publisher>/extensions/<name>/reviews?count=100&filterOptions=1'

# E4  Open VSX
curl -sS -G 'https://open-vsx.org/api/-/search' --data-urlencode 'query=<q>' --data-urlencode 'size=60'
curl -sS 'https://open-vsx.org/api/<namespace>/<name>'

# E5  GitHub (read-only)
gh search repos "<q>" --limit 30 --sort stars --json fullName,description,stargazersCount,updatedAt,license,url
gh repo view <owner>/<repo> --json stargazerCount,forkCount,pushedAt,createdAt,licenseInfo,issues,latestRelease
gh issue list -R <owner>/<repo> --state all --limit 300 --json number,title,state,createdAt,comments
gh issue view <n> -R <owner>/<repo> --json title,body,comments ;  gh pr view 20 -R kuon-bui/claude-mutil --json body,files
gh api 'repos/<owner>/<repo>/git/trees/HEAD?recursive=1' --jq '.tree[].path'     # tests / CI / l10n presence
gh api repos/<owner>/<repo>/readme --jq .content | base64 -d

# E6  Language packs (publisher filter) and saturation count
#     E1 with criteria {"filterType":18,"value":"MS-CEINTL"}; the saturation count is a jq keyword filter over the
#     union of E1 results (name/description must contain "claude" + account|login|subscription +
#     switch|multi|several|manage|isolat|per-window/project|rotat|parallel, minus usage-meter/provider terms)

# E7  Official docs
curl -sS https://code.claude.com/docs/en/{authentication,env-vars,vs-code,settings-reference,headless,security,permissions}.md
curl -sS https://raw.githubusercontent.com/microsoft/vscode-docs/main/api/{references/extension-manifest,references/contribution-points,extension-guides/workspace-trust}.md

# E8  Local competitor package (metadata and docs only)
cat ~/.vscode/extensions/kuon.claude-account-profiles-0.7.0/{readme.md,changelog.md,package.json,.vsixmanifest}
```

### 1.3 Limits of this analysis

- Marketplace "installs" and Open VSX "downloads" measure different things and should not be added together. Open VSX also counts automatic update downloads.
- Ratings are sparse. Most competitors have 0 to 3 reviews, so a 5.0 average carries little weight.
- Feature claims come from READMEs (REPORTED). No competitor was installed or exercised, so actual behaviour may differ.
- The keyword-based saturation count includes some false positives, such as usage meters that have an account feature, and probably misses some listings.
- Some products change daily. Several shipped releases on the snapshot date.

---

## 2. Market overview

### 2.1 Size and saturation (VERIFIED, `MP-API` E6, counts High / classification Medium)

| Metric | Value |
| --- | --- |
| Marketplace listings that match the "Claude multi-account manager/switcher" filter | about 80 (81 raw matches; a spot check shows most are dedicated Claude Code switchers, the rest are usage meters or multi-tool hubs with an account feature) |
| First published on or after 2026-09-01 | 57 of 81 |
| Fewer than 50 installs | 49 of 81 |
| Claude Code account managers with 1,000+ installs | at least 5: `sairambkrishnan.claude-code-profile-switcher` (4,956; not matched by the keyword filter, found in the same search results during verification), vishalguptax.claude-manager (2,990, an all-in-one manager), KrzysztofZander (1,572), faisalsannan (1,231), leog (1,003; 998 in a direct lookup). Not counted because they are not Claude Code account managers: `MeniHillel.deepagent` (2,562, failover from a subscription to third-party API keys), `husamettinulutas.antigravity-maestro` (1,220, Antigravity accounts), `aamiramin.claudeforever` (1,103, its own chat client) |
| Total installs over all 81 matches | about 16,000 |
| Session/history tools with 1,000+ installs | at least 16 under a broad definition (Claude, Codex and multi-assistant history tools plus session dashboards); about 9 to 12 if only tools that browse Claude Code history count |
| Look-alike listings | `supat-roong.claude-alts` (26 installs) has a description identical to `DercasDrol.claude-parallel-accounts`, and `rivantmedia.claude-parallel-profiles` (116) has the same text plus a platform note (VERIFIED, `MP-API`); they are probably forks or rebrands (INFERRED, Medium) |

Install counts drift and differ slightly between the search endpoint and a by-name lookup made the same day (for example leog 1,003 vs 998, KrzysztofZander 1,572 vs 1,562, kuon 9 vs 7). Figures in this document come from the search endpoint (VERIFIED, `MP-API`).

**What this means (INFERRED, High):** demand is real, but no account manager has reached scale, so the category leader is still open. Users meet dozens of near-identical, mostly unreviewed, often AI-generated listings. Trust signals (open source, clear data handling, CI, provenance) can differentiate. Discoverability will be hard.

### 2.2 Demand signals

- anthropics/claude-code#55621, "[FEATURE] Multi-account support in VSCode extension": open, labels `area:auth`, `area:ide`, `platform:vscode`, 22 comments (VERIFIED, `GH`, High). Commenters give two reasons. One is keeping company and personal accounts apart; one user reports having "burned all my personal usage doing work stuff" because the extension silently used the shared login. The other is quota pooling, including a request for automatic failover (REPORTED, `GH`, High).
- anthropics/claude-code#30031 ("like `gh auth switch`"): open, labelled `duplicate`, 22 comments. Its body lists the risk of doing confidential company work on a personal account. Late comments are mostly authors promoting their own tools (REPORTED, `GH`, High).
- anthropics/claude-code#20131 "Multi-Account Profile Support": closed as completed on 2026-08-17. A repository collaborator answered with the `CLAUDE_CONFIG_DIR` alias pattern (VERIFIED state and author association, `GH`, High).
- anthropics/claude-code#18435 asks for multiple accounts in the Claude **Desktop** app: open, 267 comments (VERIFIED, `GH`, High). This is adjacent demand.
- GitHub repo search: realiti4/claude-swap has 5,083 stars and farion1231/cc-switch has 158,700 (provider switching, adjacent) (VERIFIED, `GH`, High).

### 2.3 The official baseline (what competitors and we build on)

| Fact | Label / source / confidence |
| --- | --- |
| `CLAUDE_CONFIG_DIR` overrides `~/.claude`. All settings, session history and plugins live under it, and the docs call it "Useful for running multiple accounts side by side". It is ignored in project and local settings. | VERIFIED, `DOC-CC` env-vars.md, High |
| With `CLAUDE_CONFIG_DIR` set, `.credentials.json` lives under that directory and the macOS Keychain entry is keyed to that directory, so a different directory reads a different entry. | VERIFIED, `DOC-CC` authentication.md "Credential management", High |
| Separate directories do **not** keep two Claude Console keyless sign-ins apart, because that kind of sign-in is stored outside the config directory. | VERIFIED, `DOC-CC` authentication.md, High |
| `claude auth status --text` shows a "Sign-in ends" line (v2.1.318+). Using Claude Code does not extend a login. | VERIFIED, `DOC-CC` authentication.md, High |
| In the VS Code extension, a `CLAUDE_CONFIG_DIR` entry in `claudeCode.environmentVariables` applies only when its value is an absolute path (no `~` expansion). | VERIFIED, `DOC-CC` vs-code.md, High |
| `vscode://anthropic.claude-code/open?session=<id>` resumes a session "from the folder open in VS Code". If the session is not found, a fresh conversation starts. If VS Code is already running, the URL opens in whichever window is currently focused, so the focused window's account is the one that resolves the id. | VERIFIED, `DOC-CC` vs-code.md, High; the last clause is INFERRED from per-window `CLAUDE_CONFIG_DIR` and the HizTam README, Medium |
| With `claudeCode.claudeProcessWrapper` set, the extension changes behaviour: older versions omitted conversations from the history list (fixed in 2.1.304), plan mode is not restored on resume, and the "open somewhere else" check is skipped. | VERIFIED, `DOC-CC` vs-code.md, High |
| Transcripts older than `cleanupPeriodDays` (default 30) are deleted silently by a background sweep after a session starts. The key's scope is "Any file" (user, project, local or managed settings), so a repository's own settings can also shorten retention. | VERIFIED, `DOC-CC` settings-reference.md, High |
| A `claude -p` session runs the project's hooks and `.mcp.json` servers with no workspace trust dialog, even in a folder that was never trusted. | VERIFIED, `DOC-CC` headless.md, security.md, High |
| The official panel signs in one account per config dir. Its Settings section offers **Sign out** (or `/logout`), and its `/` menu has a **Switch account** entry that opens the sign-in screen; signing in there replaces the login stored for the current config dir. The docs describe no way to hold several sign-ins in one panel. | VERIFIED for the menu entries, `DOC-CC` vs-code.md; INFERRED for "replaces" and "no multi-account UI" (from the docs' per-directory login model and the absence of any such feature), High |

### 2.4 Segments

| Segment | Examples | Notes |
| --- | --- | --- |
| A. VS Code account managers using config-dir isolation | kuon, kahuecosta, DercasDrol, UniCorp, faisalsannan, leog, TysonCung, p10node, deskworthy, NOLANSARL, prasunroy, tundak, sairambkrishnan (through a `~/.claude` symlink) | Closest to our scope |
| B. Credential swappers (VS Code or CLI) | KrzysztofZander, michaelcummingsofficial, somshrestha, vishalguptax (account tab), claude-swap, ming86/cc-account-switcher, caam, agent-pool, Hiventiq | Conflict with our "never touch credentials" rule |
| C. Session/history browsers | agsoft, HizTam, es6kr, vishalguptax, ShahadIshraq, doorsofperception, SpecStory, omnilogue, claude-code-log, cc9s | Overlap with our session browser and resume features |
| D. Limit-rotation tools | claude-swap auto, agent-pool, Perpetual, ClaudeForever, uditgoyaludit, Symbioose | Compliance anti-pattern |
| E. Adjacent provider/config switchers | farion1231/cc-switch, many "API provider switchers" | Different problem (third-party endpoints) |

---

## 3. Product profiles (15)

### 3.0 Summary table

| # | Product (id / repo) | Type | Installs (Marketplace) / downloads (Open VSX) or stars | Rating (n) | Last update | License |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Claude Account Profiles (`kuon.claude-account-profiles`) | VS Code ext | 9 / not on Open VSX; 0 stars | not visible (0) | 2026-11-27 (0.7.0) | MIT |
| 2 | Multi-Account Switcher for Claude Code (`kahuecosta.claude-code-multi-account`) | VS Code ext | 527 / 744; 3 stars | 5.0 (2) | 2026-11-18 (1.3.0) | MIT |
| 3 | Claude Multi-Account Switcher (`KrzysztofZander.claude-code-account-switcher`) | VS Code ext | 1,572 / not on Open VSX; 4 stars | 5.0 (1) | 2026-10-01 (0.3.0) | MIT |
| 4 | Account Switcher for Claude Code (`faisalsannan.account-switcher-for-claude-code`) | VS Code ext | 1,231 / 1,201 (0.5.0); 3 stars | 1.0 (1) | 2026-08-01 (1.0.0) | MIT |
| 5 | Claude Code Profiles (`leog.claude-code-config-dir-patcher`) | VS Code ext | 1,003 / not on Open VSX; 4 stars | 5.0 (3) | 2026-11-30 (0.3.2) | MIT |
| 6 | Claude Parallel Accounts (`DercasDrol.claude-parallel-accounts`) | VS Code ext | 760 / not on Open VSX; 0 stars | not visible (0) | 2026-07-13 (1.3.2) | MIT |
| 7 | Claude Profiles (`UniCorp.claude-profiles`) | VS Code ext | 435 / not found; feedback repo only | 5.0 (3) | 2026-10-21 (1.2.0) | Proprietary |
| 8 | Claude Code Login & Account Switcher (`michaelcummingsofficial.claude-code-login-switcher`) | VS Code ext | 396 / 4,904; 0 stars | not visible (0) | 2026-11-15 (1.5.2) | MIT |
| 9 | Claude Code Manager (`vishalguptax.claude-manager`) | VS Code ext (all-in-one) | 2,990 / 86,085; 35 stars | 5.0 (3) | 2026-11-17 (2.21.1) | Apache-2.0 |
| 10 | Claude Code and Codex Assist (`agsoft.claude-history-viewer`) | VS Code ext (history) | 12,221 / 149,335; 45 stars | 3.8 (15); Open VSX 3.67 (3) | 2026-11-25 (0.8.5) | Proprietary EULA (manifest: "SEE LICENSE IN LICENSE") |
| 11 | Codex History Viewer (`hiztam.codex-history-viewer`) | VS Code ext (history) | 10,033 / 25,068; 49 stars | 4.9 (9) | 2026-12-02 (3.0.2) | MIT |
| 12 | Claude Code Sessions (`es6kr.claude-sessions`) | VS Code ext (history) | 11,507 / 95,783; 22 stars | 5.0 (2) | 2026-07-18 (0.4.12) | MIT |
| 13 | claude-swap / `cswap` (`realiti4/claude-swap`) | CLI + TUI + macOS menu bar | 5,083 stars, 550 forks | n/a | 2026-12-02 (v1.4.0) | MIT |
| 14 | CC Switch (`farion1231/cc-switch`) | Desktop app (Tauri/Rust), adjacent | 158,700 stars, 10,361 forks | n/a | 2026-12-02 (v4.0.47) | MIT |
| 15 | claude-code-profiles (`quinnjr/claude-code-profiles`) | CLI (shell function) | 109 stars, 15 forks | n/a | 2026-08-18 (v1.3.0) | MIT |

Sources: installs, ratings, dates and versions are VERIFIED (`MP-API`, `OVSX`, `GH`, High). Licenses come from `MP-MAN` and `GH` (VERIFIED, High). The agsoft EULA status is REPORTED in the author's reply to a review (`MP-REV`, Medium).

### 3.1 Claude Account Profiles: kuon (the locally installed competitor)

- **Links**: <https://marketplace.visualstudio.com/items?itemName=kuon.claude-account-profiles>, <https://github.com/kuon-bui/claude-mutil>
- **Type / stack**: VS Code extension. React and Tailwind webview, esbuild, vitest. Open PR #20 adds a `cca` terminal CLI (VERIFIED, `LOCAL-KUON` package.json; `GH` PR #20, High).
- **Adoption**: 9 installs. First published 2026-11-16. 0 GitHub stars, 0 issues, 1 open PR (VERIFIED, `MP-API`, `GH`, High).
- **Account isolation**: one config dir per profile under `~/.claude-profiles/<id>`, with "Default" being `~/.claude`. Each window gets its account because the extension sets `CLAUDE_CONFIG_DIR` in its own extension-host `process.env` synchronously during `activate()`. This only works if it activates before the official extension, hence `activationEvents: ["*"]`. After a switch it offers a window reload. It warns when `CLAUDE_CONFIG_DIR` is present in `claudeCode.environmentVariables` (REPORTED, `LOCAL-KUON` readme, changelog "apply profile … (processEnv)", PR #20 text, High; activation VERIFIED from manifest).
- **History sharing**: on by default for every profile, with no opt-out documented. `projects/`, `skills/`, `plugins/` and `commands/` are symlinks (junctions on Windows) to `~/.claude`. `settings.json` and `CLAUDE.md` are copied once at creation, because their spike found that Claude Code replaces those files atomically and breaks links (REPORTED, `LOCAL-KUON` readme, `KUON-SPIKE` step 7b, High).
- **UI**: an "Accounts" webview page in an editor tab or a sidebar view (it replaced a QuickPick in 0.5.0), a status bar item with a quota tooltip, and 6 commands. Profiles have colour and icon (REPORTED, changelog, High; views VERIFIED, manifest).
- **Quota**: it reads the usage that Claude Code caches in `.claude.json`, and refreshes it by running `claude -p /usage` with the profile's `CLAUDE_CONFIG_DIR`. This runs in the background when the cached value is older than 5 minutes, and for every account on demand. Its README says this run makes no model request (REPORTED, readme, High; the "no model request" claim is not verified). It reads the account email from `.claude.json` (REPORTED, changelog 0.2.0, High).
- **OS claims**: the README says 0.1.0 was checked by hand only on Windows 11, and macOS and Linux were not yet tried (REPORTED, readme, High).
- **Complaints**: none public. There are no issues or reviews (VERIFIED, `GH`, `MP-API`).
- **Security / privacy**: wildcard activation. Periodic `claude -p` runs; if the working directory is a project, a `-p` run executes project hooks without a trust prompt according to the docs (risk INFERRED, Medium, because the cwd is unknown). Deleting a profile leaves its macOS Keychain item (REPORTED, readme). No telemetry dependency appears in the manifest (VERIFIED, `LOCAL-KUON`). The open PR moves the profile list and bindings into a shared `~/.claude-profiles/state.json` that is not locked (REPORTED, PR #20 "known follow-ups").
- **Compliance**: Low to Medium. It handles no credentials. Always-on global history sharing can mix company and personal conversations (INFERRED, Medium).
- **Namespace collision**: `~/.claude-profiles` is also used by faisalsannan and prasunroy (REPORTED, their READMEs; collision INFERRED, High).

### 3.2 Multi-Account Switcher for Claude Code: kahuecosta (the most complete competitor)

- **Links**: <https://marketplace.visualstudio.com/items?itemName=kahuecosta.claude-code-multi-account>, <https://github.com/Kahuecosta/account-switcher-for-claude-code>, also on Open VSX.
- **Account isolation**: one config dir per account under `~/.claude-accounts/<id>`. The extension applies it synchronously in each window's extension host before Claude Code starts (manifest activation `"*"`), and integrated terminals get it through the environment variable collection. "Switch without reload" briefly adds and then removes an entry in `claudeCode.environmentVariables` so the official extension re-reads `CLAUDE_CONFIG_DIR`. Experimental per-chat accounts work by setting `claudeCode.claudeProcessWrapper` to a launcher script (macOS, Linux and WSL only). Besides claude.ai logins it supports `claude setup-token` tokens, API keys, Bedrock and Vertex, with secrets kept in SecretStorage (REPORTED, `MP-README`, High).
- **History**: isolated by default. An optional "share history across accounts" merges every account's history into `~/.claude`, with each change journaled and rolled back on failure, and backups of the last 10 operations. "Shared vs Isolated profile" links configuration items (settings, CLAUDE.md, agents, skills…) but never login data. "Continue in…" copies a conversation, with its subagent files and checkpoints, into another account under a new session id (REPORTED, `MP-README`, High).
- **UI**: status bar, QuickPick, an Activity Bar webview view (`claudeAccounts.panel`) plus an Explorer tree view (`claudeAccounts.accounts`), a walkthrough, a keybinding, 30 commands, URI links that ask for confirmation, and a public extension API (REPORTED; views, walkthrough and command count VERIFIED, `MP-MAN`, High).
- **Diagnostics**: a "Diagnose" report that runs `claude auth status` for every account (REPORTED, High).
- **OS claims**: macOS, Linux, Windows (junctions, and hard links as a fallback for files), WSL, Remote-SSH, Dev Containers and Codespaces. Per-chat accounts do not work on Windows (REPORTED, High).
- **Quality signals**: 18 files under `test/` (16 `*.test.js` files plus helpers and fixtures). CI includes CodeQL, OpenSSF Scorecard, dependency review and release. It has SECURITY.md, and releases ship SHA256SUMS plus GitHub build-provenance attestations. UI is localized in de, es, fr, ja, pt-BR and zh-CN (VERIFIED, `GH` tree; attestations REPORTED in README, High). Declares `untrustedWorkspaces: limited`. Settings that affect folders or Claude Code settings are honoured only from user settings (VERIFIED manifest; REPORTED README).
- **Complaints / bugs**: #2, history stays per account even with relink (by design, clarified by the maintainer). #10, switching back to Default did not reload (closed). #15 (open), with shared history a usage limit can be attributed to the wrong account (REPORTED, `GH`, High).
- **Security / privacy**: wildcard activation. It reads `subscriptionType` and `rateLimitTier` from the credentials file, and `oauthAccount` and cached usage from `.claude.json`. It stores setup tokens and API keys in SecretStorage. It writes to user settings (`claudeCode.environmentVariables` toggling, `claudeProcessWrapper`) and to Claude's `settings.json` (`statusLine` wrapper for "live quota"). An opt-in Gravatar lookup sends an email hash. No telemetry (REPORTED, README "Privacy and security", High).
- **Compliance**: Medium to High. `claudeAccounts.onUsageLimit` defaults to `suggest`, which offers to move the conversation to "the account with the most quota left", and `switch` does it automatically. `quotaThreshold` (95%) is meant to switch "before Claude Code refuses requests" (REPORTED, README settings table, High). It also stores tokens.

### 3.3 Claude Multi-Account Switcher: KrzysztofZander

- **Links**: <https://marketplace.visualstudio.com/items?itemName=KrzysztofZander.claude-code-account-switcher>, <https://github.com/KrzysztofZander/claude-account-switcher>
- **Account isolation**: **credential swapping**. It swaps the contents of `~/.claude/.credentials.json` (keeping a `.bak` for undo) and the cached `oauthAccount` in `~/.claude.json`. Saved accounts live in VS Code SecretStorage. It refreshes OAuth tokens itself while holding Claude Code's own refresh lock files, and writes each rotation back to every local copy. "Independent account windows" use generated `.code-workspace` files plus per-account config dirs under the extension's storage (REPORTED, `MP-README`, High).
- **History**: one `~/.claude` (follows from the swap model, INFERRED, High).
- **UI**: webview sidebar panel, status bar, QuickPick (VERIFIED views, `MP-MAN`; REPORTED, High).
- **OS claims**: Windows and Linux (file-based credentials). The macOS Keychain is "not supported yet" (REPORTED, High).
- **Network**: unofficial `api.anthropic.com/api/oauth/usage` and `/api/oauth/profile`, plus token refresh (REPORTED, High).
- **Complaints**: issue #3 (cannot change email or organization, open) and #4 (second account not visible, closed). The only review is a 5-star "code review of 0.1.0 is non-malicious" (REPORTED, `GH`, `MP-REV`, High).
- **Security / privacy**: keeps copies of access and refresh tokens, writes credential files, and depends on unofficial endpoints. Its "Say Hi" command runs `claude -p "Hi"` (Haiku by default) on inactive saved accounts, which sends model requests (REPORTED, High). The README shows `claudeCode.environmentVariables` inside a generated workspace file, but that setting is machine-scoped and VS Code ignores machine-scoped values outside user or remote settings, so this path may not work as described (INFERRED, Medium; `DOC-VSC` contribution-points scope table, VERIFIED).
- **Compliance**: High. It stores and refreshes Claude.ai OAuth tokens, which conflicts with "may not collect, store, or intermediate Claude.ai credentials or session tokens" (VERIFIED quote, `DOC-CC`). Its "Why" section is about switching when one account "runs out of usage", and warm-up prompts are automated access (INFERRED, Medium).

### 3.4 Account Switcher for Claude Code: faisalsannan

- **Links**: <https://marketplace.visualstudio.com/items?itemName=faisalsannan.account-switcher-for-claude-code>, <https://github.com/FaisalSannan/account-switcher-for-claude-code>
- **Account isolation**: v1.0 runs one live config dir per account under `~/.claude-profiles/<Name>/`. With consent, a shell wrapper is set as `claudeCode.claudeProcessWrapper`, and for every new Claude process it picks a directory by checking, in order: an existing `CLAUDE_CONFIG_DIR`, `CLAUDE_PROFILE`, a `.claude-profile` file in the folder or a parent, the longest prefix match in `map.conf`, and finally the default. v0.x swapped whole `~/.claude` snapshots (REPORTED, `MP-README`, High).
- **History**: isolated per account by design (REPORTED, High).
- **UI**: status bar, QuickPick and 9 commands. No views (VERIFIED, `MP-MAN`).
- **OS claims**: routing needs a POSIX shell (Linux, macOS, code-server, WSL). On plain Windows `CLAUDE_CONFIG_DIR` has to be set by hand (REPORTED, High).
- **Complaints / bugs**: the only review (1 star, 2026-09-22) says history was silently split across three directories (11 conversations, 53 MB, a full day's session "missing"), and that uninstalling left `claudeCode.claudeProcessWrapper` pointing at a deleted script so Claude Code would not start (REPORTED, `MP-REV`, High). Open issues: #3 (on macOS 0.5 swapped files but not the Keychain login), #4 (**shell injection**: the window-scoped `profilesRoot` setting is pasted unescaped into generated shell scripts, so a repo's `.vscode/settings.json` can plant code that runs at every later Claude launch once folder routing is on), #6 (history split), #7 (orphaned wrapper after uninstall) (REPORTED, `GH`, High). `profilesRoot` is indeed declared without a scope, so it gets the default `window` scope, which makes the #4 vector plausible (VERIFIED, `MP-MAN` and `DOC-VSC` contribution-points, High). The report says no trust action is needed, but the manifest declares no `capabilities.untrustedWorkspaces`, and VS Code keeps such an extension disabled in Restricted Mode until the folder is trusted. So the exploit most likely needs the victim to trust the repository (or to have Workspace Trust turned off) (INFERRED from `DOC-VSC` workspace-trust, Medium). That is a low bar, so the lesson stands.
- **Security / privacy**: the RCE vector (#4) is open as of the snapshot. Login snapshots copy `.credentials.json` and `.claude.json` into `_backups/`. A routing log is kept (REPORTED, High).
- **Compliance**: Medium (credential copies in backups). The README reminds users to follow Anthropic's terms (REPORTED).

### 3.5 Claude Code Profiles: leog (claude-code-config-dir-patcher)

- **Links**: <https://marketplace.visualstudio.com/items?itemName=leog.claude-code-config-dir-patcher>, <https://github.com/leog/claude-code-config-dir-patcher-vscode>
- **Account isolation**: one account per **VS Code profile**. The switcher writes `claudeCode.environmentVariables` (`CLAUDE_CONFIG_DIR`) into the current VS Code profile's user settings. It also **patches Anthropic's `extension.js` on disk** so the extension process itself honours the directory for auth, history and the `~/.claude/ide` lock. It keeps a `.bak` next to the file and re-applies the patch after updates. "New profile from current login" copies `settings.json` and, where present on disk, `.credentials.json` (REPORTED, `MP-README`, High).
- **Why it patches**: the README says the official extension applied `claudeCode.environmentVariables` only to spawned processes, while its own storage helpers read `process.env.CLAUDE_CONFIG_DIR` directly. A 2026-07-22 comment on #55621 describes the same single-root resolution in 2.1.217 (REPORTED, Medium; it may be out of date given the established fact that the official extension refreshes hosts when that setting changes).
- **History**: isolated per profile.
- **UI**: status bar and QuickPick (4 commands).
- **Complaints**: no public issues. The changelog shows the patch breaking on upstream changes (2.1.311, 2.1.332) (REPORTED, High).
- **Security / privacy**: changes another publisher's code, which is a fragility and integrity risk; the README itself warns it "may not be accepted by every extension marketplace". It sends Sentry error reports and `extension.installed` / `profile.switched` events whenever VS Code telemetry is on, because its own `analytics.enabled` setting defaults to `true` (REPORTED behaviour; default value and the `@sentry/core` 10.52.0 dependency VERIFIED, `MP-MAN`, High). `autoPatch` also defaults to `true`, so the patch is applied without a separate opt-in (VERIFIED, `MP-MAN`). Opt-in usage polling reads each profile's Keychain item or `.credentials.json` and sends the token to `api.anthropic.com` every 5 minutes (REPORTED, High).
- **Compliance**: High (modifies Anthropic software and reads tokens) (INFERRED from `DOC-CC` integrity and credential language, Medium).

### 3.6 Claude Parallel Accounts: DercasDrol

- **Links**: <https://marketplace.visualstudio.com/items?itemName=DercasDrol.claude-parallel-accounts>, <https://github.com/DercasDrol/claude-parallel-profiles>
- **Account isolation**: each window gets its account through extension-host `process.env` with `"*"` activation. Account stores (`~/.claude-<name>`) are **copied, tokens included**, into per-window working copies (`~/.claude-windows/<hash>`). It strips `CLAUDE_CONFIG_DIR` from `claudeCode.environmentVariables` and `terminal.integrated.env`, and mirrors the last-used account into `~/.claude` so plain Claude Code keeps working if the extension is gone (REPORTED, `MP-README`, High).
- **History**: **always shared** through `~/.claude-shared` symlinks; the `sharedHistory` toggle existed up to 1.2.7 and was then removed. The uninstall script moves history back into `~/.claude` (REPORTED, High). The README itself says the same project open in two windows under different accounts can resume the same conversation and fork it (REPORTED, High).
- **UI**: a status bar item with a hover card. No settings (VERIFIED, `MP-MAN`).
- **OS claims**: Linux only (including WSL, Remote-SSH and containers). It stays inert on macOS and Windows (REPORTED, High).
- **Security / privacy**: duplicates tokens across directories. "Forget" deletes tokens and scans the process list to stop `claude` processes. It edits user settings. It declares `untrustedWorkspaces: limited` and does not support virtual workspaces (VERIFIED, `MP-MAN`). It claims no network code at all (REPORTED).
- **Compliance**: Medium to High. Its marketing mentions "a second Pro for when the first hits its limits" and continuing the same conversation after a limit (REPORTED, High). It copies tokens.

### 3.7 Claude Profiles: UniCorp (proprietary)

- **Links**: <https://marketplace.visualstudio.com/items?itemName=UniCorp.claude-profiles>, feedback repo <https://github.com/UniCorpInc/claude-profiles-feedback> (no source code)
- **Account isolation**: per-window `CLAUDE_CONFIG_DIR` for the panel and new terminals (`"*"` activation). "Main" means no variable is set; other accounts use `~/.claude-<Name>`. It detects "locked windows", where `CLAUDE_CONFIG_DIR` sits in `claudeCode.environmentVariables`, and offers to remove it. An optional `manageSymlink` repoints `~/.claude` itself (REPORTED, `MP-README`, High; activation VERIFIED).
- **History**: opt-in **per-folder** sharing. Memory is shared by writing `autoMemoryDirectory` into the repo's `.claude/settings.local.json`, hidden through `.git/info/exclude`. Conversations from the last 30 days are copied between accounts while a window has the folder open. When copies differ, the longer copy wins and the other is backed up. Memory conflicts can be reviewed side by side (REPORTED, High). `autoMemoryDirectory` is a real setting, honoured from project or local settings only under the workspace trust rule (VERIFIED, `DOC-CC` settings-reference.md, High).
- **UI**: a keyboard-accessible webview panel in the Activity Bar, a coloured status bar item and 27 commands (VERIFIED, `MP-MAN`; REPORTED).
- **OS claims**: macOS, Windows and Linux paths are documented. Shell aliases are offered on macOS and Linux (REPORTED).
- **Complaints**: none public. The three 5-star reviews include one that praises picking up an unfinished task after hitting a limit (REPORTED, `MP-REV`).
- **Security / privacy**: closed source under a proprietary licence. On request it edits shell startup files (with a backup) and writes `.claude/settings.local.json` into repos. Claims no telemetry (REPORTED).
- **Compliance**: Medium to High. "Continue with another account" is offered when a limit is hit (`offerContinue: ask`), and the listing's first paragraph sells exactly that (REPORTED, High).

### 3.8 Claude Code Login & Account Switcher: michaelcummingsofficial

- **Links**: <https://marketplace.visualstudio.com/items?itemName=michaelcummingsofficial.claude-code-login-switcher>, <https://github.com/michaelcummingsofficial/claude-code-login-switcher>
- **Account isolation**: **credential swapping**, done directly in the macOS Keychain through the `security` CLI or in `.credentials.json` on other systems. Saved tokens go into Keychain items named per account (macOS) or SecretStorage. An optional "workspace" scope gives each account a login folder under `~/.claude-accounts/logins/<id>` that links back to the real config dir. Switching restarts the extension host (REPORTED, `MP-README`, High). It activates on the official panel's view and webview events (VERIFIED, `MP-MAN`).
- **History**: one shared history (REPORTED).
- **UI**: status bar, QuickPick, 10 commands. It warns 3 days before a login expires (REPORTED).
- **OS claims**: macOS, Linux, Windows and remote windows. On Windows, links need Developer Mode (REPORTED).
- **Quality signals**: 76 test files, build and release CI, SECURITY.md (VERIFIED, `GH` tree).
- **Security / privacy**: reads and writes Keychain items that belong to Claude Code and copies tokens. Opt-in usage polling sends the access token to `api.anthropic.com`. Restarting the extension host affects every extension in the window (REPORTED, High).
- **Compliance**: High (credential storage and handling) (INFERRED from `DOC-CC`).

### 3.9 Claude Code Manager: vishalguptax (all-in-one)

- **Links**: <https://marketplace.visualstudio.com/items?itemName=vishalguptax.claude-manager>, <https://github.com/vishalguptax/claude-code-manager>
- **Scope**: session browser (resume, continue, fork, rename, delete, import, export, archive, bulk actions), checkpoint diff and restore, prompt-history search, memory browser, MCP, hooks, plugins and skills management, permissions editor, usage statistics, and an **account switcher** (REPORTED, `MP-README`, High).
- **Account isolation**: credential snapshots. Saved profiles in `~/.claude/manager-accounts/<slug>/` hold copies of `~/.claude.json` and `~/.claude/.credentials.json`, which contain plaintext OAuth tokens (REPORTED, README FAQ, High).
- **History**: reads the single `~/.claude` and resumes in a terminal or in the official extension tab (REPORTED).
- **UI**: Preact webview sidebar with a strict CSP (`connect-src 'none'` claimed), a status bar chip, a QuickPick account switch and a welcome tour. It also has "Run Diagnostics" and "Export/Import Brain" backup commands (VERIFIED commands, `MP-MAN`; REPORTED CSP).
- **Editors**: VS Code, Cursor, Windsurf, Kiro, Antigravity, VSCodium, Codespaces, Gitpod (REPORTED).
- **Quality signals**: 256 test files, CI with CodeQL (VERIFIED, `GH` tree).
- **Security / privacy**: zero telemetry is claimed. Weaknesses: plaintext token copies; opt-in `SessionStart` hook and status-line tap that change Claude settings; destructive actions on sessions and memory (REPORTED, High).
- **Compliance**: Medium to High (token copies).

### 3.10 Claude Code and Codex Assist: agsoft (history leader, freemium)

- **Links**: <https://marketplace.visualstudio.com/items?itemName=agsoft.claude-history-viewer>, <https://github.com/yashagldit/Claude-Code-History-VSCode> (issues and assets; the source is not open)
- **Scope**: history for nine assistants, a local SQLite index, diffs, cost and quota analytics, an MCP server that exposes history to agents, and resume into a terminal, the desktop app or VS Code. It can scan several Claude directories (`claude-history.claudeDirectory`, `claudeChatDirectories` settings) (REPORTED; settings VERIFIED, `MP-MAN`).
- **Business model**: free tier plus Pro. Reviewers describe a 7-day free history window and paywalled export ($3.99/month or $29.99 one-time per a 2026-03 review). The author's replies confirm the 7-day window and point to `ccassist.dev` for pricing (REPORTED, `MP-REV`, Medium).
- **Complaints**: 1 star, undisclosed paywall (2026-03, 2026-05). 1 star, a source transcript vanished while the extension still showed its copy; the author says deletion requires explicit confirmation and removed a permanent-unlink fallback. 1 star, licence mislabelled as Apache earlier. 3 stars, a device ping (hostname, OS, device id) at startup and every 30 minutes that cannot be turned off, and error reports containing home-directory paths (REPORTED, `MP-REV`, High that these were posted). GitHub issues #20 (ping, open) and #21 (unredacted stack traces, open). Closed issues: #18 (local MCP endpoint did not enforce its auth token) and #19 (a backend response could switch on a cloud-stats opt-in) (REPORTED, `GH`, High).
- **Security / privacy**: telemetry and check-ins, a second copy of chat content in SQLite, a local MCP server, and delete commands (REPORTED).
- **Compliance**: consumer-protection and privacy risk rather than Anthropic ToS risk (INFERRED, Medium).

### 3.11 Codex History Viewer: HizTam

- **Links**: <https://marketplace.visualstudio.com/items?itemName=hiztam.codex-history-viewer>, <https://github.com/HizTam/codex-history-viewer>
- **Scope**: Codex, Claude Code and Antigravity history. Five TreeViews plus webview panels, regex search, tags, notes, pins, handoff prompts, import/export, and a very large command surface (488 contributed commands) (VERIFIED counts, `MP-MAN`; REPORTED features).
- **Resume**: through the official extension or a CLI command prepared in a new terminal, which the user runs by pressing Enter. The README notes that extension resume passes only the conversation id, and the official extension looks it up in **its own** history location (REPORTED, High). That matters for cross-account resume.
- **Localization**: en and ja (VERIFIED, `GH` tree).
- **Complaints / bugs**: #23, the extension host crashed after indexing large histories. #21, search failed once the index passed about 512 MB (a V8 string-length limit). The reporter had about 9 GB of Codex sessions, 9,656 sessions and a 2.5 GB index. Both issues are closed: the maintainer shipped streaming fixes in 2.20.1 (2026-11-07) and 2.20.2 (2026-11-10), and the reporter confirmed them. Reviewers ask for rename and for search terms to carry into the session view (REPORTED, `GH`, `MP-REV`, High).
- **Security / privacy**: local only. The README warns that archive, delete and import can change local files (REPORTED). No tests or CI in the repo (VERIFIED, `GH` tree).
- **Compliance**: Low.

### 3.12 Claude Code Sessions: es6kr

- **Links**: <https://marketplace.visualstudio.com/items?itemName=es6kr.claude-sessions>, <https://github.com/es6kr/claude-code-sessions>
- **Scope**: a TreeView of projects and sessions, a JSONL custom-editor preview, and resume in the internal terminal, an external terminal or the official extension. It can rename, delete and move sessions between projects, delete individual messages, split sessions and bulk-clean empty ones. "Open Web UI" runs the npm package `@claude-sessions/web` through `npx` unless a local path is configured (REPORTED, `MP-README`; setting VERIFIED, `MP-MAN`).
- **Quality signals**: 55 test files and five CI workflows (VERIFIED, `GH` tree). 9 open issues, mostly development chores (REPORTED).
- **Security / privacy**: transcripts can be changed in place. Fetching and executing a package at runtime through `npx` is a supply-chain and network risk (INFERRED, Medium).
- **Compliance**: Low.

### 3.13 claude-swap (`cswap`): realiti4 (top CLI)

- **Links**: <https://github.com/realiti4/claude-swap> (PyPI package `claude-swap`)
- **Account isolation**: (a) swaps the default login's credentials (Keychain on macOS, file elsewhere; backups in `~/.claude-swap-backup` or the XDG data directory); (b) "session mode" `cswap run N` starts an account in its own profile directory for one terminal only; (c) `cswap map` binds folders to accounts (REPORTED, README, High).
- **History**: shared by default in session mode since 0.30, after #239 showed that `/resume` listed only the active account's conversations. `--no-share-history` opts out (REPORTED, `GH`, High).
- **Auto-switching**: `cswap auto` switches when the 5-hour or 7-day window reaches a threshold (default 90%). Strategies are `best`, `weekly-first`, `consume-first` and `priority-consume-first`. There is cron support and a menu-bar auto-switch (off by default) (REPORTED, High).
- **Other**: plaintext JSON export/import of credentials, multi-machine notes, and opt-in 1-token "probe" requests to read usage for setup tokens (REPORTED, High).
- **Complaints**: #189, adding an account killed other accounts' refresh tokens (several reporters on Windows, Linux and Ubuntu). #44, 401 after a switch. #565, Claude Desktop rewrites `oauthAccount` in `~/.claude.json`, which mislabelled credentials and backed one account's login into another's slot. #580, continuing a conversation under another organization drops its earlier "thinking". #31, users ask whether this can get them banned (REPORTED, `GH`, High).
- **Compliance**: High (automated limit rotation, credential storage and export). The maintainer's reply in #31 says they use two accounts "to manage session limits" (REPORTED).

### 3.14 CC Switch: farion1231 (adjacent, huge mindshare)

- **Links**: <https://github.com/farion1231/cc-switch> (official site per README: ccswitch.io)
- **Scope**: a desktop app (Tauri/Rust) for Windows, macOS and Linux that switches **API providers and relays** for Claude Code, Claude Desktop, Codex, Gemini CLI and others. It also offers local routing and aggregation, MCP/skills/prompts management, a session manager (reading view, search, bulk delete, copy a resume command) and usage statistics. Official Claude login is a single "Claude Official" provider; there is no multi-account isolation (REPORTED, README, High). i18n covers de, en, ja, ko, ru, tr, zh and zh-TW; 385 test files; CI (VERIFIED, `GH` tree).
- **Compliance**: the README's sponsor section promotes relay services, including one offering "official channels" for Claude Code at a fraction of list price (REPORTED, High). That conflicts with the docs' ban on intermediating or reselling subscription usage (INFERRED, Medium). Our product should not integrate with or recommend relays.
- **Relevance**: shows strong demand for one place to manage config, sessions and usage across agent CLIs.

### 3.15 claude-code-profiles: quinnjr (pure config-dir CLI)

- **Links**: <https://github.com/quinnjr/claude-code-profiles>
- **Account isolation**: each profile is a complete, isolated `CLAUDE_CONFIG_DIR` under the XDG data directory or `%LOCALAPPDATA%`. A `claude()` shell function wrapper (bash/zsh, PowerShell, cmd) and opt-in per-directory `.claude-profile` auto-switching. Shared items use symlinks or Windows junctions. No token handling (REPORTED, README, High).
- **Quality**: CI workflows but no tests in the repo (VERIFIED, `GH` tree).
- **Compliance**: Low. This is the officially documented pattern, packaged as a tool.

---

## 4. Other products found (long tail, not analyzed in depth)

All were found through `MP-API`, `OVSX` or `GH`. Numbers are VERIFIED (High). Mechanism notes come from READMEs (REPORTED, Medium to High).

| Product | Type | Installs / stars | Mechanism / notable risk |
| --- | --- | --- | --- |
| sairambkrishnan.claude-code-profile-switcher | VS Code | 4,956 | Added during verification: the most-installed dedicated Claude Code account switcher (one release, 1.0.0 of 2026-04-02; no ratings; no repository link; not on Open VSX). Makes `~/.claude` a symlink to the chosen account dir (defaults `~/.claude-work`, `~/.claude-personal`), sets `CLAUDE_CONFIG_DIR` for integrated terminals, reloads the window, and offers to append aliases that run `ln -sf` to `.zshrc`/`.bashrc`; macOS, Linux and WSL only (REPORTED, `MP-README`). `onStartupFinished` activation; declares `claudeProfileSwitcher.profiles` and `claudeProfileSwitcher.symlinkPath` plus the commands `claudeProfileSwitcher.switchProfile` and `claudeProfileSwitcher.setupProfiles`, the same IDs that UniCorp contributes (VERIFIED, `MP-MAN`) |
| TranHoaiHung.agent-pool | VS Code | 108 | Auto-switch **on by default** at 95% (`agentPool.autoSwitch.enabled` default `true`, VERIFIED `MP-MAN`); parks tokens in SecretStorage and renews them itself; `"*"` activation. Its default mode gives VS Code one shared slot (`~/.agent-pool/claude-vscode`) and swaps the login inside it, so only the first switch needs a reload; per-window `process.env` is used only for its "account groups" (REPORTED, `MP-README`) |
| SakethSripada.perpetual-for-vscode | VS Code (platform-specific packages) | 119 | Continues a task on the next ready account when a limit is hit, across Claude and Codex |
| aamiramin.claudeforever | VS Code | 1,103 | Collects claude.ai `sessionKey` cookies; rotates accounts "closer to unlimited usage"; its own chat client |
| zayaan-dev.claude-account-switcher | VS Code | 431 | Asks users to paste the claude.ai `sessionKey` cookie; unofficial web API; `autoLogout` (default `true`) sends `/logout` to Claude Code terminals; `manageClaudeCodeEnv` (default `true`) writes `ANTHROPIC_API_KEY` into Claude Code env settings (defaults VERIFIED, `MP-MAN`) |
| somshrestha.somshrestha-claude-account-switcher | VS Code | 462 | Swaps `.credentials.json` and `.claude.json`; token profiles stored as plaintext JSON under `~/.claude/account-switcher/`; Windows and Linux |
| prasunroy.claudecode-switcher | VS Code | 705 | `claudeProcessWrapper` plus `map.conf` (also under `~/.claude-profiles`); everything except the login linked to `~/.claude`; pitch: "rate limit hit? switch, keep going" |
| tundak.claude-code-profile-manager | VS Code | 516 | One account per VS Code profile; restores a `~/.claude.json` snapshot on activation; issue #1: sidebar keeps the old account |
| TysonCung.cc-config-switcher | VS Code | 332 | Per-window `process.env`, `"*"` activation; CI includes a Claude Code compatibility workflow |
| NOLANSARL.claude-code-account-switch | VS Code (macOS only) | 141 | Wrapper routing; reads Keychain OAuth tokens for usage and refreshes them itself |
| p10node.claude-account-switch | VS Code | 103 | Config dirs with everything except the login linked; README says not to use it to share accounts or get around usage limits |
| deskworthy.claude-code-multi-account-shared-history | VS Code | 6 | Never reads credentials; shares history through links; copies MCP servers through the official CLI |
| Hiventiq.hiventiq-byok | VS Code | 107 | Opt-in auto-switch; renews tokens itself |
| uditgoyaludit.claude-code-account-switcher-auto-switch-on-limit | VS Code | 7 | "Auto-Switch on Limit" in the listing name |
| ShahadIshraq.vscode-claude-sessions | VS Code | 1,658 | Sessions explorer; one-click resume **with `--dangerously-skip-permissions`**; permanent delete |
| doorsofperception.claude-code-history ("Session Trail") | VS Code | 4,402 | Local only, no telemetry; resume is in a $5 one-time Pro tier |
| SpecStory.specstory-vscode | VS Code | 25,871 (104,811 Open VSX) | Saves and exports AI chat history; cloud sync and share links; usage data collection on by default (opt-out); Sentry and PostHog dependencies (VERIFIED `MP-MAN`) |
| ming86/cc-account-switcher | CLI (bash) | 451 stars | Keychain or file credential swap; backups in `~/.claude-switch-backup` |
| Dicklesworthstone/coding_agent_account_manager (caam) | CLI (Go) | 217 stars | Backs up and restores auth files for many CLIs; framed around switching when limits hit |
| Symbioose/claude-account-switcher | macOS menu bar | 104 stars | Claude Code and Codex accounts; auto-switch at limits |
| SaladDay/cc-switch-cli | CLI | 5,652 stars | CLI version of CC Switch |
| jhlee0409/omnilogue (formerly claude-code-history-viewer) | Desktop and web | 2,345 stars | Multi-assistant history browser |
| daaain/claude-code-log | CLI (Python) | 1,278 stars | Transcript JSONL to HTML or Markdown |
| kincoy/cc9s | TUI (Go) | 67 stars | Session browse, search and clean-up |
| edimuj/claude-rig | CLI (Go) | 10 stars | Profiles side by side, choosing what to isolate or share |
| Tools mentioned in official issue threads (not analyzed): Leadcode, claude-nonstop, cam, Agent Guild, WorkBridge | various | n/a | Self-promotion in #20131, #30031, #55621 |

---

## 5. Isolation mechanisms in the wild

| Mechanism | Who | How it works | Strengths | Weaknesses and risks | Fit with official guidance |
| --- | --- | --- | --- | --- | --- |
| **Extension-host `process.env` per window** | kuon, kahuecosta, DercasDrol, UniCorp, TysonCung, deskworthy, agent-pool (account groups only) | Set `CLAUDE_CONFIG_DIR` in the window's extension host before the official extension starts its CLI; terminals through the env collection | Per window; no global settings; uses the documented variable | Needs early (`"*"`) activation to win the race with the official extension, which activates on `onStartupFinished` or, earlier, on `onWebviewPanel:claudeVSCodePanel` when a Claude tab is restored (REPORTED, `KUON-SPIKE`, DercasDrol README; activation events are an established fact); switching needs a reload, or a settings-toggle trick (kahuecosta); affects every extension in that host (REPORTED kahuecosta limitation) | High (documented variable) |
| **Repointing the `~/.claude` symlink** | sairambkrishnan (default), UniCorp (`manageSymlink`, off by default) | Turn `~/.claude` into a symlink to the chosen account dir | Plain `claude` and tools that hard-code `~/.claude` follow | Global: every window and terminal flips at once; replaces the user's real `~/.claude` with a link; shell aliases also run `ln -sf` (REPORTED, READMEs) | Low (not the documented pattern) |
| **`claudeCode.environmentVariables`** | leog (per VS Code profile), early NOLANSARL, user workaround in #55621 | Write `CLAUDE_CONFIG_DIR` into user settings | Officially read by the extension, which also refreshes its hosts when it changes | Machine scope means one value for every window of that VS Code profile and it overrides `process.env` ("locked windows") (VERIFIED scope, established facts; REPORTED effects) | Medium |
| **`claudeProcessWrapper` routing script** | faisalsannan, prasunroy, NOLANSARL, kahuecosta (per-chat) | A wrapper picks a dir for each new process | Per process and per folder; no reload for new chats | Orphaned setting breaks Claude Code after uninstall (review, #7); shell injection (#4); `.cmd`/`.bat` wrappers fail on Windows because the SDK spawns without a shell, giving EINVAL (REPORTED, `KUON-SPIKE`); the official extension changes behaviour under a wrapper (VERIFIED, `DOC-CC`) | Low to Medium |
| **Patching the official extension** | leog | Edit `extension.js` | Panel fully follows the dir | Breaks on updates; integrity; marketplace risk | Low |
| **Credential swapping** | KrzysztofZander, michaelcummings, somshrestha, vishalguptax, claude-swap, ming86, caam, agent-pool, Hiventiq, NOLANSARL | Copy tokens into and out of the live login | Single history; works with tools that hard-code `~/.claude` | Single-use refresh tokens go stale (REPORTED widely; VERIFIED for refresh tokens in `DOC-CC` env-vars "A refresh token works once"); macOS Keychain complexity; plaintext copies; `/logout` revokes saved copies | Conflicts with the docs' credential rule |
| **Session-cookie collection** | zayaan-dev, aamiramin | User pastes the claude.ai cookie | none | Explicitly disallowed: "may not collect, store, or intermediate Claude.ai credentials or session tokens" (VERIFIED, `DOC-CC`) | Prohibited |
| **VS Code profile per account** | leog, tundak; workaround in #55621 | Bind via profile settings | Native separation | Heavy: profiles also split extensions and UI state; no per-folder binding | Medium |
| **Separate VS Code instances or containers** | workarounds in #55621 | `--user-data-dir`, Dev Containers | Strong isolation | Poor ergonomics | High |

---

## 6. History-sharing approaches in the wild

| Approach | Who | Problems seen or likely |
| --- | --- | --- |
| Isolated (side effect of config-dir isolation) | faisalsannan, leog, kahuecosta (default), quinnjr | Users think history was lost (1-star review; FaisalSannan#6; Kahuecosta#2; claude-swap#239) (REPORTED, High) |
| Global links of `projects/` and related folders (always on, or on by default) | kuon (default, no opt-out), DercasDrol (forced), prasunroy, p10node, deskworthy, claude-swap session mode | Mixes company and personal data; concurrent resume forks a conversation (DercasDrol README, "Limitations"); cross-organization thinking loss (claude-swap#580) (REPORTED). A user asked, from reading kahuecosta's code, whether its limit detector can charge a limit to the wrong account when `projects/` is shared (Kahuecosta#15, open, not reproduced) (REPORTED, Low). Every account's own `cleanupPeriodDays` sweep runs over the shared transcripts, so the shortest retention wins; a project's settings can also set the key (INFERRED from `DOC-CC` semantics, Medium) |
| Optional global merge with journal and rollback | kahuecosta | Not per project; no preview documented |
| Per-folder copy synchronization | UniCorp | 30-day window; "longer copy wins" conflict rule; writes into the repo's `.claude/settings.local.json` |
| Fork or copy one conversation into another account | kahuecosta "Continue in…", UniCorp "Continue with" | New session id; organization boundaries ("some conversations can't move between organizations", UniCorp README) (REPORTED) |
| Single history because the login is swapped | credential swappers | Inherits every credential-swap risk |
| Viewers that read several roots | agsoft (`claudeChatDirectories`), HizTam (`sessionsRoot`) | Resume through the official extension only finds sessions in the **current** config dir (HizTam README, REPORTED) |

---

## 7. Feature comparison matrix versus planned scope

Legend: **Y** = yes, **P** = partial, **N** = no, **?** = not documented, **n/a** = not applicable. AWM is planned scope, not shipped. Cells for competitors are REPORTED from READMEs and manifests (Medium to High). Tests, CI, localization and Workspace Trust declarations are VERIFIED from manifests and GitHub file trees (High). Test counts are approximate and depend on the counting rule: most figures below count all files under a top-level `test/` or `tests/` folder (helpers and fixtures included). Counting only `*.test.*` files on 2026-12-02 gave, for example, kahuecosta 16, kuon 16, michaelcummings 68, claude-swap 59 and vishalguptax 349.

### 7.1 VS Code account managers

| Feature | AWM (planned) | kuon | kahuecosta | KrzysztofZander | faisalsannan | leog | DercasDrol | UniCorp | michaelcummings |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Accounts (multiple) | Y (config dirs; register existing) | Y | Y (also API key, Bedrock, Vertex) | Y (saved logins) | Y | Y (per VS Code profile) | Y (auto-saved by email) | Y | Y (saved logins) |
| Verify via official CLI | Y (`claude auth status`) | N (reads `.claude.json`) | Y (Diagnose) | N (HTTP profile endpoint) | ? | N | Y | ? | Y |
| Workspace binding | Y | Y (per folder) | Y (per repo by git remote, plus rules) | N | Y (map.conf, `.claude-profile`) | P (per VS Code profile) | Y (per repo) | Y | P (workspace scope) |
| Status bar | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| Terminal mode | Y | P (sign-in terminal; CLI in open PR #20) | Y | P (sign-in only) | P (source a helper) | ? | Y | Y (plus shell aliases) | P |
| GUI integration (official panel follows) | Y (mechanism TBD) | Y (env + reload) | Y (env; reload-free trick) | Y (swap + reload) | Y (wrapper, new chats) | Y (patch) | Y (env + reload) | Y (env + reload) | Y (swap + extension host restart) |
| Multi-window concurrency | Y | Y | Y | P (generated windows) | Y | P (separate VS Code profiles) | Y | Y | P |
| Session browser | Y | N | N | N | N | N | N | N | N |
| Resume | Y | N (relies on official panel) | P ("Continue in…" fork) | N | N | N | N | P ("Continue with…") | N |
| Per-project sharing with preview, backup, rollback | Y (opt-in) | N (global, always on) | P (global opt-in; journal, rollback, backups; no preview) | N | N | N | N (global, forced) | P (per folder; backups; no preview or rollback documented) | N |
| Diagnostics | Y | P (env-var conflict warning) | Y | N | P (status, routing log) | P (verify patch) | P (log) | P (pre-filled report) | P (status) |
| Backup/restore (never credentials) | Y | N | P (last 10 operations) | P (`.bak` of **credentials**) | P (**credential** snapshots) | P (patched-file backup) | N | P (backups, undo remove) | N |
| Workspace Trust | Y | N (not declared) | Y (limited; sensitive settings user-only) | N | N (RCE issue #4) | N | Y (limited) | N (not declared) | N |
| Localization incl. Arabic | Y (EN + AR) | N | P (6 languages, no AR) | N | N | N | N | N | N |
| Tests / CI | Y | P (17 test files; release CI only) | Y (tests, CI, CodeQL, Scorecard, provenance) | P (3 tests; no CI) | P (1 test; no CI) | P (no tests; upstream CI) | P (CI; no tests) | ? (closed) | Y (76 tests; CI) |

### 7.2 Session/history tools and CLIs

| Feature | AWM (planned) | vishalguptax | agsoft | HizTam | es6kr | claude-swap | CC Switch | quinnjr |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Accounts (multiple) | Y | P (credential snapshots) | N | N | N | Y (swap + session mode) | N (providers) | Y |
| Verify via official CLI | Y | N | N | N | N | N | N | N |
| Workspace binding | Y | N | N | N | N | P (`cswap map`) | N | Y (`.claude-profile`) |
| Status bar | Y | P (opens panel) | P (usage items) | ? | N | n/a (menu bar) | n/a (tray) | n/a |
| Terminal mode | Y | P (resume in terminal) | P | P (prepared command) | Y | Y (`cswap run`) | P (copy command) | Y |
| GUI integration | Y | P (opens official tab) | P | Y (via official extension) | Y | P (swaps default login) | N | N |
| Multi-window concurrency | Y | N | n/a | n/a | n/a | P (per terminal) | N | P (per shell) |
| Session browser | Y | Y | Y | Y | Y | N | Y | N |
| Resume | Y | Y | Y | Y | Y | P (pass-through args) | P (copy command) | N |
| Per-project sharing with preview, backup, rollback | Y | N | N | N | N | N (global default) | N | P (links) |
| Diagnostics | Y | Y | ? | P (maintenance page) | N | P (token status) | ? | ? |
| Backup/restore (never credentials) | Y | Y (export/import "brain", settings snapshots) | P (export, archive) | P (settings backup, session import/export) | N | P (**plaintext credential** export) | P (config auto-backups) | ? |
| Workspace Trust | Y | N | N | N | N | n/a | n/a | n/a |
| Localization incl. Arabic | Y | N | P (7 translations: de, es, fr, ja, ko, zh-CN, zh-TW; no AR) | P (en, ja) | N | N | P (8 locales incl. English, no AR) | N |
| Tests / CI | Y | Y (256 tests, CodeQL) | ? (closed) | N | Y (55 tests, CI) | Y (62 tests, CI) | Y (385 tests, CI) | P (CI, no tests) |

**Reading the matrices (INFERRED, High):** no competitor combines a session browser, per-account history policies and account binding. The account managers have no session browsers, and the history tools have no account model, or swap credentials when they do. Per-project sharing with preview, backup and rollback does not exist anywhere. Arabic is absent everywhere.

---

## 8. Recurring problems in the space

| # | Problem | Evidence (label, confidence) | How often |
| --- | --- | --- | --- |
| 1 | **"My history disappeared"** under per-account dirs, with nothing in the UI | faisalsannan 1-star review; FaisalSannan#6; Kahuecosta#2; claude-swap#239 (REPORTED, High) | Very common |
| 2 | **Stale or dead tokens** after copying or swapping (single-use refresh tokens; one copy refreshes, the other dies) | KrzysztofZander, somshrestha and michaelcummings READMEs; claude-swap#189 and #44 (REPORTED, High); `DOC-CC` "A refresh token works once" (VERIFIED) | Very common among swappers |
| 3 | **`/logout` revokes the saved copy** of a login | KrzysztofZander, somshrestha and claude-swap READMEs (REPORTED, High) | Common |
| 4 | **macOS Keychain mismatch**: file swappers silently do nothing on macOS | FaisalSannan#3; KrzysztofZander, somshrestha and DercasDrol limit themselves to Windows/Linux or Linux (REPORTED, High) | Common |
| 5 | **The official panel keeps the old account** until reload or restart | tundak#1; Kahuecosta#10; kuon, DercasDrol and UniCorp READMEs require a reload (REPORTED, High) | Universal |
| 6 | **Global settings pollution and orphaned settings** (`claudeProcessWrapper`, `claudeCode.environmentVariables`, `terminal.integrated.env`, `statusLine`) | faisalsannan review and #7; UniCorp "locked windows"; DercasDrol strips settings; kahuecosta writes several settings (REPORTED, High) | Common |
| 7 | **Activation race** with the official extension (needs `"*"`; the official extension activates on `onStartupFinished` or on `onWebviewPanel:claudeVSCodePanel`) | `KUON-SPIKE`; DercasDrol README; manifests of kuon, kahuecosta, DercasDrol, UniCorp, TysonCung, agent-pool, deskworthy (VERIFIED `"*"`, High) | Universal for the `process.env` approach |
| 8 | **Security bugs from settings → shell** and from executing fetched code | FaisalSannan#4 (RCE); es6kr `npx` web UI; ShahadIshraq one-click `--dangerously-skip-permissions` (REPORTED, High) | Occasional but severe |
| 9 | **Telemetry, paywall and trust problems** in history tools | agsoft reviews and issues #18–#22; SpecStory default-on usage data; leog Sentry (REPORTED and VERIFIED dependencies, High) | Common among the larger tools |
| 10 | **Data-loss paths** (delete, move, split sessions; unlink fallback) plus Claude Code's own silent 30-day sweep | agsoft 1-star review; ShahadIshraq and es6kr features; `DOC-CC` `cleanupPeriodDays` (REPORTED and VERIFIED, High) | Common |
| 11 | **Scale**: big histories crash or overflow indexers | HizTam#21, #23 with about 9 GB of Codex history, both fixed within days in 2.20.1 and 2.20.2 (REPORTED, High) | Grows with heavy users |
| 12 | **Cross-account or cross-organization resume** side effects (lost thinking, refused moves, extra tokens) | claude-swap#580; UniCorp troubleshooting (REPORTED, Medium) | Grows with sharing features |
| 13 | **Identity confusion** (`.claude.json` label differs from the live token; wrong email shown) | claude-swap#565; michaelcummings FAQ (REPORTED, High) | Occasional |
| 14 | **Folder and contribution-ID namespace collisions** between tools | Folders: `~/.claude-profiles` (kuon, faisalsannan, prasunroy; faisalsannan and prasunroy both use `~/.claude-profiles/_bin/`); `~/.claude-accounts` (kahuecosta, michaelcummings, deskworthy); leog, UniCorp and NOLANSARL list every `~/.claude-*` (NOLANSARL: `~/.claude*`) folder as a candidate profile, and TysonCung auto-discovers profiles (REPORTED READMEs; collision INFERRED, High). Contribution IDs: `claudeAccounts.switch` is contributed by kahuecosta, kuon and michaelcummings, `claudeAccounts.add`/`manage` and the view container `claudeAccounts` by kahuecosta and kuon; UniCorp and sairambkrishnan both declare `claudeProfileSwitcher.profiles`, `claudeProfileSwitcher.symlinkPath`, `claudeProfileSwitcher.switchProfile` and `claudeProfileSwitcher.setupProfiles` (faisalsannan uses the same prefix); DercasDrol, rivantmedia and tundak share `claudeProfiles.*` commands; es6kr and ShahadIshraq share `claudeSessions.*` commands (VERIFIED, `MP-MAN`, High). Two such extensions installed together will clash on command registration and settings schemas (INFERRED, Medium) | Will grow |
| 15 | **Windows link privileges**: file symlinks need admin or Developer Mode, and hard links break on atomic replace | `KUON-SPIKE`; kahuecosta "Relink"; michaelcummings FAQ (REPORTED, High) | Windows users |
| 16 | **Limit-evasion framing and ban anxiety** | claude-swap#31; marketing of DercasDrol, UniCorp, prasunroy, agent-pool, ClaudeForever, Perpetual (REPORTED, High) | Very common |
| 17 | **Copycat listings** and unreviewed AI-generated tools | DercasDrol look-alikes; 49 of 81 with fewer than 50 installs (VERIFIED, High) | Very common |

---

## 9. Technical lessons reported by competitors (to re-verify in Phase 00)

These do not replace the other Phase 00 research areas. They are leads that our own experiments should confirm.

1. **Keychain item naming**: `Claude Code-credentials` for the default dir. With `CLAUDE_CONFIG_DIR` set, the name gets a hash suffix derived from the path (REPORTED by `KUON-SPIKE` "8 hash characters", the tundak README `Claude Code-credentials-<hash>`, and the michaelcummings README, which alone specifies "the first 8 hex characters of the SHA-256 of that path"; Medium to High). The docs confirm only that the entry is keyed to the directory (VERIFIED). Consequence: a differently spelled path is a different sign-in (UniCorp troubleshooting, REPORTED). Path canonicalization is critical.
2. **Atomic writes**: Claude Code saves `settings.json` and `CLAUDE.md` (and Edit-tool targets) by replacing the file, which silently breaks hard links and symlinks to files (REPORTED, `KUON-SPIKE` 7b, High).
3. **Windows**: directory junctions need no admin rights; file symlinks need admin or Developer Mode (REPORTED, `KUON-SPIKE`, High). A `.cmd`/`.bat` `claudeProcessWrapper` fails with EINVAL because the SDK spawns without a shell (REPORTED, `KUON-SPIKE`, Medium).
4. **Machine-scope setting**: `claudeCode.environmentVariables` cannot be set per workspace. VS Code ignores workspace values for `machine` scope (VERIFIED, `DOC-VSC` scope table; established fact).
5. **Refresh-on-setting-change**: changing `claudeCode.environmentVariables` makes the official extension re-check `CLAUDE_CONFIG_DIR` (REPORTED, kahuecosta, Medium; consistent with established facts).
6. **`claude auth login`**: completes through a localhost callback, with a paste-code fallback, and honours the `BROWSER` variable, which helps users who keep each account in a different browser profile (REPORTED, `KUON-SPIKE`, Medium).
7. **`claude auth status` (logged in)** includes `email`, `configDirectory` and `projectsDirectory` (REPORTED, `KUON-SPIKE`, Medium). The output depends on the binary version. Against a fresh scratch dir, the CLI on PATH (2.1.221) printed only `loggedIn`, `authMethod` and `apiProvider`. The binary bundled with the official extension 2.1.334 also printed `analyticsDisabled`, `projectsDirectory`, `configDirectory`, `loginExpiresAt` (null) and `consoleProfileSignInOffered`, even when logged out. Both exited with code 1 and created `.claude.json` and `backups/` in the scratch dir (VERIFIED, local experiment V2 in the Verification log). FaisalSannan#6 shows the same two directory fields from CLI 2.1.280 (REPORTED).
8. **Running-session registry**: `<config dir>/sessions/<pid>.json` holds `pid`, `cwd` and `sessionId` (Claude Code 2.1.330) (REPORTED, Kahuecosta#15, Medium). This could detect live sessions without reading transcripts.
9. **Claude Desktop rewrites `oauthAccount`** in `~/.claude.json` whenever it spawns the CLI (REPORTED, claude-swap#565, Medium). Never infer identity from `.claude.json`.
10. **Organization-bound thinking** is dropped when a conversation continues under another organization (REPORTED, claude-swap#580, Medium).
11. **Uninstall hooks are unreliable for clean-up**: `vscode:uninstall` runs only when VS Code restarts after the uninstall (VERIFIED, `DOC-VSC` extension-manifest). DercasDrol also reports a 5-second kill (REPORTED, Low).
12. **`claude auth status` inside a project did not run that project's hooks or MCP servers** in a logged-out scratch test: with the cwd in a scratch project whose `.claude/settings.json` had `SessionStart` and `SessionEnd` hooks and whose `.mcp.json` declared a server, neither 2.1.221 nor 2.1.334 created the hooks' or the server's marker files, and nothing was written into the project (VERIFIED, local experiment V3, Medium: logged-out state and two hook events only). A neutral cwd is still the safer default.

---

## 10. Differentiation opportunities (concrete)

1. **"Hands off your login" by design.** Never read or copy credentials, never refresh tokens, never call unofficial usage endpoints, never run `claude -p`, and never auto-switch. The posture alone is not unique: deskworthy (6 installs) claims never to read credentials or `.claude.json` account fields, makes no network calls and shows no usage, and TysonCung and p10node also say they never read or copy tokens (REPORTED, READMEs, checked during verification). What we can add is proof: publish a short data and behaviour inventory and back it with tests, for example a CI check that the bundle contains no Keychain or credentials-file access and no outbound network code, and combine the posture with the session browser, sharing safety and diagnostics below. No competitor combines all of these (section 7; INFERRED, Medium).
2. **Make isolation visible (fix complaint #1).** A "History map" that shows, for the current folder, which registered account directories contain sessions (counts and dates only, under the active policy), plus explicit onboarding that says "accounts do not see each other's history unless you share it".
3. **Per-project sharing that is safe**: opt-in per project, dry-run preview of exactly which files move or link, backup, journal, one-click rollback, plus retention awareness (shows each account's `cleanupPeriodDays` and warns when sharing would apply the shortest one) and organization-boundary warnings before a cross-account resume. Nobody combines these today.
4. **Native VS Code UI** (TreeView, QuickPick, StatusBar, walkthrough) instead of heavy React or Preact webviews (kuon, KrzysztofZander, UniCorp, vishalguptax). Benefits: speed, accessibility, theme consistency, and RTL handled by VS Code.
5. **Arabic and RTL-aware localization from day one.** No competitor ships Arabic, and RTL demand around Claude Code is evident (section 0, item 8).
6. **Diagnostics that understand the ecosystem.** Detect leftovers and conflicts from other tools without fixing them silently: a `claudeProcessWrapper` that points to a missing file, `CLAUDE_CONFIG_DIR` in `claudeCode.environmentVariables` or `terminal.integrated.env`, a symlinked `~/.claude`, `map.conf` routing, conflicting extensions that also rewrite `process.env`, links broken by atomic replace, the active binary and its version.
7. **Zero global side effects and a clean uninstall.** No wrapper, no edits to user settings or Claude settings by default, so nothing breaks if the extension is removed (unlike faisalsannan, prasunroy, NOLANSARL, kahuecosta's optional features).
8. **Safe resume**: through the documented `vscode://anthropic.claude-code/open?session=<id>` in a window bound to the right account, or through a terminal `claude --resume <id>` with that account's `CLAUDE_CONFIG_DIR`. The URI opens in whichever VS Code window is focused (`DOC-CC` vs-code.md, VERIFIED), so we must invoke it only from, or after focusing, the window bound to the owning account. Never offer permission-skipping flags.
9. **Scales to large histories**: streaming, incremental indexing with bounded memory, read-only by default. Deletion only to the OS trash, with confirmation, and never on Claude's own files by default.
10. **Trust and supply chain**: open source, SECURITY.md, CodeQL and Scorecard, provenance-attested VSIX, no runtime `npx`, no telemetry, an Open VSX release for Cursor and VSCodium users, and a compatibility CI job against current official extension versions (as TysonCung and leog do upstream checks).
11. **Positioning for agencies and consultants**: "the right client account in the right folder, every time". This targets the wrong-account-usage risk raised in #30031 and #55621, not quota pooling.
12. **Resilience if Anthropic ships native multi-account.** #55621 is open, and a native switcher would make simple switchers redundant. Our durable value is workspace binding policy, history policies and sharing safety, diagnostics, and session browsing across accounts (INFERRED, Medium).

---

## Appendix: key sources

- Official: <https://code.claude.com/docs/en/authentication> (Log in with multiple accounts; Credential management; Check when a stored login ends) · <https://code.claude.com/docs/en/env-vars> (`CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_OAUTH_REFRESH_TOKEN`) · <https://code.claude.com/docs/en/vs-code> (URI handler, `environmentVariables`, `claudeProcessWrapper`, resume) · <https://code.claude.com/docs/en/settings-reference> (`cleanupPeriodDays`, `autoMemoryDirectory`) · <https://code.claude.com/docs/en/headless> and /security (`-p` and trust) · <https://code.claude.com/docs/en/legal-and-compliance> (usage limits assume ordinary individual usage; credential rules; name and logo use) · <https://www.anthropic.com/legal/consumer-terms> (account sharing; bypassing protective measures; automated access)
- VS Code: <https://code.visualstudio.com/api/references/extension-manifest> (`vscode:uninstall`) · <https://code.visualstudio.com/api/references/contribution-points> (configuration scopes) · <https://code.visualstudio.com/api/extension-guides/workspace-trust> (`restrictedConfigurations`)
- Official issues: anthropics/claude-code#55621, #30031, #20131, #43911, #18435
- Competitor repos and issues: kuon-bui/claude-mutil (PR #20, docs/spike-results.md) · Kahuecosta/account-switcher-for-claude-code#2, #10, #15 · FaisalSannan/account-switcher-for-claude-code#3, #4, #6, #7 · KrzysztofZander/claude-account-switcher#3, #4 · tundak/claude-profiles#1 · yashagldit/Claude-Code-History-VSCode#18–#22 · HizTam/codex-history-viewer#21, #23 · realiti4/claude-swap#31, #44, #189, #239, #565, #580
- Marketplace listings: `https://marketplace.visualstudio.com/items?itemName=<id>` for every id in sections 3 and 4
- Added during verification: `sairambkrishnan.claude-code-profile-switcher`, `yechielby.claude-code-rtl`, `bakhtarimohammad.claude-code-persian`, `Arabic-language.vscode-ar` (Marketplace); HizTam/codex-history-viewer releases 2.20.1 and 2.20.2 (fixes for #21 and #23)

---

## 11. Design implications for Agent Workspace Manager

Each item gives the implication, the evidence it rests on, and a confidence level.

1. **Use only documented config-dir isolation.** One `CLAUDE_CONFIG_DIR` per account. Never copy, swap, export or refresh tokens, and never open `.credentials.json` or Keychain/libsecret/Credential Manager entries. Evidence: `DOC-CC` authentication and legal-and-compliance (VERIFIED); the failure modes of swappers in section 8, rows 2 to 4 (REPORTED). Confidence: High.
2. **Sign-in and verification go only through the official CLI, run in a visible terminal the user drives** (`claude auth login`). Verify with `claude auth status --json` (and `--text` for "Sign-in ends"), with `CLAUDE_CONFIG_DIR` set explicitly and the **cwd in a neutral directory**, never the workspace. Run it only against directories the user registered, because the command creates files in an empty dir (established fact). The neutral cwd is a precaution against project-scoped settings and hooks: `DOC-CC` headless says `-p` sessions run project hooks without a trust prompt (VERIFIED). A logged-out scratch test found that `auth status` run inside a project did not fire its `SessionStart`/`SessionEnd` hooks or start its `.mcp.json` server (section 9 item 12, VERIFIED with limited scope), but the logged-in path was not tested. The JSON fields differ between the CLI on PATH (2.1.221) and the bundled binary (2.1.334), so parse defensively (section 9 item 7). Never use `claude -p` (unlike kuon and KrzysztofZander). Confidence: High.
3. **Derive identity from `claude auth status`, not from `.claude.json`.** Desktop rewrites `oauthAccount` (claude-swap#565, REPORTED). Show email and organization as returned by the CLI. Warn that Console keyless sign-ins are not separated by config dirs (`DOC-CC`, VERIFIED). Confidence: High.
4. **The per-window application mechanism needs a decision backed by our own experiment.** Competitors use `"*"` activation plus `process.env` (VERIFIED manifests). Consider whether we accept `"*"` with an extremely small, synchronous `activate` path, or `onStartupFinished` plus an explicit "reload to apply" step. Either way: no writes to `claudeCode.environmentVariables`, no `claudeProcessWrapper`, no patching (sections 5 and 8). Confidence: High for the no-go list, Medium for the choice.
5. **Detect, explain and offer, but never silently fix global conflicts.** `CLAUDE_CONFIG_DIR` in `claudeCode.environmentVariables` (locks all windows), `terminal.integrated.env`, a dangling `claudeProcessWrapper`, a symlinked `~/.claude`, other tools' `map.conf` or `.claude-profile` files, and competitor extensions that also mutate `process.env`. Any fix is previewed, backed up and reversible (section 8, rows 6 and 14; REPORTED). Confidence: High.
6. **Make isolation visible.** The session browser shows each session's account (config dir) badge. A per-folder "history map" makes clear when other registered accounts have sessions for this project, with the exact content shown governed by the sharing policy. Onboarding states plainly that Isolated means separate history. This addresses the most common complaint (section 8, row 1). Confidence: High.
7. **Per-project sharing must be opt-in, previewed, journaled and reversible.** Account for Claude's atomic writes (links to files break), Windows link privileges, each account's `cleanupPeriodDays` (the shortest retention wins over shared transcripts), concurrent sessions (forks), and organization-bound thinking. Prefer designs that never touch the source-of-truth transcript without a backup. Never ship Global sharing on by default (kuon and DercasDrol force it) (sections 6 and 9). Confidence: Medium on the mechanism (links versus copy-sync is an open question), High on the safeguards.
8. **Resume** through the official URI handler in a window whose bound account owns the session, or a terminal `claude --resume <id>` with the matching `CLAUDE_CONFIG_DIR`. Because the URI opens in the focused window (`DOC-CC`, VERIFIED), fire it only from that window. Warn before resuming another account's or another organization's session. Never offer `--dangerously-skip-permissions` (ShahadIshraq anti-pattern). Confidence: High.
9. **Never switch accounts automatically, and do not market limits.** No auto-switch, no "continue on the account with the most quota", no warm-up prompts, no unofficial usage polling. Say in the README and walkthrough: use only for your own accounts; do not share accounts or work around limits (as p10node does). Evidence: `DOC-CC` ("ordinary, individual usage"; credential rules), `TERMS` (no sharing of account credentials; no bypassing protective measures; no automated access except where permitted) (VERIFIED). Confidence: High.
10. **Own our namespace.** Keep state in VS Code `globalStorage` plus a user-chosen accounts root. Do not reuse `~/.claude-profiles` or `~/.claude-accounts`, which at least five competitors already use, and do not assume `~/.claude-*` naming. Let users register existing directories at any path, canonicalize paths (realpath, case) before binding, and never rename an account's directory after sign-in, because the Keychain entry is keyed to the path. Use a unique contribution prefix for commands, settings and views (for example derived from `intshar.agent-workspace-manager`), never generic ones such as `claudeAccounts.*`, `claudeProfiles.*` or `claudeProfileSwitcher.*`, which several competitors already share (section 8, row 14, VERIFIED). Confidence: High.
11. **Security posture for settings.** Every path or command setting is `machine` or `application` scope and also listed in `capabilities.untrustedWorkspaces.restrictedConfigurations`. Never generate shell scripts from settings. Spawn with argument arrays and no shell. In Restricted Mode, only read-only features run (FaisalSannan#4 lesson; `DOC-VSC`). Confidence: High.
12. **The session browser must stay fast and read-only on large histories**: stream JSONL, index incrementally with bounded memory, and never keep a second copy of the content. Deletion only to the OS trash with confirmation, ideally out of scope for v1 (HizTam#21/#23; agsoft incident). Confidence: High.
13. **No telemetry and no network**, including no Gravatar, no rating pop-ups that call out, and no runtime `npx`. Write this into a data-handling statement and into CI checks (agsoft and SpecStory complaints and practices). Confidence: High.
14. **Clean uninstall by construction**: nothing global depends on the extension being present. `vscode:uninstall` is not a reliable clean-up hook (`DOC-VSC`, VERIFIED). Confidence: High.
15. **Localization**: ship `package.nls.json` plus `l10n/bundle.l10n.ar.json` (and English) from the start, and design all strings for RTL and bidirectional text with mixed paths and emails. Note that VS Code's display language can become Arabic only through a community language pack (Microsoft's `MS-CEINTL` publisher has 17 packs, including en-GB and a pseudo-locale, and none is Arabic; VERIFIED `MP-API` E6). Confidence: High for the facts, Medium for the UX approach.
16. **Trust signals as product features**: open-source licence, SECURITY.md, CodeQL and Scorecard, provenance-attested VSIX, compatibility CI against the latest official extension, and a publish to Open VSX (kahuecosta and michaelcummings set the bar). Confidence: Medium to High.
17. **Naming and listing copy**: keep "Claude" out of the product name, which the current name already does. Describe compatibility in plain text only. Avoid Anthropic marks and logos (`DOC-CC` legal page on name and logo use, VERIFIED). Expect the crowded "Workspace Manager" namespace: "Copilot Workspace Manager", "AI Workspace Manager for Visual Studio Code" and "Agent Workspace" already exist (VERIFIED, `MP-API`). Confidence: Medium.

## 12. Open questions

1. **Activation ordering**: in official extension 2.1.334, does setting `process.env.CLAUDE_CONFIG_DIR` after `onStartupFinished` (and before the panel's first spawn) take effect for the panel's account display, history list and new chats, or is `"*"` needed? Is there a supported way to make the official extension refresh its hosts without writing user settings? This needs a controlled two-window experiment by the integration researcher.
2. **Does the official extension still read only one root for its own storage helpers** (leog's claim; #55621 comment of 2026-07-22), or does it now fully follow `process.env` and setting changes (established-facts hint)? The answer decides whether a reload is always required.
3. **Isolated policy and metadata**: may AWM list (without content) another registered account's sessions for the same project under Isolated, to prevent "lost history" panic? Or is even that a policy breach the user must opt into?
4. **Per-project sharing mechanism**: directory links versus copy-sync versus a journaled merge. Which one survives Claude's atomic writes, the cleanup sweep, concurrent sessions and Windows privilege limits, and is fully reversible?
5. **Cross-organization resume**: what exactly happens, and what does it cost (thinking dropped, extra tokens, refusal)? Is there official documentation (claude-swap#580 links a platform page)?
6. **Scope of account types**: claude.ai subscription logins only, or also Console, Bedrock, Vertex or API-key "accounts"? Those need env-var credentials, which conflicts with our no-credential-handling rule unless the user manages them outside AWM.
7. **Which `claude` binary verifies an account**: the CLI on PATH (2.1.221 locally) or the binary bundled with the official extension (2.1.334)? `--text` "Sign-in ends" needs v2.1.318+ (`DOC-CC`), and only the bundled binary printed `configDirectory`, `projectsDirectory` and `loginExpiresAt` in a local test (section 9 item 7).
8. **Coexistence**: what should AWM do when kuon, kahuecosta, DercasDrol, UniCorp, TysonCung, deskworthy or agent-pool are installed and also rewrite `process.env` in the same extension host, or when sairambkrishnan or UniCorp has turned `~/.claude` into a symlink? Warn only, or refuse to apply?
9. **Arabic display**: rely on the community Arabic language pack (23,907 installs, unverified publisher, last updated 2026-10-03) for `vscode.l10n`, or provide an in-extension language override for walkthrough and webview-free text where VS Code allows it?
10. **Remote and WSL scope** for v1 (`extensionKind`, where account dirs live), given that competitors run on the remote side and require per-machine sign-in.
11. **Marketplace or Open VSX policy** on wildcard activation and on extensions that launch other CLIs, if we choose `"*"`.
12. **Retention UX**: should AWM surface or suggest `cleanupPeriodDays` per account (a write to user-level Claude settings), or only display it read-only?

## Verification log

An adversarial re-check ran on 2026-12-02, after the original snapshot. Each critical claim was checked against its cited primary source or by re-running the experiment. Verdicts: **confirmed** (evidence seen first-hand), **partially-correct** (the gist holds, details were wrong and are now fixed above), **refuted**, **unverifiable**. `$VS` stands for this session's scratchpad folder `.../scratchpad/verify-competitors/` (full path omitted for privacy). All experiment files were written there.

| Claim | Verdict | Evidence (one line) |
| --- | --- | --- |
| C1 Config-dir isolation is the documented multi-account pattern; Keychain entry and `.credentials.json` keyed to the dir; keyless Console sign-ins not separated | confirmed | authentication.md "Log in with multiple accounts" and "Credential management" say exactly this; the env-vars.md `CLAUDE_CONFIG_DIR` row says "Useful for running multiple accounts side by side"; #20131 was closed COMPLETED on 2026-08-17 by a COLLABORATOR with the alias pattern. |
| C2 Legal-page quotes and Consumer Terms | confirmed | legal-and-compliance.md contains both quotes verbatim; the Consumer Terms page shows "Effective Oct 8, 2025" and the clauses on sharing Account credentials, automated access "except ... via an Anthropic API Key or where we otherwise explicitly permit it", and "bypassing any of our systems or protective measures". |
| C3 Saturation counts and "only 4" account managers above 1,000 installs | partially-correct | The 15-query union again had 577 extensions and the four named install counts match exactly. But the filter missed `sairambkrishnan.claude-code-profile-switcher` (4,956), a dedicated Claude Code account switcher, so at least 5 exceed 1,000; leog reads 998 in a by-name lookup; the unstated exclusion terms give 76 to 90 matches (54 to 60 published since 2026-09-01, 44 to 52 under 50 installs). |
| C4 16 of 27 account tools handle credentials; stale tokens, `/logout` revocation, macOS no-op | confirmed | The KrzysztofZander, michaelcummings, somshrestha, vishalguptax, zayaan-dev and aamiramin READMEs describe SecretStorage, Keychain or plaintext token copies, self-refresh, or `sessionKey` cookies. claude-swap#189 ("refresh token dead"; maintainer advises against `/logout`), #44 (401 after a switch) and FaisalSannan#3 (the macOS swap did not change the login) match; env-vars.md says "A refresh token works once". The 16/27 split is an inferred classification that a rough recount reproduces. |
| C5 History that seems lost is the most common complaint | confirmed | The only faisalsannan review (1 star, 2026-09-22) describes 11 conversations, 53 MB, three directories and no UI warning; FaisalSannan#6, Kahuecosta#2 and claude-swap#239 report the same visibility problem (the Kahuecosta#2 reporter notes nothing was lost). |
| C6 Changing global settings causes breakage and security bugs | partially-correct | The review and FaisalSannan#7 confirm the orphaned wrapper (Claude Code fails once the wrapper script is gone). #4 is open and `profilesRoot` has no declared scope (so `window`). But the extension declares no `untrustedWorkspaces` capability, so per `DOC-VSC` it stays disabled in Restricted Mode and the exploit needs a trusted folder. The `environmentVariables` lock is confirmed by the kuon, UniCorp and kahuecosta READMEs. |
| C7 Per-window tools use `process.env` with `"*"` activation; a reload or a settings toggle is still needed | partially-correct | All seven manifests declare `"*"`, and the READMEs, kuon PR #20 and `KUON-SPIKE` describe the `process.env` approach. But the official extension also activates on `onWebviewPanel:claudeVSCodePanel`. agent-pool uses `process.env` only for account groups: its default mode swaps the login inside one VS Code slot, so later switches need no reload. |
| C8 Limit-rotation features are common and sometimes on by default | confirmed | agent-pool manifest: `agentPool.autoSwitch.enabled` default `true`, threshold 95. claude-swap README: `best`, `weekly-first`, `consume-first`, `priority-consume-first`, default 90%. kahuecosta `onUsageLimit` `suggest`/`switch` to "the account with the most quota left"; UniCorp `offerContinue: ask`. The Perpetual and ClaudeForever READMEs describe automatic rotation. |
| C9 History viewers have trust and scale problems | partially-correct | agsoft is confirmed: 12,221 installs, 3.8 from 15 reviews, 149,335 Open VSX downloads, the paywall, vanished-transcript and device-ping reviews, and #20 open. HizTam#21 and #23 are real, but both were fixed in 2.20.1 and 2.20.2 and closed, so "crashes or overflows" was out of date. |
| C10 URI-handler semantics; cross-account and cross-organization resume | confirmed | The vs-code.md `session` parameter text matches (and adds that the URL opens in the focused window). The HizTam README says the official extension resolves the id in its own history location. claude-swap#580 (the maintainer reproduced it with Haiku 5.5) and UniCorp's troubleshooting note ("Some conversations can't move between organizations") match. |
| C11 `claude -p` runs hooks and `.mcp.json` without a trust dialog; kuon and KrzysztofZander use `-p` | confirmed | headless.md: a `-p` session "runs the hooks in a project's `.claude/settings.json` and connects the servers in its `.mcp.json`, even in a folder you've never trusted"; security.md says the same. The kuon readme describes `claude -p /usage` in the background when the cached value is over 5 minutes old; the KrzysztofZander README says "Say Hi" runs `claude -p "Hi"` with Haiku. |
| C12 `cleanupPeriodDays`, global links, forks and limits charged to the wrong account | partially-correct | settings-reference.md confirms the default of 30 and the silent sweep (its scope is "Any file", so retention is not set only per config dir). kuon (shared by default) and DercasDrol (forced) are confirmed, and DercasDrol's "Limitations" confirms forks. But Kahuecosta#15 is an unreproduced question from reading code, not a report of a wrong attribution. |
| C13 Nobody ships Arabic; language-pack and RTL figures | partially-correct | Confirmed: kahuecosta's 6 translations, CC Switch's 8 locales, HizTam's en/ja, 17 MS-CEINTL packs without Arabic, and the community pack's 23,907 installs. But agsoft ships 7 translations (no Arabic), and the largest Claude Code RTL patcher, `yechielby.claude-code-rtl`, has 17,456 installs (four exceed 1,000), so RTL demand was understated. |
| C14 Home-folder collisions; sign-ins keyed to the exact path | confirmed | READMEs: `~/.claude-profiles` (kuon, faisalsannan, prasunroy), `~/.claude-accounts` (kahuecosta, michaelcummings, deskworthy). leog's changelog (0.2.0) and the UniCorp README scan `~/.claude-*`, and NOLANSARL scans `~/.claude*`. UniCorp's troubleshooting covers differently spelled paths; authentication.md keys the Keychain entry to the directory. Verification also found contribution-ID collisions (section 8, row 14). |
| C15 The kahuecosta feature bar | confirmed | Manifest: walkthrough `claudeAccounts.start`, `"*"`, `untrustedWorkspaces: limited`. Repo tree: 6 l10n bundles; CodeQL, Scorecard, dependency-review and release workflows; SECURITY.md. README: Diagnose runs `claude auth status`; history sharing is journaled and rolled back with backups of the last 10 operations; git-remote rules; SHA256SUMS and build-provenance attestations; setup tokens and API keys in SecretStorage; `onUsageLimit: switch`. |

### Other corrections made during verification

- Executive summary 1 and section 2.1: added `sairambkrishnan.claude-code-profile-switcher`, noted that install counts drift between endpoints, defined the "session/history tools with 1,000+ installs" count, and noted that SpecStory (25,871) is larger than the "10k to 12k" leaders.
- Executive summary 7: es6kr and HizTam are MIT-licensed and free, so "the leading history viewers are proprietary or freemium" was inaccurate.
- Executive summary 8 and matrix 7.2: agsoft's localization (7 translations; VERIFIED from the VSIX file list), CC Switch counted as 8 locales including English, and the corrected RTL patcher list.
- Section 2.3: the URI handler opens in the focused window; `cleanupPeriodDays` has "Any file" scope; the official panel has a **Switch account** entry; "no multi-account UI" relabelled as INFERRED.
- Section 3.1: kuon's README says `claude -p /usage` makes no model request (REPORTED, not verified).
- Section 3.2: kahuecosta's Activity Bar view is a webview view and its Explorer view is a tree view; 16 `*.test.js` files among 18 files under `test/`.
- Sections 3.4 and 0 item 6: the workspace-trust qualification of FaisalSannan#4.
- Section 3.11 and section 8, row 11: the HizTam fixes.
- Section 4: added sairambkrishnan, agent-pool's default single-slot mode, and zayaan-dev's default-on `autoLogout` and `manageClaudeCodeEnv`.
- Section 5: new "Repointing the `~/.claude` symlink" row; the official extension's second activation event; agent-pool's narrower use of `process.env`.
- Section 6: Kahuecosta#15 downgraded to an unreproduced question; project-level `cleanupPeriodDays`.
- Section 7 legend: test counts depend on the counting rule.
- Section 8, rows 7 and 14: deskworthy added; contribution-ID collisions (VERIFIED from manifests).
- Section 9: item 1 now says which source gives the SHA-256 detail (only the michaelcummings README); item 7 updated and item 12 added from local experiments V2 and V3.
- Section 10, item 1: "we would be the only manager" was too strong. deskworthy already claims the same hands-off posture (no credential reads, no network, no usage display), and TysonCung and p10node say they never read tokens, so the differentiator is verifiability plus the feature combination (confidence lowered to Medium).
- Sections 10, 11 and 12: follow-on edits (focused-window resume, a unique contribution prefix, binary-version output differences, coexistence with symlink-based tools).
- Spot checks that passed with no edit: the section 3.0 figures (installs, ratings, versions, dates, stars, licenses), section 2.2 (issue states, labels, comment counts), the leog Sentry dependency and its `analytics.enabled`/`autoPatch` defaults, SpecStory's opt-out usage data, the Session Trail $5 Pro tier, the CC Switch sponsor text, the look-alike DercasDrol descriptions, the TysonCung compatibility workflow, the long-tail star counts, the MS-CEINTL list, and the existing "Workspace Manager" listing names.
- Not re-verified and left as REPORTED: runtime behaviour described in competitor READMEs, the paywall prices quoted by agsoft reviewers, and the item-by-item 16/27 classification.

### Verification experiments (exact commands)

```bash
# V1  Marketplace: the same 15 queries and request body as E1, saved to $VS/mp/q1.json … q15.json
python3 -I "$VS/scripts/union.py" "$VS/mp"                                   # 577 unique extensions
python3 -I "$VS/scripts/filter.py" "$VS/mp/union.json" ""                    # 90 matches; 60 since 2026-09-01; 52 under 50 installs
python3 -I "$VS/scripts/filter.py" "$VS/mp/union.json" 'provider|gateway|DeepSeek|proxy'   # 85; 58; 49
#     (filter = "claude" + account|login|subscription + switch|multi|several|manage|isolat|per-window|per-project|rotat|parallel,
#      minus the given exclusion regex; two wider exclusion sets gave 76; 54-55; 44-45)
#     By-name lookup (install drift, assets): E1 body with criteria [{"filterType":7,"value":"<publisher.name>"}]
#     Publisher filter: E1 body with {"filterType":18,"value":"MS-CEINTL"}            # 17 packs, none Arabic
#     Extra searches: "arabic language pack", "Arabic", "RTL claude", "rtl support", "right to left claude code",
#     "workspace manager", "agent workspace", "Agent Workspace Manager", "claude transcript", "claude export chat",
#     "claude code chat history viewer", "codex history", "ai chat history", "claude jsonl"
# V1b agsoft localization: download the Microsoft.VisualStudio.Services.VSIXPackage asset to $VS/vsix/agsoft/pkg.vsix,
#     then list file names only (nothing extracted or opened):
unzip -l "$VS/vsix/agsoft/pkg.vsix" | grep -i -E "l10n|nls"
# V2  auth status output by binary version (fresh scratch config dirs, neutral cwd, clean environment)
cd "$VS/exp/neutral"
env -i HOME="$HOME" PATH="$PATH" CLAUDE_CONFIG_DIR="$VS/exp/cfg-path" claude auth status            # 2.1.221
env -i HOME="$HOME" PATH="$PATH" CLAUDE_CONFIG_DIR="$VS/exp/cfg-bundled" \
  ~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/resources/native-binary/claude auth status
# V3  same, with the cwd in a scratch project whose .claude/settings.json has SessionStart and SessionEnd hooks
#     and whose .mcp.json declares a server; every command only runs `touch` on a marker in $VS/exp/markers
cd "$VS/exp/proj" && env -i HOME="$HOME" PATH="$PATH" CLAUDE_CONFIG_DIR="$VS/exp/cfg-hook-path" claude auth status
cd "$VS/exp/proj" && env -i HOME="$HOME" PATH="$PATH" CLAUDE_CONFIG_DIR="$VS/exp/cfg-hook-bundled" \
  ~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/resources/native-binary/claude auth status --text
ls -A "$VS/exp/markers"                                                       # empty: no hook or MCP server ran
# V4  GitHub, read-only: gh issue view for anthropics/claude-code#20131, #55621, #30031, #18435, #43911;
#     FaisalSannan/account-switcher-for-claude-code#3, #4, #6, #7; Kahuecosta/account-switcher-for-claude-code#2, #10, #15;
#     realiti4/claude-swap#31, #44, #189, #239, #565, #580; HizTam/codex-history-viewer#21, #23;
#     gh issue list -R yashagldit/Claude-Code-History-VSCode; gh pr view 20 -R kuon-bui/claude-mutil;
#     gh api repos/kuon-bui/claude-mutil/contents/docs/spike-results.md; gh api 'repos/<owner>/<repo>/git/trees/HEAD?recursive=1' for 13 repos
# V5  Docs: curl -sS https://code.claude.com/docs/en/{authentication,env-vars,vs-code,settings-reference,headless,security,permissions,legal-and-compliance}.md;
#     curl -sS https://www.anthropic.com/legal/consumer-terms; vscode-docs workspace-trust, contribution-points, extension-manifest (raw GitHub)
# V6  Contribution-ID collision scan over the 31 downloaded manifests (commands, settings, views, view containers)
python3 -I "$VS/scripts/collide.py" "$VS/man"
```
