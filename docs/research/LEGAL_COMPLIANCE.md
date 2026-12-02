# Legal, Terms-of-Use and Trademark Compliance: Phase 00 Research

| | |
| --- | --- |
| Product | Agent Workspace Manager (`intshar.agent-workspace-manager`), publisher id `intshar` (Intshar Marketing Agency) |
| Phase | 00: Discovery & Technical Validation |
| Research date | 2026-12-02 (every online source below was retrieved on this date) |
| Area | Anthropic terms and policies, multi-account use, data governance, trademarks (Anthropic and Microsoft), Visual Studio Marketplace / Open VSX obligations, licence |
| Status | Research input for the owner and legal reviewers. **This is not legal advice.** |

### Labels used throughout

- **VERIFIED**: stated in an official/primary document (Anthropic, Microsoft, Eclipse Foundation, OSI) or observed in a local experiment.
- **REPORTED**: news articles, GitHub issues/comments, changelogs, third-party statements.
- **INFERRED**: our own analysis or interpretation. Primary sources don't state it.
- Confidence: **High / Medium / Low**. Source IDs (`S#`, `R#`, `L#`) point to the register in §1.2 and the evidence log in §11.

---

## 0. Executive summary

| # | Question from the brief | Short answer | Label / confidence |
| --- | --- | --- | --- |
| Q1 | Is a third-party extension that only launches the official, unmodified Claude Code with different `CLAUDE_CONFIG_DIR` values consistent with the terms? Where is the line? | **Yes, as long as AWM stays a launcher.** It must never touch credentials and must never send requests itself. Anthropic documents one configuration directory per account as the way to "stay signed in to multiple accounts at once, such as work and personal accounts" (S2, S4). Its legal page says its restrictions do not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription" (S1). **The line is crossed by** handling tokens or credentials, offering an AWM login UI, automating or intermediating sign-in, spoofing the client, driving `claude -p` or the Agent SDK in the background, or modifying, bundling or restricting the binary (S1, S11, S13, S18). | INFERRED from VERIFIED texts. High for the mechanism, Medium-High for Anthropic's view of a third-party launcher. |
| Q2 | Multiple accounts per person, account sharing, circumventing limits | Several accounts per person is an expected scenario: work and personal, or individual plus Team/Enterprise (S2, S18). The following are prohibited (S1, S11, S13, S18): sharing credentials or accounts, using multiple accounts to circumvent "product guardrails" or restrictions, automating account creation, evading bans, and reselling, proxying or routing through consumer subscriptions. Usage limits "assume ordinary, individual usage". AWM must be **limit-neutral**: no auto-switching, no limit-triggered prompts, no pooling or combined quota, no profile sharing. | VERIFIED + INFERRED. High. |
| Q3 | Data governance of resuming one organization's conversation under another account | A cross-account resume re-sends the conversation to Anthropic under the target account and changes the rules that apply to it: consumer vs. commercial terms, training setting, retention, administrator access, and ZDR/BAA coverage (S3, S7, S8, S11, S12, S16). Per-Project sharing also shares Claude Code's auto memory. Auto memory loads at every session start and is excluded from the retention sweep (S6). Required: **Isolated by default**, informed per-project consent, a per-resume modal for cross-account resume, origin labels, and no extra copies. | VERIFIED mechanisms. INFERRED UX. High. |
| Q4 | May we use "Claude" in status-bar labels, description, keywords, screenshots? Disclaimer wording? VS Code marks? | Anthropic allows you to "accurately say, in plain text" that a product runs Claude Code. It forbids its names or logos "as part of your own product, feature, or company name, in your own logo, or in a way that suggests Anthropic built, endorses, or is partnered with your product" (S1). Other uses need written permission (S1, S15). Recommendations: plain-text descriptions **yes**; keywords **limited, with sign-off**; a `Claude:` status-bar prefix **no** (use `$(account) Personal`); logos, mascot and Claude Code banner in screenshots **no**; no ™/® on Anthropic marks (S15). Microsoft marks follow the same pattern: no "VS Code" in the product name or icon, "[Name] for Visual Studio Code" is the approved form, plus a trademark footnote (S24, S25). | VERIFIED rules. INFERRED application. High/Medium. |
| Q5 | Marketplace obligations | Accept the Marketplace Publisher Agreement (effective Oct 2026) through an authorized signatory. Required items: a support contact; a licence (MIT) with third-party notices; a privacy policy and **English data disclosures in both the description and the README** whenever the offering accesses, collects or transmits data "to you or a third party" (AWM publishes both anyway, as the conservative reading); a disclosure that AWM launches `claude`; notifications clearly marked as AWM's. **No promotion of competing editors in the Microsoft listing.** The Microsoft Marketplace build is licensed for in-scope Microsoft products only, so Cursor and other forks go through Open VSX (Eclipse Publisher Agreement plus a licence). Publish with Trusted Publishing because global PATs were retired on 2026-12-01. No telemetry. (S21–S28) | VERIFIED. High. |
| Q6 | What blocks public release | Owner/legal sign-off is needed on 13 items (§10). The main ones: the naming, keyword and status-bar plan; the privacy policy and disclosures; the scope and consent texts for cross-account sharing; the publisher's legal identity, signatory and contacts; review of the Arabic texts; the agency's own per-client account practice; and a clean-room attestation. | INFERRED. High. |

### Five things that drive the design

1. AWM's only interaction with Anthropic software is to spawn the user's own `claude`, or configure the official extension through documented settings, with `CLAUDE_CONFIG_DIR` set. AWM contains no network code and handles no credentials (§2, REQ-LEGAL-001…005).
2. AWM must never decide which account to use. Switching is always deliberate and never tied to usage limits (§3, REQ-LEGAL-007…011).
3. Cross-account history moves data between legal regimes. Isolation is the default, and consent must name the accounts and the consequences, including auto memory (§4, REQ-LEGAL-014…021).
4. The product identity stays free of third-party marks. References to Claude Code are plain-text and factual only, with disclaimers in English and Arabic (§5, §9).
5. The Marketplace listing must exactly match what AWM does: no telemetry, launches `claude`, reads and writes specific local folders (§6, REQ-LEGAL-031…036).

---

## 1. Scope, method and sources

### 1.1 Method and constraints

- Code.claude.com pages were retrieved as Markdown (`<page>.md`). Anthropic legal pages were retrieved as HTML and converted to text. Microsoft agreements were retrieved as PDFs and converted with `pdftotext`. Exact wording was then confirmed with `grep` (§11, L7).
- GitHub was used read-only through `gh issue view` and `gh search issues` (L6).
- Local experiments only used `claude --version` and `claude auth login --help`, each with a fresh scratch `CLAUDE_CONFIG_DIR` and `CLAUDECODE` unset (L1, L2). The installed npm package's `LICENSE.md` and extension manifests were read (L3–L5).
- No real Claude configuration folder, credential store or Keychain was read. No login, logout, `-p` prompt or model request was made.
- Short quotations are used for accuracy. They are attributed and not reproduced at length.

### 1.2 Source register

| ID | Source | Version / date shown | Notes |
| --- | --- | --- | --- |
| S1 | Claude Code docs, *Legal and compliance*: <https://code.claude.com/docs/en/legal-and-compliance> | No date on page; Markdown copy sha256 prefix `1a7c59468a71304f` | Licence, "Can customers offer Claude Code in their products?", naming rule, usage policy, "Authentication and credential use" |
| S2 | Claude Code docs, *Authentication*: <https://code.claude.com/docs/en/authentication> | `2630c4209a96d9db` | "Log in with multiple accounts", credential storage, authentication precedence, `forceLogin*` |
| S3 | Claude Code docs, *Data usage*: <https://code.claude.com/docs/en/data-usage> | `8853a1986ffd6471` | Training policy, retention, telemetry, local caching |
| S4 | Claude Code docs, *Environment variables*: <https://code.claude.com/docs/en/env-vars> | `03651faf1b93411c` | `CLAUDE_CONFIG_DIR` row |
| S5 | Claude Code docs, *Settings reference*: <https://code.claude.com/docs/en/settings-reference> | `5957af26e4caecdd` (a re-fetch during verification hashed `f23bc840d2771a78`, so the page changed the same day; the cited keys were re-checked and are unchanged) | `cleanupPeriodDays`, `forceLoginOrgUUID` |
| S6 | Claude Code docs, *Sessions* (<https://code.claude.com/docs/en/sessions>), *Explore the .claude directory* (<https://code.claude.com/docs/en/claude-directory>), *Memory* (<https://code.claude.com/docs/en/memory>) | `74817fda…`, `d3e92681…`, retrieved 2026-12-02 | Transcript location and format, plaintext storage, auto memory |
| S7 | Claude Code docs, *Zero data retention* (<https://code.claude.com/docs/en/zero-data-retention>), *HIPAA setup* (<https://code.claude.com/docs/en/hipaa-setup>) | `bcf625ad…`, `60c4ce4c…` | ZDR scope per organization; local data responsibility |
| S8 | Claude Code docs, *Monitoring usage* (<https://code.claude.com/docs/en/monitoring-usage>), *Server-managed settings* (<https://code.claude.com/docs/en/server-managed-settings>), *Costs* (<https://code.claude.com/docs/en/costs>) | `a166c7f9…`, `8e6b2e66…`, `0a604e0f…` | OTel prompt/body logging, org-delivered settings, per-seat allowance and admin reporting |
| S9 | Claude Code docs, *VS Code*: <https://code.claude.com/docs/en/vs-code> | `d4228d8c44b2af3b` | `environmentVariables` setting and `CLAUDE_CONFIG_DIR` |
| S10 | Claude Code docs, *Agent SDK overview*: <https://code.claude.com/docs/en/agent-sdk/overview> | `6bf994e5897cbf22` | claude.ai login note; branding guidelines |
| S11 | Anthropic **Consumer Terms of Service**: <https://www.anthropic.com/legal/consumer-terms> | Effective **Oct 8, 2025** | §2 accounts, §3 use restrictions, §4 Materials, §12 "Use of our brand" |
| S12 | Anthropic **Commercial Terms of Service**: <https://www.anthropic.com/legal/commercial-terms> | Effective **Jun 17, 2025** | B Customer Content, D.4 use restrictions, E confidentiality |
| S13 | Anthropic **Usage Policy (AUP)**: <https://www.anthropic.com/legal/aup> | Effective **Nov 12, 2026** | "Do Not Abuse Our Platform" |
| S14 | Anthropic **Privacy Policy**: <https://www.anthropic.com/legal/privacy> | Effective **Sep 10, 2026** | Training opt-out; org-linked accounts |
| S15 | Anthropic **Trademark Guidelines**: <https://www.anthropic.com/legal/trademark-guidelines> | Effective **Aug 1, 2024** | Prior approval, no affiliation implied, no trademark symbol |
| S16 | Anthropic **Service Specific Terms**: <https://www.anthropic.com/legal/service-specific-terms> | Effective **Aug 31, 2026** | A. Claude for Work (administered service); E. Development Partner Program; F. Covered Models |
| S17 | Anthropic *Supported countries*: <https://www.anthropic.com/supported-countries> (now redirects to <https://www.anthropic.com/legal/supported-regions>) | Effective Nov 12, 2026 | Saudi Arabia is listed |
| S18 | Claude Help Center, *Log in to your Claude account*: <https://support.claude.com/en/articles/13189465-logging-in-to-your-claude-account> | "Updated over a week ago" | "Authenticating to subscription plans", "Developers", multiple-accounts FAQ |
| S19 | Claude Help Center, *Use the Claude Agent SDK with your Claude plan*: <https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan> | Oct 30, 2026 | June 15 change paused; `claude -p` and third-party apps draw from subscription limits |
| S20 | Claude Help Center, *Use Claude Code with your Pro, Max, or Ultra plan*: <https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan> | Oct 30, 2026 | Official options when limits are reached; `ANTHROPIC_API_KEY` warning |
| S21 | **Microsoft Visual Studio Marketplace Publisher Agreement**: <https://aka.ms/vsmarketplace-agreement> | Effective **October 2026** (PDF `ac0adb6c9cbff80b`) | §2, §3, §4, §6, §8, §10, §11 |
| S22 | **Visual Studio Marketplace and NuGet.org Terms of Use**: <https://aka.ms/vsmarketplace-ToU> | Last updated **September 2025** (PDF `2c1776eea4fefb50`) | In-scope products only; include terms and privacy policy |
| S23 | **Visual Studio Marketplace Participation Policies**: <http://aka.ms/vsmarketplace-policies> | Last updated **June 2021** (PDF `220c1fa0fe2be4c8`), incorporated by S21 §1(n) | Base criteria, listings, competing IDEs, security events |
| S24 | *Visual Studio Code and VS Code icons and names usage guidelines*: <https://code.visualstudio.com/brand> | Retrieved 2026-12-02 | Name and icon rules |
| S25 | *Microsoft Trademark and Brand Guidelines*: <https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks/usage/general> | Retrieved 2026-12-02 | Wordmarks vs. logos; app collateral; footnote format |
| S26 | VS Code docs: *Publishing Extensions*, *Extension Manifest*, *Telemetry extension authors guide*, *Extension runtime security*, *Settings Sync*, and `vscode.d.ts` (<https://code.visualstudio.com/api/working-with-extensions/publishing-extension>, …/api/references/extension-manifest, …/api/extension-guides/telemetry, …/docs/configure/extensions/extension-runtime-security, …/docs/configure/settings-sync) | Telemetry guide approved 12/2/2026 | Name uniqueness, PAT retirement, image rules, keyword limit, telemetry rules, machine-scoped settings not synced |
| S27 | Eclipse Foundation, *Open VSX Registry FAQ*: <https://www.eclipse.org/legal/open-vsx-registry-faq/> | Last updated 8 May 2024 | Publisher Agreement + licence required |
| S28 | MIT License (OSI): <https://opensource.org/license/mit> | n/a | Notice-retention condition |
| R1 | TechCrunch, M. Zeff, "Anthropic unveils new rate limits to curb Claude Code power users", 2025-07-28 | n/a | Account sharing and reselling cited |
| R2 | VentureBeat, C. Franzen, "Anthropic cracks down on unauthorized Claude usage by third-party harnesses and rivals", 2026-01-09 | n/a | Anti-spoofing safeguards; automatic bans later reversed |
| R3 | The Register, T. Claburn, "Anthropic: No, absolutely not, you may not use third-party harnesses with Claude subs", 2026-02-20 | n/a | Legal-page clarification; OpenCode removed subscription support |
| R4 | The Register, T. Claburn, "Anthropic tosses agents into the API billing pool", 2026-05-14 | n/a | Announced June 15 programmatic budget (later paused, S19) |
| R5 | Laravel News, "Clawdbot rebrands to Moltbot after trademark request from Anthropic", 2026-01-27; TechCrunch 2026-01-30 (renamed again to OpenClaw) | n/a | Trademark enforcement precedent |
| R6 | GitHub `anthropics/claude-code` issues #24963 (closed 2026-08-17), #109077, #113469, #107106, #30538 | n/a | Anthropic collaborator reply; multi-account pain points; client-identity questions |
| R7 | Phemex/PANews report on the Usage Policy update, 2026-11-02 | n/a | Context for the Nov 12, 2026 AUP. Not re-verified and not relied on for any finding; the AUP text itself (S13) is the source. |

---

## 2. Q1: Launching the official Claude Code with a per-account `CLAUDE_CONFIG_DIR`

### 2.1 Findings

| ID | Finding | Label | Conf. | Source |
| --- | --- | --- | --- | --- |
| F1.1 | Anthropic documents per-account directories: "To stay signed in to multiple accounts at once, such as work and personal accounts, give each account its own configuration directory." It gives an alias example (`alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'`). Each directory "has its own settings, session history, and claude.ai login or API key". | VERIFIED | High | S2 §Log in with multiple accounts |
| F1.2 | The `CLAUDE_CONFIG_DIR` reference describes it as "Useful for running multiple accounts side by side". | VERIFIED | High | S4 |
| F1.3 | Credentials follow the directory. `.credentials.json` is kept under `CLAUDE_CONFIG_DIR`, and the macOS Keychain entry is keyed to that directory, so "a session with a different `CLAUDE_CONFIG_DIR` reads a different entry". | VERIFIED | High | S2 §Credential management |
| F1.4 | Caveat: "Separate directories don't keep two Claude Console sign-ins without an API key apart" because that sign-in is stored outside the configuration directory, as an Anthropic profile (default store `~/.config/anthropic`). The same section says a keyless sign-in "signs you out of any claude.ai login stored on the machine". Whether that reaches the claude.ai logins of *other* configuration folders was not tested (INFERRED risk). | VERIFIED (text); INFERRED (cross-folder effect) | High / Low | S2 §Sign in without an API key, §Anthropic profiles and federation credentials |
| F1.5 | An Anthropic collaborator closed feature request #24963 ("Support for multiple accounts / profiles") as completed on 2026-08-17. The reply said it "is possible today with the `CLAUDE_CONFIG_DIR` environment variable". | REPORTED | High | R6 |
| F1.6 | The official VS Code extension accepts `CLAUDE_CONFIG_DIR` in its `environmentVariables` setting, but only as an absolute path. | VERIFIED | High | S9 |
| F1.7 | Legal page: OAuth "is intended exclusively for purchasers of Claude … subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications". "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users." "Developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow." | VERIFIED | High | S1 |
| F1.8 | The same section adds that this does not "prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription". Anthropic "reserves the right to take measures to enforce these restrictions and may do so without prior notice". Questions about authentication methods go to sales. | VERIFIED | High | S1 |
| F1.9 | Products that "preinstall or run Claude Code" need the Commercial Terms and must meet two conditions. First, the binary is unmodified and no authentication method is removed, disabled or restricted. Second, no paying for, reselling or intermediating usage: "Each end user must authenticate with their own" credentials. Whether this applies to a free local launcher is not stated. | VERIFIED (text); INFERRED (applicability) | High / Medium | S1 |
| F1.10 | Help Center: the "preferred way" for third-party tools is API keys or linked billing. Anthropic "may at its discretion allow" some third-party tools for subscribers with usage credits, "but reserves the right to draw use of such third-party tools from usage credits rather than subscription limits". Tools that "misrepresent their identity to Anthropic's servers, attempt to route third-party traffic against subscription limits" are prohibited. | VERIFIED | High | S18 |
| F1.11 | Consumer Terms §3 prohibit access "through automated or non-human means, whether through a bot, script, or otherwise" (except via API key or explicit permission), and prohibit reverse engineering, or helping another person do either. | VERIFIED | High | S11 §3 |
| F1.12 | The AUP prohibits "Resell, proxy, or otherwise provide access to Claude through unauthorized means, including services that route requests through consumer subscriptions or misrepresent the product or client being used." | VERIFIED | High | S13 |
| F1.13 | Enforcement precedent. In January 2026 Anthropic "tightened our safeguards against spoofing the Claude Code harness", and some accounts were automatically banned by abuse filters (reportedly reversed). In February 2026 the legal page was clarified, and OpenCode removed Claude subscription support, citing "anthropic legal requests". | REPORTED | High | R2, R3 |
| F1.14 | **The terms change often.** In February 2026 the legal page said that using consumer OAuth tokens "in any other product, tool, or service" is not permitted. That sentence is **absent** from the current page (checked by `grep`, L7). A "dedicated programmatic budget" was announced for June 15, 2026 (R4) and then paused (S19). | REPORTED + VERIFIED | High | R3, R4, S19, L7 |
| F1.15 | Claude Code is proprietary. The npm package `LICENSE.md` reads "© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements …" and the official extension's `license` field says the same, so there is no right to redistribute it. | VERIFIED (local) | High | L3, L4 |
| F1.16 | Claude Code reads the undocumented `CLAUDE_CODE_ENTRYPOINT` variable. Users have asked publicly whether setting it is allowed, because a third-party tool reportedly sets it so that usage is "counted the same as Claude Code". No official answer was found. | REPORTED | Medium | R6 #107106 |
| F1.17 | Credential precedence. When several credentials exist, Claude Code uses, in order: cloud-provider credentials (`CLAUDE_CODE_USE_BEDROCK` / `_VERTEX` / `_FOUNDRY`); `ANTHROPIC_AUTH_TOKEN`; `ANTHROPIC_API_KEY` (in interactive mode only after the user approves it once); `apiKeyHelper`; `CLAUDE_CODE_OAUTH_TOKEN`; Anthropic profile and federation credentials; and only then the per-folder `/login`. In the profile tier, a profile named in `ANTHROPIC_PROFILE`, the federation variables (`ANTHROPIC_FEDERATION_RULE_ID` plus `ANTHROPIC_ORGANIZATION_ID`), and an *active* profile whose auth mode is `oidc_federation` all rank above a claude.ai login. An active `user_oauth` profile ranks below a claude.ai login that still works. A signed-in Claude apps gateway session sits outside the list and outranks all of them. After a login expires and can't be refreshed, requests "can use" another saved credential instead, "billed to its organization". | VERIFIED | High | S2 §Authentication precedence, §Anthropic profiles and federation credentials, §After the login expires |

### 2.2 Where the line is

| Behaviour | Status | Basis |
| --- | --- | --- |
| Create an empty folder per account and keep a label for it | Allowed | S2, S4 |
| Start the user's own `claude` with `CLAUDE_CONFIG_DIR=<folder>` in a terminal (same as the documented alias) | Allowed | S2, S4 |
| Point the official extension at a folder through the documented `claudeCode.environmentVariables` (absolute path) | Allowed with explicit user consent. It is a machine-scope setting (Phase 00 established fact), so changing it affects every window. | S9; INFERRED |
| User signs in with `claude auth login` or `/login` inside Claude Code. Any login code is pasted into Claude Code's own prompt. | Allowed (Anthropic's own flow) | S1, S2 |
| `claude --version`; `claude auth status` run on demand | Allowed. These are documented commands with no model request. Phase 00 established that `auth status` writes files. | S2, L1, brief |
| Read local transcripts to list sessions and start `claude --resume <id>` on request | Allowed (the user's own local data). The format is internal and unsupported. | S6; INFERRED |
| An AWM button that opens a visible terminal running `claude auth login` | Gray, acceptable. AWM starts the flow but does not take part in it. No `--email` pre-fill from stored data and no automation. | S1; INFERRED (Medium) |
| Background or periodic `claude auth status` polling | Gray, avoid. It approaches "automated or non-human means" and has file side effects. | S11 §3; brief |
| Showing per-account usage or quota | Gray, avoid. Let the user open `/usage` or `/status` inside Claude Code. | S13, S18; INFERRED |
| Reading, copying, moving, symlinking or backing up `.credentials.json`; querying Keychain, Credential Manager or libsecret; importing tokens; managing `CLAUDE_CODE_OAUTH_TOKEN` or `setup-token` | **Prohibited** | S1, S2, S11 |
| An AWM login form or webview, OAuth interception, a local callback server, browser automation, or asking for e-mail, password or verification codes | **Prohibited** | S1, S2 |
| Any request to Anthropic from AWM; background `claude -p`, Agent SDK, `/usage` polling, auto-prompts, keystroke injection | **Prohibited** | S1, S11, S18, S19 |
| Spoofing the client (e.g. setting `CLAUDE_CODE_ENTRYPOINT`, custom headers or user agents, proxy base URLs) | **Prohibited** | S13, S18, R2, R6 |
| Modifying, patching, bundling or redistributing Claude Code; restricting its authentication methods | **Prohibited** | S1, L3 |
| Rotating or pooling accounts to exceed limits; sharing accounts; reselling or intermediating usage | **Prohibited** | S1, S11, S13 (see §3) |

### 2.3 Assessment

INFERRED, confidence Medium-High. AWM is a graphical form of the alias that Anthropic documents itself. The OAuth token is obtained and used only by the unmodified Claude Code, through Anthropic's own flow. The legal page's prohibitions all concern third parties that see, hold or use credentials, run their own login, or send requests, and AWM does none of these. The remaining risk is Anthropic's interpretation and enforcement, which it reserves "without prior notice" (S1), and the frequency of policy changes (F1.14). Mitigations: REQ-LEGAL-001…005 and 038, and optionally a written confirmation from Anthropic through the sales contact listed in S1 (sign-off item SO-02).

---

## 3. Q2: Multiple accounts, account sharing and usage limits

### 3.1 Findings

| ID | Finding | Label | Conf. | Source |
| --- | --- | --- | --- | --- |
| F2.1 | Several accounts per person is expected. The Help Center FAQ "I have multiple accounts – how can I switch between them?" covers an individual account plus a Team/Enterprise account on the same e-mail, and accounts on different e-mails. The Claude Code docs use "work and personal accounts" as the example. | VERIFIED | High | S18, S2 |
| F2.2 | "Subscription plans can only be used by subscribers." Consumer Terms: "You may not share your Account login information, Anthropic API key, or Account credentials with anyone else. You also may not make your Account available to anyone else." | VERIFIED | High | S18, S11 §2 |
| F2.3 | "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." | VERIFIED | High | S1 |
| F2.4 | AUP, "Do Not Abuse Our Platform". Prohibited: "Coordinate malicious activity across multiple accounts, or create multiple accounts, to avoid detection, circumvent product guardrails, or generate identical or similar inputs that otherwise violate our Usage Policy" (the purpose clause is what makes multiple accounts prohibited); "Utilize automation in account creation"; "Circumvent a ban through the use of a different account"; "Intentionally bypass or interfere with capabilities, restrictions, or guardrails established within our products … including by circumvention of the account sign-up or log-in process"; reselling or proxying through consumer subscriptions. | VERIFIED | High | S13 |
| F2.5 | When Anthropic introduced weekly limits (effective 2025-08-28), it cited policy violations "by sharing accounts and reselling access to Claude Code". | REPORTED | High | R1 |
| F2.6 | Official options when a limit is reached: wait for the reset, enable usage credits, upgrade the plan (Pro to Max, Max to Ultra; no upgrade is listed for Ultra), or "Switch to a Claude Console account and purchase API usage credits". Switching to a *paid API* account is therefore an official path. Rotating between *subscriptions* is not listed. | VERIFIED | High | S20 |
| F2.7 | Agent SDK, `claude -p` and third-party app usage "still draw from your subscription limits" (S19, update dated June 15, 2026, which paused the previously announced separate programmatic budget; an Oct 7, 2026 update adds that Max, Ultra and Team plans include monthly API credits usable with an API key from the linked Console organization). The more recently updated S18 (2026-11-21) qualifies the third-party part: Anthropic "may at its discretion allow" certain third-party tools for paid subscribers who have enabled usage credits, and "reserves the right to draw use of such third-party tools from usage credits rather than subscription limits". | VERIFIED | High | S19, S18 (R4 for the announcement) |
| F2.8 | Team/Enterprise usage draws from a per-seat allowance. Admins can see per-user spend and usage (spend report, Enterprise Analytics API). | VERIFIED | High | S8 (costs) |
| F2.9 | No Anthropic text explicitly allows or forbids one person holding several consumer subscriptions for separate purposes. Holding extra accounts *in order to get more capacity* sits squarely in F2.3 and F2.4. | INFERRED | Medium | S1, S13 |
| F2.10 | **Agency scenario** (a separate setup for each client). This is compatible with the terms when each profile is one of: (a) the developer's own account; (b) a seat in the client's Team/Enterprise organization assigned to that developer; or (c) an API key that the client provisions "for use by the customer's own authorized users" (S1 explicitly permits this). Agency staff using a client-owned **consumer** subscription would mean the subscriber "make[s] your Account available to anyone else". | INFERRED from VERIFIED texts | High/Medium | S1, S11 §2, S18 |

### 3.2 Behaviours the product must never have

| ID | Forbidden behaviour | Basis |
| --- | --- | --- |
| FB-01 | Automatic account switching for any reason: usage or rate limit, "overloaded", authentication or expiry errors, time of day | S13 (bypass restrictions), brief |
| FB-02 | Suggestions triggered by limits ("You hit your limit, switch to Work?"), or ranking accounts by remaining quota or "headroom" | S1, S13, S18 |
| FB-03 | Round-robin, load-balancing, fail-over or "pool" modes across accounts; running the same task across several accounts | S13, S18 ("route … traffic against subscription limits") |
| FB-04 | Combined or aggregated quota views across accounts; usage dashboards built for picking which account to use next | S1, S13; INFERRED |
| FB-05 | Account sharing: exporting or importing signed-in profiles, syncing profile folders (Settings Sync, cloud drives, git), team or shared profiles, exposing a profile to Live Share guests or other people | S11 §2, S18 |
| FB-06 | Reselling or intermediation: paid tiers tied to Claude access, account brokering, proxies | S1, S12 D.4, S13 |
| FB-07 | Background model or API activity: `claude -p`, Agent SDK, `/usage` polling, scheduled prompts, keystroke or prompt injection, auto-"continue" | S11 §3, S18, S19 |
| FB-08 | Automated account creation, or bulk onboarding of new Anthropic accounts | S13 |
| FB-09 | Evading a ban or suspension, e.g. offering another account when one is disabled, suspended or refused by organization policy | S13 |
| FB-10 | Client spoofing (`CLAUDE_CODE_ENTRYPOINT`, headers, user agent); modifying the binary | S1, S13, S18, R2 |
| FB-11 | Automatic logout, automatic `claude auth logout`, deleting credentials | S2 (logout resets setup state), brief |
| FB-12 | Marketing AWM as a way to "get more usage", "avoid limits", "combine subscriptions" or "never be rate-limited" | S1, S13; INFERRED |
| FB-13 | Working around organization controls (`forceLoginOrgUUID`, `forceLoginMethod`, `allowedProviders`, managed `cleanupPeriodDays` or OTel settings) | S2, S5, S13 |

### 3.3 What is fine

- Binding each workspace deliberately to an account, then switching manually through an explicit command and confirmation, with the current binding always visible (INFERRED, High).
- Several accounts that belong to the user for separate purposes, e.g. employer organization seat and personal plan, or one client organization seat per client (F2.1, F2.10).
- If AWM ever mentions limits, it only links to Anthropic's official options in S20. Recommended: AWM does not parse Claude Code output for limits at all.

---

## 4. Q3: Data governance of cross-account history and resume

### 4.1 Findings

| ID | Finding | Label | Conf. | Source |
| --- | --- | --- | --- | --- |
| F3.1 | Claude Code sends "all user prompts and model outputs" over the network. API request bodies "can include the entire conversation history". Resuming a conversation under account B therefore sends A's conversation to Anthropic under B. | VERIFIED (mechanism) | High | S3, S8 |
| F3.2 | Consumer plans (Free/Pro/Max/Ultra): if the user allows model improvement, data is used for training and kept for 5 years; otherwise it is kept for 30 days. Even after opting out, Materials are used for training when given as Feedback or "flagged for safety review". Transcripts sent with `/feedback`, `/bug` or `/share` are kept for 5 years. So "training only if the user allows it" is not absolute. | VERIFIED | High | S3, S11 §4, S14 |
| F3.3 | Commercial (Team/Enterprise/API): "Anthropic may not train models on Customer Content from Services", unless the org opts into the Development Partner Program. Standard retention is 30 days. ZDR is per organization for qualified Enterprise accounts, and "If a developer signs in to Claude Code with a personal account or with an API key from a different organization, those sessions are not covered." Covered Models may require retention and safety review that "supersedes" ZDR. | VERIFIED | High | S12 B, S3, S7, S16 E/F |
| F3.4 | "Customer Content is Customer's Confidential Information." Team/Enterprise is "an administered service offering that enables Customer's access to and control over data submitted to the Services by Customer and its Users." | VERIFIED | High | S12 E.1, S16 A |
| F3.5 | A consumer account on an employer's e-mail domain "may be linked to the organization's Anthropic enterprise account", and the administrator may access Materials. | VERIFIED | High | S11 §2, S14 |
| F3.6 | Org controls that apply per account: server-managed settings fetched after signing in to the org; OTel export with `OTEL_LOG_USER_PROMPTS` / `OTEL_LOG_RAW_API_BODIES` (bodies may include the whole history); per-user analytics; `forceLoginOrgUUID`; `cleanupPeriodDays` used as "the number of days your records policy lets a computer keep session data". Under HIPAA, managing local data "is your organization's responsibility". The VS Code extension is outside the BAA. | VERIFIED | High | S2, S5, S7, S8 |
| F3.7 | Local transcripts are plaintext and protected only by OS permissions. By default they are kept 30 days (`cleanupPeriodDays`). Exceptions: transcripts of sessions started or last continued in Claude Desktop or Cowork are kept at any age by default (`desktopSessionCleanupPeriodDays`), and the sweep pauses when Claude Code can't determine the retention period. They may contain file contents, command output, secrets, system prompts and CLAUDE.md contents. | VERIFIED | High | S3, S6 (claude-directory §Application data, §Cleaned up automatically, §Plaintext storage) |
| F3.8 | Auto memory lives in `projects/<project>/memory/` and is on by default in local sessions. The first 200 lines or 25 KB of `MEMORY.md` "load at session start", and memory files are excluded from the retention sweep. Sharing a project directory between accounts therefore moves data on **every new session**, with no resume action, and keeps it indefinitely. Memory can also be shared outside AWM's control. `autoMemoryDirectory` is read from any settings scope, including a repository's project settings under workspace trust, so one absolute path can serve sessions from different configuration folders (INFERRED from the documented scope rules). `CLAUDE_CODE_PROJECT_DIR_NAME` makes every project launched with one configuration folder share one memory directory. | VERIFIED (facts); INFERRED (consequence) | High | S6 (memory §Storage location, §How it works) |
| F3.9 | Resuming under another account presumably writes a new local copy under the target folder, kept under the target's retention. Not verified in this area. | INFERRED | Medium | S6 |
| F3.10 | Users are already confused by unlabeled multi-account session lists in Anthropic's own desktop app (issue #113469). | REPORTED | Medium | R6 |
| F3.11 | The transcript format "is internal to Claude Code and changes between versions". Anthropic points to `/export` or its script interfaces instead. | VERIFIED | High | S6 |

### 4.2 Risk matrix (origin → target)

| Origin → target | Severity | Why | Default AWM behaviour |
| --- | --- | --- | --- |
| Organization (Team/Enterprise) → personal consumer | **High** | Content leaves commercial confidentiality and no-training terms (S12). The consumer training setting and up to 5-year retention may apply (S3). ZDR/BAA no longer covers it (S7). Likely breach of employer or client policy (INFERRED). | Only inside a project with Per-Project consent, plus a per-resume modal with a checkbox. Never "don't ask again". |
| Personal → organization | Medium-High | The organization gets "access to and control over" the content (S16 A). It may be exported via org OTel (S8) and becomes visible in org analytics (S8). | Per-resume modal |
| Org A → Org B (incl. client A → client B) | **High** | Moves content between two customers' confidential data (S12 E.1), with different retention, ZDR and admin access | Per-resume modal. Never "don't ask again". |
| Consumer A → consumer B | Medium | Different training and retention settings (S3). If the accounts belong to different people, this is also account sharing (S11). | Per-resume modal |
| Same organization, different credential (seat ↔ the org's own API key) | Low-Medium | Same customer. Billing and retention may differ (S3, S8). | Modal; "don't ask again for this pair" allowed |
| Anthropic accounts ↔ cloud provider (Bedrock / Agent Platform / Foundry) | Medium-High | Different provider agreements and data handling (S1, S3) | Per-resume modal |
| Any profile flagged HIPAA or ZDR → anything else | **Block** | PHI and BAA scope (S1, S7) | Not offered unless an administrator setting allows it |

### 4.3 Required warnings and consent

| ID | Requirement |
| --- | --- |
| W-01 | **Isolated by default.** Other accounts' sessions are neither listed nor resumable. |
| W-02 | **Enabling Per-Project sharing** shows a modal consent dialog that names the project and both accounts (label plus the account type the user declared). It lists what is shared: transcripts **and auto memory**, plus anything else the implementation shares. It explains the consequences (training, retention, administrator access, ZDR/BAA) and requires the checkbox "I am authorized to share this project's content between these accounts". Consent is recorded locally with a timestamp and can be revoked, and a persistent indicator shows that sharing is on. |
| W-03 | **Global sharing** is advanced and off by default. Enabling it needs a typed confirmation. It is unavailable while any profile is flagged HIPAA/ZDR or while the administrator lock is on. |
| W-04 | **Per-resume modal** whenever the origin account differs from the target. Wording is in §4.4. Severity follows §4.2. |
| W-05 | **Origin labels** on every session in AWM's history UI. If the origin cannot be determined, treat the session as cross-account (fail closed). |
| W-06 | **No extra copies.** AWM stores no transcript text: metadata only, rebuilt from disk, and deletions by Claude Code are honoured. Version 1 has no export or backup features. |
| W-07 | **Administrator lock.** A machine-scoped setting forces Isolated mode. |
| W-08 | **Wrong-account prevention.** The bound account label appears in the status bar, the terminal name and every resume or launch dialog. Credential overrides in the environment trigger a warning (REQ-LEGAL-006). |

### 4.4 Consent dialog texts

Use these verbatim or after legal review. Placeholders are in `{braces}`.

#### A. Enable Per-Project sharing (EN)

> **Share conversation history between accounts for this project?**  
> Project: {project}. Accounts: {A} ({typeA}) and {B} ({typeB}).  
> When sharing is on, this project's conversations and Claude Code's auto memory become available to every listed account. Any conversation you resume, and the project memory that loads when a new session starts, is sent to Anthropic under the account you are using at that moment. Accounts can have different rules for model training, data retention and administrator access. For example, an organization's administrators may be able to access data sent under its accounts, and a personal account may allow use for model training. Continue only if you are allowed to move this project's content between these accounts, including under your employer's or client's policies.  
> ☐ I am authorized to share this project's content between these accounts.  
> [Enable sharing for this project] [Cancel]

#### A. Enable Per-Project sharing (AR)

> **هل تريد مشاركة سجل المحادثات بين الحسابات لهذا المشروع؟**  
> المشروع: {project}. الحسابات: {A} ({typeA}) و{B} ({typeB}).  
> عند تفعيل المشاركة تصبح محادثات هذا المشروع والذاكرة التلقائية الخاصة ببرنامج Claude Code متاحةً لجميع الحسابات المذكورة. وأي محادثة تستأنفها، وكذلك ذاكرة المشروع التي تُحمَّل عند بدء الجلسات الجديدة، تُرسَل إلى Anthropic تحت الحساب الذي تستخدمه في تلك اللحظة. وقد تختلف قواعد تدريب النماذج والاحتفاظ بالبيانات ووصول المسؤولين من حساب إلى آخر؛ فقد يتمكن مسؤولو المؤسسة مثلًا من الوصول إلى البيانات المرسلة عبر حساباتها، وقد يسمح الحساب الشخصي باستخدام البيانات في تدريب النماذج. لا تتابع إلا إذا كان مسموحًا لك بنقل محتوى هذا المشروع بين هذه الحسابات، بما في ذلك وفق سياسات جهة عملك أو عميلك.  
> ☐ أؤكد أنني مخوَّل بمشاركة محتوى هذا المشروع بين هذه الحسابات.  
> [تفعيل المشاركة لهذا المشروع] [إلغاء]

#### B. Resume under a different account (EN)

> **Resume this conversation under a different account?**  
> This conversation was created under {source} ({sourceType}). Resuming it under {target} ({targetType}) sends the whole conversation, including any code, file contents and command output it contains, to Anthropic under {target}. A copy may then be kept in {target}'s local history under {target}'s retention settings.  
> {severity line, one of:}  
> – *Organization → personal:* "Content from an organization account may be confidential to that organization. Personal accounts follow Anthropic's consumer terms, so your model-training setting and retention period apply."  
> – *Personal → organization:* "The organization that owns {target} may be able to access and control data sent under its account."  
> – *Organization → another organization:* "This moves content between two different organizations."  
> [Resume under {target}] [Open under {source} instead] [Cancel]

#### B. Resume under a different account (AR)

> **هل تريد استئناف هذه المحادثة تحت حساب مختلف؟**  
> أُنشئت هذه المحادثة تحت الحساب {source} ({sourceType}). واستئنافها تحت الحساب {target} ({targetType}) يعني إرسال المحادثة كاملةً، بما فيها أي شيفرة أو محتوى ملفات أو مخرجات أوامر، إلى Anthropic تحت الحساب {target}، وقد يُحتفَظ بنسخة منها في السجل المحلي للحساب {target} وفق إعدادات الاحتفاظ الخاصة به.  
> – *من مؤسسة إلى حساب شخصي:* «قد يكون محتوى حساب المؤسسة سريًّا وخاصًّا بتلك المؤسسة. وتخضع الحسابات الشخصية لشروط المستهلك لدى Anthropic، فينطبق عليها إعداد تدريب النماذج ومدة الاحتفاظ الخاصان بك.»  
> – *من حساب شخصي إلى مؤسسة:* «قد تتمكن المؤسسة المالكة للحساب {target} من الوصول إلى البيانات المرسلة عبر حسابها والتحكم فيها.»  
> – *من مؤسسة إلى مؤسسة أخرى:* «سيؤدي هذا إلى نقل المحتوى بين مؤسستين مختلفتين.»  
> [الاستئناف تحت {target}] [الفتح تحت {source} بدلًا من ذلك] [إلغاء]

---

## 5. Q4: Naming, trademarks and visual identity

### 5.1 Findings

| ID | Finding | Label | Conf. | Source |
| --- | --- | --- | --- | --- |
| F4.1 | "You can accurately say, in plain text, that your product has Claude Code preinstalled or that it runs Claude Code. But you can't use the Claude Code or Anthropic names or logos as part of your own product, feature, or company name, in your own logo, or in a way that suggests Anthropic built, endorses, or is partnered with your product. Any other use … requires our written permission." | VERIFIED | High | S1 |
| F4.2 | Anthropic Trademark Guidelines cover "names, logos, brand elements". Use is only "as specifically permitted by us and only in materials we approve beforehand". No implied sponsorship or affiliation, no alterations, and "Do not use a trademark symbol with the trademarks". The guidelines tell parties that "have an existing business relationship with Anthropic" to e-mail `marketing@anthropic.com`. They describe no process for anyone else, but Consumer Terms §12 gives the same address to anyone who wants to "seek permission". So a permission request is possible without a business relationship; the guidelines just don't describe that route. | VERIFIED | High | S15, S11 §12 |
| F4.3 | Consumer Terms, "Use of our brand": no use of Anthropic's "name, logos, or other trademarks in connection with products or services other than the Services, or in any other way that implies our affiliation, endorsement, or sponsorship" without prior written permission. These terms contractually bind Intshar staff who use consumer plans. How this interacts with nominative or referential fair use is a legal question. | VERIFIED; INFERRED (interplay) | High / Medium | S11 §12 |
| F4.4 | Agent SDK branding guidance tells partners to keep their own branding and "not appear to be Claude Code or any Anthropic product". It forbids "'Claude Code' or 'Claude Code Agent'" naming and "Claude Code-branded ASCII art or visual elements that mimic Claude Code". This is not directly binding on AWM, but it shows what Anthropic expects. | VERIFIED; INFERRED (applicability) | High / Medium | S10 |
| F4.5 | Enforcement precedent: the open-source assistant "Clawdbot" was renamed to "Moltbot" after an Anthropic trademark request in January 2026 (Laravel News, 2026-01-27: the rebrand "was prompted by a trademark request from Anthropic"). A second rename, to "OpenClaw", was reported on 2026-01-30 (TechCrunch). Coverage links the request to the name's similarity to "Claude". The project's own lobster mascot "Clawd" was renamed "Molty" at the same time. The sources checked do **not** say the name referred to Claude Code's start-up mascot, or that Anthropic claims "Clawd" as a mark. | REPORTED | High (rename) / Low (mascot link) | R5 |
| F4.6 | The official extension is "Claude Code for VS Code" by publisher "Anthropic", with a Claude-logo icon and a proprietary licence. AWM UI that uses Claude names or visuals would sit right next to it in the same window, so the confusion risk is high. | VERIFIED (local) | High | L4 |
| F4.7 | The competitor "Claude Account Profiles" (MIT) puts "Claude" in its display name, and a keyword search of its README found no affiliation or trademark disclaimer. This shows market practice, not permission. | VERIFIED (local) | Medium | L5 |
| F4.8 | VS Code brand guidelines list as not OK: using the icon "to identify or promote your own … VS Code extension", and using "Visual Studio Code or VS Code — on your website, product, service". The approved naming pattern is "[My Extension Name] for Visual Studio Code". Write "Visual Studio Code" on first mention and never "vscode", "VSCode", "VSC" or "Code". Legal line: "Visual Studio Code, VS Code, and the Visual Studio Code icon are trademarks of Microsoft Corporation." Brand questions go to the address given on the page. | VERIFIED | High | S24 |
| F4.9 | Microsoft: "our logos, app and product icons … can never be used without an express license". App name, logo, description and screenshots "must be unique to you and free of Microsoft's Brand Assets", except that you may "truthfully state whether your app is compatible or interoperable … within the text description". Suggested footnote: "Microsoft, … are trademarks of the Microsoft group of companies." (Separately, Publisher Agreement §4(d) gives listed publishers a narrow, revocable licence to use "Microsoft Marks" in advertising, only as Microsoft's marketing guidelines describe. AWM's plan does not rely on it.) | VERIFIED | High | S25, S21 §4(d) |
| F4.10 | The Marketplace requires both the extension name and the display name to be unique. It blocks "name squatting" on popular extensions. "Once an extension is removed, its extension name is permanently reserved", so being forced to rename after a trademark complaint is expensive. | VERIFIED | High | S26 |

### 5.2 Usage matrix by surface

| Surface | Anthropic marks (Claude, Claude Code, Anthropic) | Microsoft marks (Visual Studio Code, VS Code, Microsoft) | Recommendation |
| --- | --- | --- | --- |
| Display name, extension ID, publisher name | **No** | **No** (the optional "… for Visual Studio Code" suffix is permitted but unnecessary) | Keep **Agent Workspace Manager** / `intshar.agent-workspace-manager` |
| Extension icon, any logo | **No** marks and no look-alikes (spark or starburst, the orange pixel mascot) | **No** VS Code icon or blue "ribbon" | Original artwork |
| `package.json` description | Yes, plain-text compatibility only | Not needed | e.g. "Bind each workspace to its own Claude Code account folder. Independent; not affiliated with Anthropic." |
| README / Marketplace overview | Yes, plain-text, accurate and necessary, plus the disclaimer | "Visual Studio Code" on first mention; trademark footnote | §9 texts |
| Keywords | `claude-code`, `claude` only (sign-off); no `anthropic`, `official` | None needed | 30 at most (S26) |
| Status bar text | **Avoid** a `Claude:` prefix | n/a | `$(account) Personal` or `AWM: Personal` |
| Status bar tooltip, walkthrough, docs | Plain text is OK, e.g. "Claude Code account profile 'Personal'" | OK | |
| Command palette category, view container and view titles | **Avoid** "Claude …" | **Avoid** | "Agent Workspace: …", "Agent Workspaces", "Accounts", "History" |
| Notifications | Never worded as if from Claude Code or Anthropic | Never worded as if from Microsoft | "Agent Workspace Manager: …" (S23 §1(d)) |
| Screenshots, GIFs, video | No Anthropic logos, Claude Code welcome banner or mascot, or official extension icons. Crop or hide them. | No VS Code or Microsoft logos | Synthetic data only |
| Trademark symbols | **Do not** add ™ or ® to Anthropic marks (S15) | Optional | |

### 5.3 Answers to the specific questions

- **"Claude: Personal" in the status bar.** *Not recommended by default* (INFERRED, Medium). A visible `Claude:` prefix acts as a feature label next to Anthropic's own UI, which comes close to using the name "as part of your own … feature … name" or in a way "that suggests Anthropic built" the feature (S1). Use `$(account) Personal` and mention Claude Code in the tooltip. A label typed by the user is the user's own content, but AWM should not ship that as the default. Sign-off item SO-01.
- **Description.** *Yes*, in plain-text, accurate and necessary form (S1, S25). Add "not affiliated with Anthropic" where space allows.
- **Keywords.** *Limited.* `claude-code` and `claude` are descriptive but not covered by any explicit permission. Medium risk under S11 §12 and S15, so they need sign-off. Omit `anthropic` and any "official"-style keyword.
- **Screenshots.** *Yes for AWM's own UI.* Never show Anthropic logos, the mascot, the Claude Code ASCII banner or VS Code logos, and use synthetic data (S1, S10, S15, S24, S25).
- **Disclaimer wording.** No exact wording is mandated by Anthropic or Microsoft. Microsoft suggests the footnote format (S25), and Anthropic forbids trademark symbols (S15). §9 gives the drafted texts.
- **Logos.** Avoid all Anthropic and Claude logos, the Claude Code start-up mascot (often called "Clawd" in community sources), and Microsoft/VS Code logos (S1, S15, S24, S25). The mascot is treated as covered because S15 extends to "brand elements, and anything we use to identify our goods and services" and S10 rules out "visual elements that mimic Claude Code". R5 does not establish that "Clawd" is a registered Anthropic mark (INFERRED caution).

---

## 6. Q5: Marketplace and distribution obligations

### 6.1 Visual Studio Marketplace

| # | Obligation | Source | Action for AWM | Label |
| --- | --- | --- | --- | --- |
| M1 | Open a Publisher Account. Acceptance must be by someone with "necessary legal authority" to bind the entity, and information must be "true, accurate, current, and complete". | S21 §2, §10(b),(f) | The agency's authorized signatory accepts; use the exact legal entity name | VERIFIED |
| M2 | Microsoft may display the support contact e-mail. "You must make technical and billing support contacts available to Microsoft via e-mail and telephone". It is unclear whether the telephone part applies to free offerings. | S21 §2, §6(c) | Role e-mail address; telephone contact pending sign-off | VERIFIED (scope Medium) |
| M3 | Licence: provide your own terms, otherwise the "Microsoft Standard Agreement" applies. Terms must be delivered for publication. | S21 §4(c), S22 §1 | MIT `LICENSE` in the VSIX root and `license` in `package.json` | VERIFIED |
| M4 | You are "solely responsible for compliance" with the licences of included open-source code | S21 §4(b) | `THIRD-PARTY-NOTICES` for bundled dependencies | VERIFIED |
| M5 | Privacy policy required "if (i) your Offering accesses, collects or transmits any Personal Data to you or a third party; or (ii) it is otherwise required by law". The Participation Policies list a Privacy Policy as a listing item. The Terms of Use say to include terms and a privacy policy "in a prominent location, such as a license file or an embedded readme file". | S21 §8(b)(ii), S23 §3(a)(7), S22 §1 | Publish `PRIVACY.md` and a README section. AWM reads account e-mails and transcripts locally, so treat the obligation as applicable. | VERIFIED; INFERRED (applicability) |
| M6 | If the offering "accesses, collects or transmits any data to you or a third party", English disclosures of items 1–6 must appear "in both the package or extension description … and the package or extension README". The items are: actions and conditions; categories and scope; use, storage, retention and sharing; destinations and jurisdictions; anonymization; and "any other details … as may be reasonably requested by Microsoft". The trigger is qualified by "to you or a third party". It is unclear whether purely local access, with nothing sent to Intshar or a third party, triggers it (open question 6). AWM launches `claude`, which sends data to Anthropic, so publish the disclosures anyway. | S21 §8(b)(iii) | §9.5 text in the README; `package.json` description points to it | VERIFIED (text); INFERRED (applicability) |
| M7 | The offering "must not install or launch executable code on the user's environment beyond what is identified in or may reasonably be expected from the Listing Information". | S21 §8(d) | State plainly that AWM launches the user-installed `claude` | VERIFIED |
| M8 | A mismatch between the offering and its listing is a ground for removal. Detailed technical documentation is required. | S21 §3(g)(iii), S23 §1(i), §3(a) | Keep claims such as "no telemetry" true; add a "How it works" section | VERIFIED |
| M9 | Notifications must be "clearly marked as coming from them (and not from Microsoft)" | S23 §1(d) | Attribute every notification to AWM | VERIFIED |
| M10 | Publishers must not "disable or otherwise change … any settings … that Microsoft manages" or circumvent technical restrictions | S23 §1(b),(e) | Never touch telemetry, update or trust settings. Prefer `ExtensionContext.environmentVariableCollection` (S26 `vscode.d.ts`) over editing `terminal.integrated.env.*`. | VERIFIED; INFERRED (scope of "settings") |
| M11 | Publishers "may not promote the availability of their other offerings … relating to competing integrated development environments (IDEs) or editors" in the Marketplace, in VS Code, or in their offerings | S23 §3(b) | The README packaged in the VSIX must not advertise Cursor or Open VSX. Put such notes on the project website. | VERIFIED |
| M12 | Offerings "may only be installed and used with In-Scope Products and Services". Users "may not install … or use Marketplace Offerings" elsewhere. | S21 §3(a), S22 §2(b) | Serve Cursor and other forks from Open VSX | VERIFIED |
| M13 | Free SKU: "Prices for free SKUs may not be increased to non-zero amounts" | S23 §4 | Keep `"pricing": "Free"`. Any paid product would need a different listing. | VERIFIED |
| M14 | No manipulation of rankings or ratings | S21 §3(j) | Process | VERIFIED |
| M15 | The publisher indemnifies Microsoft against claims that the offering infringes third-party rights or involves "misleading advertising" | S21 §11(c) | Another reason for trademark caution | VERIFIED |
| M16 | Report security incidents and vulnerabilities "at the earliest opportunity" | S21 §8(d), S23 §6 | `SECURITY.md` and an internal process | VERIFIED |
| M17 | Publishing rules: no SVG icon; README images must be `https` and not SVG (except approved badges); at most 30 keywords; unique name and display name; secret scanning; **global PATs retired on 2026-12-01**, so use Trusted Publishing or federated identity | S26 | CI/CD and asset rules | VERIFIED |
| M18 | Telemetry: respect `isTelemetryEnabled` / `onDidChangeTelemetryEnabled`; no PII; tag settings `telemetry`/`usesOnlineServices`; optional `telemetry.json` | S26 | AWM ships **no** telemetry. If that ever changes, these rules apply before release. | VERIFIED |
| M19 | The verified-publisher badge requires 6 months on the Marketplace and a domain at least 6 months old. VS Code asks users to trust third-party publishers on first install. | S26 | Plan for launching as an unverified publisher | VERIFIED |

### 6.2 Open VSX (Cursor and other VS Code forks)

- All publishers must "Sign the Eclipse Foundation Open VSX Publisher Agreement" and "Ensure all extensions are published under a license". Publishers who don't sign cannot publish. The licence does not have to be OSI-approved. (S27, VERIFIED, High)
- On 2026-01-28 the Eclipse Foundation announced pre-publish checks for Open VSX to "Detect clear cases of extension name or namespace impersonation" and "Flag accidentally published credentials or secrets" (C. Guindon, "Strengthening supply-chain security in Open VSX", <https://blogs.eclipse.org/post/christopher-guindon/strengthening-supply-chain-security-open-vsx>). (VERIFIED for the announcement, High. Whether the checks now *block* publication on the hosted registry was not confirmed: Medium.)
- The same neutral README works for both registries. Anthropic itself distributes its extension on Open VSX for forks, and S9 links to it. (VERIFIED, S9)

### 6.3 MIT licence

- Permission is granted provided "the above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software". The software is provided "AS IS". (S28, VERIFIED)
- Action: a `LICENSE` file with the agency's correct legal name in the copyright line, plus notices for every bundled dependency. Bundling (e.g. with esbuild) can strip licence headers, so generate a notices file during the build. (INFERRED, High)

---

## 7. Q6: What should block public release

Summary only; details and owners are in §10.

1. **Naming and trademark plan.** Display name, description, keywords, status-bar label, command categories, icon, screenshots (SO-01).
2. **Anthropic-facing positioning.** The interpretation in §2.3, and optionally written confirmation (SO-02, SO-03).
3. **Cross-account sharing scope and consent texts.** Version 1 could ship with Per-Project sharing only and Global sharing hidden (SO-04).
4. **Privacy policy, §8(b)(iii) disclosures, support e-mail and Microsoft technical contact** (SO-05).
5. **Publisher identity.** Legal entity name for the copyright line and the publisher display name, and the signatory for the Microsoft and Eclipse agreements (SO-06, SO-07).
6. **Arabic texts** reviewed by a native-speaking legal reviewer (SO-08).
7. **The agency's internal per-client account practice** (SO-09). This matters if the product is marketed with "one account per client".
8. **Clean-room attestation and provenance review** (SO-10).
9. **Marketing copy** free of any "more usage / avoid limits" claims (SO-12).

---

## 8. Compliance checklist

| ID | Requirement | Source | Product impact | Verification | Label / conf. |
| --- | --- | --- | --- | --- | --- |
| REQ-LEGAL-001 | Never read, copy, move, link, back up, import, export or transmit Claude credentials (`.credentials.json`, `CLAUDE_CODE_OAUTH_TOKEN`, API keys). Never query the macOS Keychain, Windows Credential Manager or libsecret. | S1, S2, S11 §2 | Sharing, cleanup and detection code must exclude credential files. Login state comes only from official CLI output, on demand. | CI denylist grep (`.credentials.json`, `find-generic-password`, `keytar`, `CredRead`, `secret-tool`); fixture tests for copy and link routines; code review | VERIFIED / High |
| REQ-LEGAL-002 | Sign-in only through Anthropic's own flow in the unmodified Claude Code. AWM may open a visible terminal running `claude auth login`, or tell the user to run `/login`. No AWM login form or webview, no OAuth callback server, no browser automation, no requests for e-mail, password or verification codes. | S1, S2, S18 | The "Add account" wizard is: create folder → open terminal → user completes sign-in → user clicks "Check status" | UX review; e2e test that no input box or webview requests secrets; spawn allowlist | VERIFIED / High |
| REQ-LEGAL-003 | Never modify, patch, wrap, bundle or redistribute Claude Code (CLI or extension). Never restrict its authentication methods. | S1, L3, S11 §3 | Requires a user-installed Claude Code. The VSIX ships no Anthropic binaries. Don't force `--claudeai`. | `vsce ls` content check; code review | VERIFIED / High |
| REQ-LEGAL-004 | Never misrepresent the client. AWM must not set `CLAUDE_CODE_ENTRYPOINT`, `ANTHROPIC_CUSTOM_HEADERS`, user-agent overrides or proxy base URLs on its own. | S13, S18, R2, R6 | The environment builder adds only `CLAUDE_CONFIG_DIR` plus documented variables the user chose | Unit tests on the environment builder; CI grep | VERIFIED + REPORTED / High |
| REQ-LEGAL-005 | AWM generates no traffic to Anthropic and does not drive Claude Code non-interactively: no `-p/--print`, Agent SDK, `/usage` polling, scheduled or automatic prompts, keystroke injection or auto-"continue". Allowed spawns: interactive `claude`, `--resume`/`--continue` (user-initiated), `--version`, `auth status` on demand, and `auth login` in a visible terminal at the user's request (REQ-LEGAL-002). | S11 §3, S1, S18, S19 | No quota features, no AI-generated titles or summaries | Spawn allowlist in code plus tests; egress test of the extension host | VERIFIED / High |
| REQ-LEGAL-006 | Before launch, detect credential or provider overrides by variable **name** (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_PROFILE`, `ANTHROPIC_FEDERATION_RULE_ID` + `ANTHROPIC_ORGANIZATION_ID`, `CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY`) and warn that they override the per-folder login (F1.17). Some overrides can't be detected by variable name, and AWM must not read the Anthropic profile store or credential files to find them: `apiKeyHelper` in a settings file, an active `oidc_federation` profile, and a signed-in Claude apps gateway session. Say so in the warning text and point the user to `/status`. Also warn that keyless Console sign-ins are not separated by folder (F1.4), and that after a login expires, requests can fall back to another saved credential billed to that credential's organization. | S2, S20 | Prevents silent wrong-account data flow and unexpected billing | Test matrix with each variable set; UX review | VERIFIED / High |
| REQ-LEGAL-007 | Account choice is always deliberate. Binding or switching needs explicit user action, plus confirmation when sessions are running. Never switch automatically, and never silently re-point other windows. | Brief, S13 | Changing the machine-scoped official setting must not silently move other windows. Prefer per-process environment. | Two-window e2e test; review | INFERRED / High |
| REQ-LEGAL-008 | Limit neutrality: no parsing of limit messages; no switch prompts on limit or authentication errors; no ranking by quota; no pooling, round-robin or fail-over; no combined quota display. If limits are mentioned at all, link only to Anthropic's official options. | S1, S13, S18, S20, R1 | Removes cross-account quota features | Code review; e2e with simulated limit output → no prompt | VERIFIED + INFERRED / High |
| REQ-LEGAL-009 | No account sharing. No export or import of signed-in profiles and no syncing of profile folders. Profile definitions are machine-scoped or stored in local state, so Settings Sync skips them. No exposure to Live Share guests. Onboarding asks the user to confirm each account is theirs or one they are authorized to use. | S11 §2, S18, S26 | Settings schema uses `scope: machine`; no "share profile" feature | Manifest check; Settings Sync test | VERIFIED / High |
| REQ-LEGAL-010 | No reselling or intermediation: free, no paid tier tied to Claude access, never pays for, proxies or brokers usage | S1, S12 D.4, S13, S23 §4 | Business-model constraint; `"pricing": "Free"` | Listing review | VERIFIED / High |
| REQ-LEGAL-011 | No automated account creation and no ban or suspension evasion. Never offer another account when one is disabled, suspended or refused by policy. | S13 | Errors show Claude Code's own message plus official help links | Code review; e2e with simulated errors | VERIFIED / High |
| REQ-LEGAL-012 | Respect organization controls (managed and server-managed settings, `forceLoginOrgUUID`, `forceLoginMethod`, `allowedProviders`, `cleanupPeriodDays`, OTel). Never bypass them or write managed settings. Explain the error and stop. | S2, S5, S8, S13 | Some profiles will not work on managed machines, which is correct | Test with a managed-settings fixture in a VM or container | VERIFIED / High |
| REQ-LEGAL-013 | Never log out automatically, run `claude auth logout`, or delete credentials or profile folders without an explicit, confirmed request. Prefer telling the user to run `/logout`. | S2, brief | Removing a profile = AWM forgets it; deleting the folder is a separate confirmed step | Code review; tests | VERIFIED + INFERRED / High |
| REQ-LEGAL-014 | Isolated by default. Per-Project sharing is opt-in with informed consent; Global sharing is advanced, off by default and needs typed confirmation. Consent is recorded locally (what, who, when) and can be revoked. | S3, S7, S8, S11 §2, S12 E.1, S16 A | Sharing UI and consent ledger; defaults | UX review; tests on defaults | VERIFIED + INFERRED / High |
| REQ-LEGAL-015 | A per-resume modal whenever origin and target accounts differ, stating that the whole conversation is sent under the target and which rules change. No "don't ask again" for organization ↔ personal or org A ↔ org B. Profiles flagged HIPAA or ZDR are excluded unless an administrator allows them. | S3, S7, S8, S16 | Resume flow; account-type tags | E2E tests per §4.2 row | VERIFIED + INFERRED / High |
| REQ-LEGAL-016 | Account type (personal/consumer, organization, Console/API, cloud provider, plus optional ZDR/HIPAA flag) is declared by the user, optionally pre-filled from `claude auth status` output. It is never derived from credential files. | S1, S2 | Drives warning severity | Review | INFERRED / Medium |
| REQ-LEGAL-017 | Consent covers everything that flows: transcripts, **auto memory** (loads at session start and is exempt from the retention sweep) and any other shared project data | S6 | Memory sharing is named explicitly or excluded | Test that memory is not shared without consent | VERIFIED + INFERRED / High |
| REQ-LEGAL-018 | No retention extension. No copies or caches of transcript text. The index holds metadata only, is rebuilt from disk and drops what Claude Code deleted (`cleanupPeriodDays`, `claude purge`). No export or backup in version 1. Tell the user that a cross-account resume may create a copy under the target (to be confirmed technically, F3.9). | S3, S5, S6, S7 | Storage design; consent text | Storage audit; deletion-propagation test | VERIFIED + INFERRED / High |
| REQ-LEGAL-019 | Treat transcript content as sensitive. AWM never sends it off the device, never logs it, never copies it to the clipboard automatically, and shows it only in webviews with a strict CSP. A presentation mode masks e-mails and organization names. | S6, S21 §8(d) | Logging policy; webview CSP | Log review; tests | VERIFIED + INFERRED / High |
| REQ-LEGAL-020 | An administrator lock: a machine-scoped setting that forces Isolated mode | INFERRED (mirrors S2, S5) | Setting plus enforcement | Test | INFERRED / Medium |
| REQ-LEGAL-021 | Wrong-account prevention. The bound account label appears in the status bar, the terminal name and every launch or resume dialog. | S7, S3 | UI | UX review | INFERRED / High |
| REQ-LEGAL-022 | The product identity (display name, ID, publisher, icon, categories, view titles) contains and imitates no third-party marks: Claude, Claude Code, Anthropic, Visual Studio, VS Code, or their logos. Out of caution it also avoids the mascot name "Clawd" (an Anthropic brand element, not a confirmed registered mark; see §5.3). | S1, S15, S24, S25, S26, R5 | Name stays "Agent Workspace Manager"; category "Agent Workspace" | Manifest lint in CI; asset review | VERIFIED / High |
| REQ-LEGAL-023 | References to Anthropic or Microsoft products are plain-text, accurate and necessary only. No logos. No "official", "certified", "partner" or "endorsed". No ™/® on Anthropic marks. No UI or ASCII art that mimics Claude Code. | S1, S10, S11 §12, S15, S24, S25 | Copy guidelines | Copy review checklist | VERIFIED / High |
| REQ-LEGAL-024 | Default status-bar text is `$(account) <label>` (or `AWM: <label>`), never `Claude: <label>`. The tooltip may name the "Claude Code account profile". Notifications are attributed to AWM. | S1, S23 §1(d) | String table | UI string review | INFERRED / Medium (sign-off) |
| REQ-LEGAL-025 | Keywords: 30 at most, descriptive only. At most `claude-code` and `claude` (sign-off). No `anthropic`, "official" or competitor names. | S26, S25, S1, S11 §12 | `package.json` | Manifest review | INFERRED / Medium (sign-off) |
| REQ-LEGAL-026 | Media shows AWM UI with synthetic data only: no real e-mails, organizations, paths or tokens. Official extension icons and the Claude Code banner and mascot are hidden. No VS Code or Microsoft logos. Images use `https` and no SVG. | S1, S10, S15, S24, S25, S26 | Asset production rules | Asset review before publishing | VERIFIED / High |
| REQ-LEGAL-027 | The §9 disclaimers appear at the top of the README, in a README "Legal" section, in the Marketplace overview, in the About view and walkthrough, and in a `NOTICE` file, in English and Arabic | S15, S24, S25, S11 §12 | Documentation | Doc review | INFERRED / High |
| REQ-LEGAL-028 | Name Microsoft's product correctly: "Visual Studio Code" on first mention, then "VS Code". Never "vscode", "VSCode", "VSC" or "Code" in prose. | S24 | Copy | Copy lint | VERIFIED / High |
| REQ-LEGAL-029 | The Publisher Agreement is accepted by an authorized signatory. A support e-mail (role address) is displayed. Technical and billing contacts are available to Microsoft. | S21 §2, §6(c), §10(b) | Owner task | Owner checklist | VERIFIED / High (telephone requirement for free offerings: Medium) |
| REQ-LEGAL-030 | MIT `LICENSE` at the repository and VSIX root with the correct legal entity; `license` in `package.json`; `THIRD-PARTY-NOTICES` for bundled dependencies | S21 §4(b),(c), S26, S27, S28 | The build generates the notices | `vsce ls`; licence scan in CI | VERIFIED / High |
| REQ-LEGAL-031 | A privacy policy (`PRIVACY.md` plus a README section) and the §8(b)(iii) disclosures in English, in both the description and the README, even when the answer is "AWM transmits nothing" | S21 §8(b)(ii),(iii), S22 §1, S23 §3(a)(7) | Documentation; `package.json` description points to it | Doc review at every release | VERIFIED / High |
| REQ-LEGAL-032 | No telemetry, crash reporting, update checks or remote configuration in AWM; audit dependencies for phone-home behaviour. If telemetry is ever added it must be opt-in, follow the VS Code telemetry rules and come with an updated privacy policy first. | S26, S21 §8 | Architecture | Egress test; dependency review | VERIFIED / High |
| REQ-LEGAL-033 | The listing discloses that AWM launches the user-installed `claude` and reads and writes files in the folders the user registers, and AWM launches nothing else | S21 §8(d) | README "How it works" and "Data & privacy" | Doc-vs-code review | VERIFIED / High |
| REQ-LEGAL-034 | Notifications clearly come from AWM. Microsoft-managed settings are never changed. VS Code restrictions are never circumvented (no proposed APIs). Prefer `environmentVariableCollection` for terminal environment. | S23 §1(b),(d),(e), S26 | Implementation choices | Code review | VERIFIED + INFERRED / Medium-High |
| REQ-LEGAL-035 | Distribution scope: the Microsoft Marketplace build targets in-scope products only, and nothing in it promotes competing editors. Forks are served via Open VSX after signing the Eclipse agreement. | S21 §3(a), S22 §2(b), S23 §3(b), S27 | Neutral README; fork notes on the website | Listing review | VERIFIED / High |
| REQ-LEGAL-036 | Release hygiene: Trusted Publishing or federated identity (PATs are retired); no secrets in the VSIX; `SECURITY.md`; incident reporting | S26, S21 §8(d), S23 §6 | CI/CD | Release checklist | VERIFIED / High |
| REQ-LEGAL-037 | Clean-room provenance: no code, prose or assets copied from the official extension or CLI or from competitors. Compliance-critical behaviour relies on documented interfaces, not on knowledge gained by inspecting Anthropic's bundle. | S11 §3, S12 D.4, L3, S21 §4(b) | PR template attestation; design docs cite public docs | Provenance review | VERIFIED + INFERRED / High |
| REQ-LEGAL-038 | Watch for terms changes. Re-check S1, S2, S11–S13, S18–S21 and S23 before each release and keep a dated "legal assumptions" log. Policy changes are handled by releases, with no remote kill-switch. | R3, R4, S19 | Process | Release checklist | REPORTED + INFERRED / High |
| REQ-LEGAL-039 | An acceptable-use notice in onboarding and the walkthrough: use only authorized accounts, don't share them, don't use multiple accounts to get around limits, follow employer and client policies | S11, S13, S18 | Walkthrough step | UX review | INFERRED / High |
| REQ-LEGAL-040 | Personal data minimization. Account e-mails and organization names are shown only on request, never persisted by AWM, and never included in logs or error output. | S21 §8, S26 (no PII) | Implementation | Code review | INFERRED / Medium-High |

---

## 9. Disclaimer and notice texts (English and Arabic)

Neither Anthropic nor Microsoft mandates exact wording. These texts follow S1, S11 §12, S15 (no trademark symbols), S24 and S25 (footnote format). Replace `{support e-mail}`. If the agency has a registered Arabic trade name, the owner may add it next to "Intshar Marketing Agency".

### 9.1 One-line (Marketplace short description suffix, status-bar tooltip footer)

- **EN:** Independent extension by Intshar Marketing Agency. Not affiliated with or endorsed by Anthropic or Microsoft.
- **AR:** إضافة مستقلة من Intshar Marketing Agency، غير تابعة لشركة Anthropic أو شركة Microsoft، ولا تحظى بتأييد أيٍّ منهما.

### 9.2 Short notice (top of README / Marketplace overview)

#### Short notice (English)

> Agent Workspace Manager is an independent, free extension published by Intshar Marketing Agency. It is not affiliated with, sponsored by, or endorsed by Anthropic, PBC or Microsoft Corporation. It works with Claude Code, which you install and sign in to separately, through Anthropic's own sign-in flow and under Anthropic's terms. Agent Workspace Manager never asks for, reads, stores or transmits your passwords, tokens, API keys or verification codes. Anthropic, Claude and Claude Code are trademarks of Anthropic, PBC. Microsoft, Visual Studio Code and VS Code are trademarks of the Microsoft group of companies. Other names may be trademarks of their respective owners.

#### Short notice (Arabic)

> إضافة «Agent Workspace Manager» إضافةٌ مستقلة ومجانية تنشرها «Intshar Marketing Agency»، وهي غير تابعة لشركة Anthropic, PBC ولا لشركة Microsoft Corporation، ولا تحظى برعاية أيٍّ منهما أو تأييدها. تعمل الإضافة مع برنامج Claude Code الذي تثبّته وتسجّل الدخول إليه بنفسك بشكل منفصل، من خلال مسار تسجيل الدخول الخاص بشركة Anthropic ووفق شروطها. ولا تطلب الإضافة كلمات المرور أو رموز الوصول أو مفاتيح API أو رموز التحقق، ولا تقرؤها ولا تخزّنها ولا ترسلها. إن Anthropic وClaude وClaude Code علاماتٌ تجارية لشركة Anthropic, PBC، وإن Microsoft وVisual Studio Code وVS Code علاماتٌ تجارية لمجموعة شركات Microsoft، وقد تكون الأسماء الأخرى علاماتٍ تجارية لأصحابها.

### 9.3 Full legal notice (README "Legal" section, About view, last walkthrough step)

#### Full legal notice (English)

> **Independence.** Agent Workspace Manager is an independent, free project published by Intshar Marketing Agency. It is not affiliated with, sponsored by, endorsed by, or approved by Anthropic, PBC or Microsoft Corporation.
>
> **What it does.** It helps you keep a separate Claude Code configuration folder for each account you are authorized to use, and it starts the Claude Code software that you installed yourself, pointed at the folder you chose. It does not modify, include or redistribute Claude Code.
>
> **Signing in.** You sign in only inside Claude Code, through Anthropic's own sign-in flow. Agent Workspace Manager never sees, collects, stores, copies or transmits your passwords, OAuth or session tokens, API keys, one-time codes or other credentials, and never reads your system keychain or credential store.
>
> **Your responsibilities.** Each account you use is governed by its own agreement with Anthropic (Consumer Terms or Commercial Terms, and the Usage Policy) and by any policies of your employer, client or organization. Use only accounts you are authorized to use. Do not share accounts or credentials with others, and do not use multiple accounts to get around usage limits or other restrictions. Agent Workspace Manager never switches accounts automatically.
>
> **Conversation history.** Resuming or sharing a conversation across accounts sends its contents to Anthropic under the other account, where different rules for data use, retention and administrator access may apply. Agent Workspace Manager keeps accounts isolated by default and asks for your confirmation before any cross-account use.
>
> **Privacy.** Agent Workspace Manager collects no telemetry and sends no data to Intshar Marketing Agency or any other third party. Claude Code itself communicates with Anthropic under your account's terms and Anthropic's Privacy Policy.
>
> **No warranty.** Provided "as is" under the MIT License, without warranty of any kind.
>
> **Trademarks.** Anthropic, Claude and Claude Code are trademarks of Anthropic, PBC. Microsoft, Visual Studio Code and VS Code are trademarks of the Microsoft group of companies. Other names may be trademarks of their respective owners.
>
> **Contact.** {support e-mail}

#### Full legal notice (Arabic)

> **الاستقلالية.** إضافة «Agent Workspace Manager» مشروعٌ مستقل ومجاني تنشره «Intshar Marketing Agency»، وهي غير تابعة لشركة Anthropic, PBC ولا لشركة Microsoft Corporation، ولا ترعاها أو تؤيدها أو تعتمدها أيٌّ من الشركتين.
>
> **وظيفة الإضافة.** تساعدك الإضافة على الاحتفاظ بمجلد إعدادات مستقل لبرنامج Claude Code لكل حساب يحق لك استخدامه، وتشغّل برنامج Claude Code الذي ثبّتَّه بنفسك موجِّهةً إياه إلى المجلد الذي اخترته. ولا تعدّل الإضافةُ برنامجَ Claude Code ولا تضمّنه في حزمتها ولا تعيد توزيعه.
>
> **تسجيل الدخول.** يتم تسجيل الدخول داخل Claude Code فقط، عبر مسار تسجيل الدخول الخاص بشركة Anthropic. ولا ترى الإضافة كلمات المرور أو رموز الوصول أو رموز الجلسات أو مفاتيح API أو رموز التحقق لمرة واحدة أو أي بيانات اعتماد أخرى، ولا تجمعها ولا تخزّنها ولا تنسخها ولا ترسلها، ولا تقرأ سلسلة المفاتيح في نظامك أو مخزن بيانات الاعتماد.
>
> **مسؤولياتك.** يخضع كل حساب تستخدمه لاتفاقيته الخاصة مع Anthropic (شروط المستهلك أو الشروط التجارية، وسياسة الاستخدام)، ولأي سياسات لدى جهة عملك أو عميلك أو مؤسستك. لا تستخدم إلا الحسابات المصرَّح لك باستخدامها، ولا تشارك الحسابات أو بيانات الاعتماد مع غيرك، ولا تستخدم حسابات متعددة للالتفاف على حدود الاستخدام أو أي قيود أخرى. ولا تبدّل الإضافة الحسابات تلقائيًّا أبدًا.
>
> **سجل المحادثات.** إن استئناف محادثةٍ أو مشاركتها بين الحسابات يعني إرسال محتواها إلى Anthropic تحت الحساب الآخر، حيث قد تنطبق قواعد مختلفة لاستخدام البيانات والاحتفاظ بها ووصول المسؤولين إليها. وتُبقي الإضافة الحسابات معزولةً افتراضيًّا، وتطلب تأكيدك قبل أي استخدام عابر للحسابات.
>
> **الخصوصية.** لا تجمع الإضافة أي بيانات قياس عن بُعد (Telemetry)، ولا ترسل أي بيانات إلى Intshar Marketing Agency أو إلى أي طرف ثالث. أما برنامج Claude Code نفسه فيتواصل مع Anthropic وفق شروط حسابك وسياسة الخصوصية لدى Anthropic.
>
> **إخلاء الضمان.** تُقدَّم الإضافة «كما هي» بموجب رخصة MIT، دون أي ضمان من أي نوع.
>
> **العلامات التجارية.** إن Anthropic وClaude وClaude Code علاماتٌ تجارية لشركة Anthropic, PBC، وإن Microsoft وVisual Studio Code وVS Code علاماتٌ تجارية لمجموعة شركات Microsoft، وقد تكون الأسماء الأخرى علاماتٍ تجارية لأصحابها.
>
> **التواصل.** {support e-mail}

### 9.4 About / tooltip snippet

- **EN:** Agent Workspace Manager {version}. Independent extension by Intshar Marketing Agency, not affiliated with Anthropic or Microsoft. Works with Claude Code (installed separately).
- **AR:** إضافة Agent Workspace Manager، الإصدار {version}: إضافة مستقلة من Intshar Marketing Agency، غير تابعة لشركة Anthropic أو شركة Microsoft. تعمل مع برنامج Claude Code الذي يُثبَّت بشكل منفصل.

### 9.5 Data & privacy disclosure (required in English, S21 §8(b)(iii))

Place this in the README and summarize it in the description. Items in brackets depend on final design.

> **Data & privacy**
> 1. **When data is accessed or transmitted.** Agent Workspace Manager (AWM) transmits no data to Intshar Marketing Agency or to any third party, either when you act or in the background. When *you* start or resume a session, AWM launches Claude Code (installed by you). Claude Code then sends your prompts, code and conversation context to Anthropic, or to the cloud provider you configured, under *your* account and *that* provider's terms.
> 2. **Categories and scope.** AWM reads, only on your device: the profile folders you register (names and paths); Claude Code session files and metadata in those folders, to list and resume conversations; and the output of `claude --version` [and `claude auth status`, which may include your account e-mail and organization]. AWM never reads credential files or your keychain. AWM writes its own settings (profile labels, workspace bindings, sharing choices and consent records) [and, only with your approval, the Claude Code extension setting `claudeCode.environmentVariables`].
> 3. **Use, storage, retention, sharing.** This information is used only to provide AWM's features. It is stored locally in VS Code's settings and extension storage, kept until you remove the profile or uninstall AWM, and never shared.
> 4. **Where it goes.** It stays on your device. Profile settings are machine-scoped and are not synchronized by Settings Sync.
> 5. **Anonymization.** Not applicable, because AWM sends no data off your device.
> 6. **Questions.** {support e-mail}. Privacy policy: {PRIVACY.md link}.

### 9.6 Placement and rendering notes

- Marketplace pages are left-to-right. Wrap Arabic blocks in `<div dir="rtl" lang="ar">` where HTML is allowed. In webviews and the About view, set `dir="rtl"`. Each Arabic sentence above starts with an Arabic word to avoid bidirectional-text glitches. (INFERRED)
- Never append ™ or ® to "Claude", "Claude Code" or "Anthropic" (S15).

---

## 10. Items needing owner / legal sign-off

| ID | Item | Why | Recommended default |
| --- | --- | --- | --- |
| SO-01 | Trademark usage plan: display name, short description, keywords, status-bar text, command categories, icon, screenshots | S1, S11 §12 and S15 are restrictive; Anthropic enforces (R5); the Marketplace indemnity covers IP claims (S21 §11(c)) | As in §5.2. No "Claude" in name, icon or status-bar prefix; keywords `claude-code`/`claude` only if approved. |
| SO-02 | Accept the §2.3 interpretation (launcher model is consistent), or seek written confirmation from Anthropic | S1 says Anthropic may enforce "without prior notice" and directs questions to sales | Optional confirmation via the S1 sales contact before a public launch |
| SO-03 | Decide whether the S1 section on products that "preinstall or run Claude Code" applies to AWM, and therefore whether Intshar must accept the Commercial Terms | The text is ambiguous for local launchers | Treat as applicable. Its conditions are already met by REQ-001…005 and 010. |
| SO-04 | Sharing scope for version 1 (Per-Project only? Global hidden?), the §4.4 consent texts, and blocking HIPAA/ZDR profiles by default | Data moves between legal regimes (§4) | Ship Isolated plus Per-Project; hide Global; block HIPAA/ZDR |
| SO-05 | Privacy policy and §9.5 disclosure, hosting URL, support e-mail, telephone contact for Microsoft | S21 §2, §6(c), §8(b) | `PRIVACY.md` in the repo and README; role e-mail address |
| SO-06 | Publisher identity: exact legal entity name (copyright line, publisher display name); domain for later verification | S21 §10(f), S26 | Use the registered legal name consistently |
| SO-07 | Signatory for the Microsoft Publisher Agreement and the Eclipse Open VSX Publisher Agreement | S21 §10(b), S27 | A director or authorized officer |
| SO-08 | Arabic texts (§4.4, §9) reviewed by a native-speaking legal reviewer; RTL rendering check | Quality and legal accuracy | Review before release |
| SO-09 | The agency's own per-client Claude access policy: no client-owned consumer subscriptions used by staff; use client organization seats or client-provisioned API keys | F2.10 (S1, S11 §2, S18) | Written internal policy |
| SO-10 | Clean-room attestation; review of any Phase 00 knowledge obtained by inspecting the official extension bundle, re-grounded in public documentation | S11 §3 (reverse engineering), S12 D.4, L3 | Design depends only on documented interfaces |
| SO-11 | Interpretation of Participation Policies §1(e) for any feature that writes VS Code settings or the official extension's settings | S23 §1(e) wording is broad | Use APIs (environment variable collection) and explicit consent |
| SO-12 | Marketing copy (README, website, social media) free of any "more usage", "avoid limits", "official" or "partner" claims | S1, S13, S21 §11(c) | Copy review checklist |
| SO-13 | Data-protection obligations in the publisher's jurisdiction (e.g. if operating from Saudi Arabia) for support communications | Not researched here | Legal counsel |

---

## 11. Evidence log (local experiments and read-only queries)

`$SCRATCH` below is this session's private scratch folder; its path is not reproduced here. No real configuration folder was used.

| ID | Exact command | Result |
| --- | --- | --- |
| L1 | `env -u CLAUDECODE CLAUDE_CONFIG_DIR="$SCRATCH/legal/cfg-version" claude --version` | `2.1.221 (Claude Code)`, exit 0. The folder stayed empty, so the command had no side effects. |
| L2 | `env -u CLAUDECODE CLAUDE_CONFIG_DIR="$SCRATCH/legal/cfg-help" claude auth login --help` | Options `--claudeai` (default), `--console`, `--email <email>`, `--sso`. The folder stayed empty. |
| L3 | `cat ~/.nvm/versions/node/v24.11.1/lib/node_modules/@anthropic-ai/claude-code/LICENSE.md`; `package.json` `license` field | `LICENSE.md` reads "© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: <https://code.claude.com/docs/en/legal-and-compliance>." The `license` field is "SEE LICENSE IN README.md". |
| L4 | `node -e '…require(<ext>/package.json)…'` on `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64` | displayName "Claude Code for VS Code", publisher "Anthropic", icon `resources/claude-logo.png`, proprietary `license` string, keywords `claude, sonnet, ai, mcp, agent` |
| L5 | Same as L4 on `~/.vscode/extensions/kuon.claude-account-profiles-0.7.0`; `grep -n -iE "affiliat\|trademark\|not (an )?official"` on its README | displayName "Claude Account Profiles", license MIT. No disclaimer matches. |
| L6 | `gh issue view 24963 --repo anthropics/claude-code --json …`; `gh issue view 109077 …`; `gh issue view 107106 …`; `gh search issues --repo anthropics/claude-code "multiple accounts"` (all read-only) | #24963 closed as COMPLETED on 2026-08-17. A COLLABORATOR reply points to `CLAUDE_CONFIG_DIR`. Other issues as cited. |
| L7 | `curl -sSL https://code.claude.com/docs/en/<page>.md`; HTML-to-text for anthropic.com and support pages; `pdftotext -layout` for Microsoft PDFs; `grep -c "in any other product" legal-and-compliance.md` returned `0` | Hashes are in §1.2. The February 2026 sentence quoted in R3 is absent from the current S1. |

---

## 12. Design implications for Agent Workspace Manager

1. **Account model without credentials.** A profile is a label, an absolute folder path and a user-declared account type, with an optional ZDR/HIPAA flag. AWM stores no credential state. "Signed in?" is answered only by running the official `claude auth status` on demand. (REQ-001, 016)
2. **Launcher-only architecture.** AWM's only interaction with Anthropic software is spawning the user's `claude`, or configuring the official extension through documented settings, with `CLAUDE_CONFIG_DIR`. AWM has no HTTP client to Anthropic. A spawn-argument allowlist (`claude`, `--resume`, `--continue`, `--version`, `auth status`, `auth login`) is enforced in code and in CI. (REQ-003, 005)
3. **Sign-in UX.** "Sign in" opens a terminal named for the profile (e.g. "Sign in: Personal") running `claude auth login` with `CLAUDE_CONFIG_DIR` set. There is no `--email` pre-fill from stored data, and any login code goes into Claude Code's own prompt. AWM re-checks status only when the user asks. (REQ-002)
4. **Environment hygiene.** The child environment is the user's environment plus `CLAUDE_CONFIG_DIR`. AWM never adds `CLAUDE_CODE_ENTRYPOINT`, headers or base URLs. It warns, by variable name, about credential and provider overrides and about keyless Console sign-ins. The warning also says that some overrides can't be detected by name (`apiKeyHelper`, an active federation profile, a gateway session; F1.17) and points the user to `/status`. Removing an override for one launch is offered only as an explicit user choice. (REQ-004, 006)
5. **Switching UX with no hooks into limits.** Workspaces are bound through an explicit command and QuickPick, with confirmation when sessions are running. AWM never parses Claude Code output for limits or errors to make decisions. AWM must not silently re-point other windows when it changes the official extension's machine-scope setting: per-process environment is preferred, and a global change requires a consent dialog that names the affected windows. (REQ-007, 008)
6. **History and sharing.** Isolated by default. Per-Project sharing is opt-in, and its consent covers both transcripts and auto memory. Cross-account resume shows a modal whose severity follows §4.2. Every session carries an origin badge, and sessions of unknown origin are treated as cross-account. HIPAA/ZDR profiles are excluded. A machine-scoped administrator lock forces Isolated mode. (REQ-014…021)
7. **Storage.** Profile definitions live in machine-scoped settings or `globalState`, so Settings Sync skips them. The consent ledger is local. Only a metadata index of transcripts is kept, rebuilt from disk, with no message text cached. (REQ-009, 018)
8. **Branding.** Name, icon, categories and view titles contain no third-party marks. The status bar shows `$(account) <label>`. Tooltips and documentation use plain-text references. The English and Arabic disclaimers from §9 appear in every listed place. (REQ-022…028)
9. **Distribution.** The Microsoft Marketplace build has a neutral README with no promotion of competing editors. Open VSX serves forks. Releases use Trusted Publishing. The package includes `LICENSE`, `THIRD-PARTY-NOTICES`, `PRIVACY.md`, `SECURITY.md` and `SUPPORT.md`. (REQ-029…036)
10. **No telemetry and no network.** AWM has no telemetry, crash reporting or remote configuration. A CI egress test and a dependency audit back the "AWM sends nothing" claim, which the listing makes and must keep true. (REQ-031…033)
11. **Respect for organizations.** Claude Code's own policy errors (`forceLoginOrgUUID` etc.) are shown as-is, with documentation links. AWM offers no workaround and no "use another account" suggestion. (REQ-011, 012)
12. **Fail closed on undocumented internals.** The transcript schema, Keychain naming and the official bundle's behaviour are best-effort inputs only. A compliance-critical decision, such as whether a session is cross-account, defaults to the safer outcome when data is missing. (REQ-037; S6 notes that the format "changes between versions")
13. **Terms watch.** Each release re-checks the sources in §1.2 (S1, S2, S11–S13, S18–S21, S23), because Anthropic's authentication and usage wording changed several times in 2026. (REQ-038)

## 13. Open questions

1. Does `claude auth status` contact Anthropic or refresh tokens when logged in? This matters for the "AWM sends nothing" claim and for whether status checks could count as automated access. It needs a test with a dedicated test account, run by the owner.
2. Would Anthropic regard an AWM button that opens a terminal with `claude auth login` as "offer[ing] Claude.ai login into their own applications"? The text suggests not, because the flow is Anthropic's own in the unmodified binary, but this is not explicit.
3. Is it acceptable for one person to hold several *consumer* subscriptions for genuinely separate purposes, such as personal use and separate client work? No explicit statement was found; only circumvention is prohibited.
4. Can AWM reliably determine the account type (consumer vs. organization, ZDR/HIPAA) without touching credentials, e.g. from fields printed by `claude auth status --json` when logged in? This is unverified here because it requires a real login.
5. If the paused "dedicated programmatic budget" (S19) returns, would sessions started from AWM terminals still count as interactive?
6. Is a privacy policy strictly required when an offering only *accesses* personal data locally? Both S21 §8(b)(ii) (privacy policy) and §8(b)(iii) (English disclosures) are triggered by data accessed, collected or transmitted "to you or a third party", and it is unclear whether "to you or a third party" also limits "accesses". The recommendation is to publish both anyway.
7. Does Participation Policies §1(e) cover an extension writing ordinary VS Code settings, such as terminal environment settings?
8. Does Microsoft's requirement for a telephone contact (S21 §6(c)) apply to free offerings?
9. Would Anthropic accept "claude" or "claude-code" as Marketplace keywords, and a user-customizable label containing "Claude"? Only Anthropic can answer.
10. Does the S1 section on customers offering Claude Code in their products apply to a free local launcher? If so, has Intshar accepted the Commercial Terms?
11. Can VS Code enterprise policies lock extension-contributed settings, so administrators could enforce Isolated mode centrally? Not researched here.
12. What data-protection obligations apply to the publisher's support channel in its own jurisdiction?
13. Will Anthropic ship native multi-account switching bound to configuration folders (issue #109077)? That would change AWM's positioning and should be monitored.

## Verification log

An independent adversarial check was run on 2026-12-02. Every cited page was re-fetched (code.claude.com pages as `.md`, anthropic.com and support.claude.com pages as HTML converted with `pandoc`, Microsoft agreements as PDFs converted with `pdftotext -layout`) and the wording was compared with `grep`/`sed`. GitHub was read through `gh issue view` / `gh api …/comments` only. The local experiments were re-run with `env -u CLAUDECODE CLAUDE_CONFIG_DIR="$SCRATCH/verify-legal/cfg-…" claude --version` / `claude auth login --help`: the output matched L1 and L2, and the scratch folders stayed empty. No real configuration folder or credential store was touched.

| Claim | Verdict | Evidence (one line) |
| --- | --- | --- |
| C1: per-account `CLAUDE_CONFIG_DIR` is documented; credentials and Keychain entry keyed per folder; keyless Console sign-ins not separated | Confirmed | S2 §Log in with multiple accounts and §Credential management, plus the S4 `CLAUDE_CONFIG_DIR` row, read verbatim (hashes `2630c420…`, `03651faf…`). Extra detail added to F1.4: a keyless sign-in "signs you out of any claude.ai login stored on the machine". |
| C2: no third-party Claude.ai login, routing or credential intermediation; sign-in through Anthropic's flow; end-user sign-in to the unmodified binary allowed; enforcement without notice | Confirmed | S1 "Authentication and credential use" read verbatim (hash `1a7c5946…`, same as the register). |
| C3: unmodified binary, no auth restriction, no paying for, reselling or intermediating; plain-text "runs Claude Code" allowed; no names or logos in product, feature or company names | Confirmed | S1 "Can customers offer Claude Code…" and "Using the Claude Code name and logo" verbatim. The conditions apply "unless we've mutually agreed otherwise" and alongside the Commercial Terms (already in F1.9). |
| C4: AUP (effective Nov 12, 2026) prohibitions | Confirmed | `anthropic.com/legal/aup` "Do Not Abuse Our Platform" bullets verbatim. F2.4 was corrected to quote the first bullet in full ("Coordinate *malicious* activity across multiple accounts, or create multiple accounts, to avoid detection …"). |
| C5: Consumer Terms (Oct 8, 2025) on sharing, automated access, reverse engineering and brand | Confirmed | §2 (sharing), §3 items 3 (reverse engineering) and 7 (automated or non-human means, except API key or explicit permission), and §12 "Use of our brand" read verbatim. |
| C6: ordinary-usage assumption; official options at a limit; SDK, `-p` and third-party usage draw from subscription; programmatic budget paused | Partially correct | S1, S20 (dated 2026-10-30; Ultra has no "upgrade" option) and the S19 June 15 update text were verified. But S18 (updated 2026-11-21) lets Anthropic draw third-party tool use "from usage credits rather than subscription limits". F2.7 was amended. |
| C7: consumer training and retention; commercial no-training and 30 days; ZDR scope; Team/Enterprise administered service | Partially correct | S3, S7 (ZDR "applies to requests that authenticate into a ZDR-enabled organization"), S12 B and E.1 (effective Jun 17, 2025) and S16 A (effective Aug 31, 2026) were verified. But consumer training is not "only if allowed": Feedback and safety-flagged Materials are used even after opt-out (S11 §4), and `/feedback` transcripts are kept 5 years. F3.2 now says so. |
| C8: auto memory loads at session start and is exempt from the sweep; plaintext transcripts; 30-day `cleanupPeriodDays` used as a records policy | Confirmed | Memory §Storage location and §How it works (on by default; the first 200 lines or 25 KB), claude-directory §Plaintext storage and §Cleaned up automatically, and hipaa-setup ("the number of days your records policy lets a computer keep session data"). Nuances added to F3.7 and F3.8: the Desktop/Cowork exemption, `autoMemoryDirectory`, `CLAUDE_CODE_PROJECT_DIR_NAME`. |
| C9: credential precedence overrides the per-folder login; fallback after expiry billed to the other credential's organization | Partially correct | S2 §Authentication precedence and §After the login expires were verified, but the list was incomplete. Federation variables, an active `oidc_federation` profile and a Claude apps gateway session also outrank `/login`, and `ANTHROPIC_API_KEY` applies in interactive mode only after approval. New F1.17 added and REQ-LEGAL-006 rewritten. |
| C10: Trademark Guidelines; permission only with a business relationship; Clawdbot precedent | Partially correct | S15 (effective Aug 1, 2024) rules verified verbatim, and Laravel News 2026-01-27 verified. "Only for parties with an existing business relationship" overstates the text, and S11 §12 invites any permission request. Nothing found supports the claim that the name referred to the Claude Code mascot. F4.2, F4.5, §5.3 and REQ-LEGAL-022 corrected. |
| C11: #24963 closed as completed on 2026-08-17 with a collaborator pointing to `CLAUDE_CONFIG_DIR` | Confirmed | `gh issue view 24963`: state CLOSED, stateReason COMPLETED, closedAt 2026-08-17T03:10:33Z. A COLLABORATOR comment at 03:10:32Z says "This is possible today with the `CLAUDE_CONFIG_DIR` environment variable". #109077 is still open. |
| C12: Publisher Agreement privacy policy, English disclosures and executables; Participation Policies; in-scope products only | Partially correct | The PDF hashes match the register (`ac0adb6c…`, `220c1fa0…`, `2c1776ee…`). §3(a), §8(b)(ii), §8(d), Policies §1(d), §1(e) and §3(b), and ToU §2(b) were verified. The §8(b)(iii) trigger, however, is data accessed, collected or transmitted "to you or a third party", and that qualifier was missing. M6, §0 Q5 and open question 6 were corrected. |
| C13: VS Code and Microsoft brand rules and footnote | Confirmed | The code.visualstudio.com/brand "Not OK" items, the naming format, the "Visual Studio Code on the first instance" rule and the legal line were verified. Microsoft's guidelines (the URL now redirects to `/en-us/legal/intellectualproperty/trademarks`) have the "never … without an express license" sentence and the footnote example. A note on Publisher Agreement §4(d) was added to F4.9. |
| C14: proprietary licence text; official extension display name, publisher and icon | Confirmed | Local: `cat` of the npm `LICENSE.md` and `node -e` on both `package.json` files show the same "© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements …" text. displayName is "Claude Code for VS Code", publisher "Anthropic", icon `resources/claude-logo.png` (a coral circle with a white starburst). |

Other corrections made while skimming the document:

- **REQ-LEGAL-005.** `auth login` was missing from the allowed spawns, which contradicted REQ-LEGAL-002 and §12 item 2. Now fixed.
- **§12 item 4.** Now says that some overrides can't be detected by variable name.
- **§6.2.** Open VSX pre-publish checks now cite the primary Eclipse blog post (2026-01-28). The enforcement status is marked as unconfirmed.
- **§1.2 register.**
  - S17 redirect noted.
  - S5 hash drift noted. The cited keys are unchanged.
  - R7 flagged as unverified and not relied on.
- **Spot-checked with no change needed:**
  - F1.6 (S9).
  - F1.10, F2.1 and F2.2 (S18).
  - F1.13 and F1.14 (The Register, 2026-02-20, quotes the old "in any other product, tool, or service" sentence; `grep -c` on the current S1 returns 0).
  - F1.16 (#107106 has 7 comments, none from Anthropic).
  - F2.5 (TechCrunch, 2025-07-28).
  - F2.8 (S8 costs).
  - F3.3–F3.6 (S16 E/F, S7 including "your BAA doesn't cover" the VS Code extension).
  - F3.10 (#113469).
  - F4.4 (S10, hash `6bf994e5…`).
  - F4.7 (competitor README has no disclaimer terms).
  - F4.10, M17 and M19 (publishing and runtime-security docs: PATs retired 2026-12-01, at most 30 keywords, removed names permanently reserved, name squatting and secret scanning, verification needs 6 months).
  - M1–M5, M8–M16 and M18.
  - S11–S16 effective dates.
  - S27 (Open VSX FAQ, last updated 8 May 2024).
