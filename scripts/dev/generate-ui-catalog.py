#!/usr/bin/env python3
"""One-time generator for the UI contract (package.json contributions, package.nls.json, src/ui/ids.ts).
After generation these files are the source of truth and are edited directly; this script documents the
initial catalog and can be re-run only before UI implementation starts."""
import json, pathlib, re

ROOT = pathlib.Path(__file__).resolve().parents[2]
P = 'agentWorkspaceManager'

# (id suffix, English title, codicon, palette: True | False | 'when-expr')
COMMANDS = [
  # Accounts
  ('accounts.add', 'Add Account…', 'add', True),
  ('accounts.import', 'Import Existing Account…', 'folder-opened', True),
  ('accounts.discover', 'Discover Existing Account Folders', 'search', True),
  ('accounts.refresh', 'Refresh Accounts', 'refresh', True),
  ('accounts.verify', 'Verify Account', 'verified', True),
  ('accounts.verifyAll', 'Verify All Accounts', 'check-all', True),
  ('accounts.signIn', 'Sign In with Claude Code (Terminal)…', 'sign-in', True),
  ('accounts.rename', 'Rename Account…', 'edit', True),
  ('accounts.setColor', 'Change Account Color…', 'symbol-color', True),
  ('accounts.setDefault', 'Set as Default Account', 'star-empty', True),
  ('accounts.showDetails', 'Show Account Details', 'info', True),
  ('accounts.revealFolder', 'Reveal Account Folder', 'folder', True),
  ('accounts.remove', 'Remove Account from Manager…', 'close', True),
  ('accounts.archiveFolder', 'Archive Account Folder…', 'archive', True),
  # Window account / switching
  ('switchAccount', 'Switch Account for This Window…', 'account', True),
  ('useWorkspaceAccount', "Use the Workspace's Assigned Account", 'link', True),
  ('useDefaultAccount', 'Use the Default Account', 'home', True),
  ('openClaudeTerminal', 'Open Claude Code in Terminal', 'terminal', True),
  ('openShellTerminal', 'Open Terminal with Account…', 'terminal-bash', True),
  ('panel.applyAccount', 'Use This Account in the Claude Code Panel (Whole Profile)…', 'window', True),
  ('panel.reset', 'Restore the Previous Claude Code Panel Account…', 'discard', True),
  # Workspaces
  ('workspaces.assign', 'Assign Account to This Workspace…', 'pin', True),
  ('workspaces.unassign', 'Remove Account Assignment from This Workspace', 'pinned-dirty', True),
  ('workspaces.showAll', 'Show All Workspace Assignments', 'list-flat', True),
  ('workspaces.relink', 'Relink Moved Workspace…', 'references', True),
  ('workspaces.changeBinding', 'Change Assigned Account…', 'edit', False),
  ('workspaces.removeBinding', 'Remove Assignment', 'close', False),
  ('workspaces.openWorkspace', 'Open Workspace in New Window', 'empty-window', False),
  # Sessions
  ('sessions.refresh', 'Refresh Sessions', 'refresh', True),
  ('sessions.search', 'Search Sessions…', 'search', True),
  ('sessions.clearFilter', 'Clear Session Filters', 'clear-all', True),
  ('sessions.filterByAccount', 'Filter Sessions by Account…', 'filter', True),
  ('sessions.resume', 'Resume Session', 'play', True),
  ('sessions.continueLatest', 'Continue Latest Session', 'debug-continue', True),
  ('sessions.continueInAccount', 'Continue in Another Account…', 'arrow-swap', False),
  ('sessions.importCopy', 'Import a Copy into Another Account…', 'copy', False),
  ('sessions.revealFile', 'Reveal Session File', 'file', False),
  ('sessions.copyId', 'Copy Session ID', 'clippy', False),
  # History sharing
  ('history.configureSharing', 'Configure History Sharing for This Workspace…', 'organization', True),
  ('history.stopSharing', 'Stop Sharing History for This Workspace…', 'debug-disconnect', True),
  ('history.showPolicy', 'Show History Policy', 'shield', True),
  ('history.showRetention', 'Show History Retention per Account', 'history', True),
  # Backup & recovery
  ('backup.create', 'Create Backup…', 'save', True),
  ('backup.restore', 'Restore Backup…', 'discard', True),
  ('backup.verify', 'Verify Backups', 'check', True),
  ('backup.openFolder', 'Open Backups Folder', 'folder-opened', True),
  ('backup.restoreOriginalSettings', 'Restore Original VS Code Settings…', 'settings-gear', True),
  ('recovery.recover', 'Recover Interrupted Operations…', 'debug-restart', True),
  # Diagnostics
  ('diagnostics.run', 'Run Diagnostics', 'pulse', True),
  ('diagnostics.export', 'Export Diagnostic Report…', 'export', True),
  ('diagnostics.restoreSafeConfiguration', 'Restore Safe Configuration…', 'shield', True),
  # General
  ('showLogs', 'Show Logs', 'output', True),
  ('openSettings', 'Open Extension Settings', 'gear', True),
  ('getStarted', 'Get Started', 'rocket', True),
  ('about', 'About & Legal Notice', 'law', True),
]

VIEWS = [
  ('accounts', 'Accounts'),
  ('workspaces', 'Workspaces'),
  ('sessions', 'Sessions'),
  ('tools', 'Settings & Tools'),
  ('diagnostics', 'Diagnostics'),
]

# (key, type, default, scope, English markdown description, extra)
SETTINGS = [
  ('claude.executablePath', 'string', '', 'machine',
   'Absolute path of the Claude Code executable to use. Leave empty to detect it automatically (PATH, standard install locations and, if allowed, the binary bundled with the Claude Code extension).', {}),
  ('claude.useOfficialExtensionBinary', 'boolean', True, 'machine',
   'Allow the binary bundled with the official Claude Code extension as a candidate during automatic detection. Its version follows that extension.', {}),
  ('accounts.root', 'string', '', 'machine',
   'Folder in which new account folders are created. Leave empty to use `~/.claude-clients`. Existing folders are never moved.', {}),
  ('verification.verifyOnWindowOpen', 'boolean', False, 'machine',
   'Check the sign-in of the window\'s account once when a window opens. Off by default: checks otherwise run only when you ask (switch, verify, diagnostics).', {}),
  ('verification.maxAgeMinutes', 'number', 1440, 'machine',
   'How long a successful verification is accepted before the window shows **Verification required** again.', {'minimum': 5, 'maximum': 43200}),
  ('terminal.applyToNewTerminals', 'boolean', True, 'machine',
   'Give terminals opened in this window the window\'s account (`CLAUDE_CONFIG_DIR`) through VS Code\'s terminal environment API. No settings files are changed.', {}),
  ('terminal.skipIdeAutoInstall', 'boolean', False, 'machine',
   'Set `CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1` in terminals started by this extension (useful with older Claude Code versions).', {}),
  ('sessions.showPreviews', 'boolean', True, 'application',
   'Show the first words of each conversation in the Sessions view. Previews are read locally and never leave your machine.', {}),
  ('sessions.maxPerAccount', 'number', 300, 'application',
   'Maximum number of sessions listed per account and workspace (newest first).', {'minimum': 20, 'maximum': 5000}),
  ('history.enableGlobalSharing', 'boolean', False, 'machine',
   '**Advanced.** Allow a read-only view and explicit import of conversations across ALL projects of selected accounts. This can mix data of different clients or organizations. Per-project sharing is recommended instead.', {'tags': ['experimental']}),
  ('backup.maxAutomaticBackups', 'number', 20, 'machine',
   'Number of automatic backups to keep. Backups you create yourself are never removed automatically.', {'minimum': 1, 'maximum': 500}),
  ('backup.maxAgeDays', 'number', 30, 'machine',
   'Remove automatic backups older than this many days (0 keeps them regardless of age).', {'minimum': 0, 'maximum': 3650}),
  ('statusBar.enabled', 'boolean', True, 'application',
   'Show the window\'s account in the status bar.', {}),
  ('statusBar.showIdentityInTooltip', 'boolean', False, 'application',
   'Show the signed-in e-mail address in the status bar tooltip. Off by default to protect your privacy when sharing your screen.', {}),
  ('diagnostics.redactReports', 'boolean', True, 'application',
   'Redact e-mail addresses, user names and home paths from exported diagnostic reports.', {}),
]

CONTEXT_KEYS = {
  'accountCount': f'{P}.accountCount',
  'workspaceBound': f'{P}.workspaceBound',
  'windowPhase': f'{P}.windowPhase',
  'officialExtensionInstalled': f'{P}.officialExtensionInstalled',
  'environmentSupported': f'{P}.environmentSupported',
  'sessionsFiltered': f'{P}.sessionsFiltered',
  'panelSwitchAvailable': f'{P}.panelSwitchAvailable',
  'pendingRecovery': f'{P}.pendingRecovery',
}

def cid(s): return f'{P}.{s}'
def nls_key(s): return 'command.' + s + '.title'

nls = {
  'extension.displayName': 'Agent Workspace Manager',
  'extension.description': 'Manage multiple coding accounts, assign accounts to workspaces, and preserve local conversation history through secure authentication isolation and intuitive workspace management.',
  'category': 'Agent Workspace',
  'capabilities.untrustedWorkspaces.description': 'In Restricted Mode you can browse accounts and sessions, but switching accounts, starting Claude Code, importing or sharing history and changing settings require a trusted workspace.',
  'viewContainer.title': 'Agent Workspace',
  'configuration.title': 'Agent Workspace Manager',
}
commands = []
for s, title, icon, palette in COMMANDS:
  nls[nls_key(s)] = title
  commands.append({'command': cid(s), 'title': f'%{nls_key(s)}%', 'category': '%category%', 'icon': f'$({icon})'})

views = []
for vid, name in VIEWS:
  key = f'view.{vid}.name'
  nls[key] = name
  views.append({'id': cid(vid), 'name': f'%{key}%', 'contextualTitle': '%viewContainer.title%'})

welcome = [
  (cid('accounts'), f'{CONTEXT_KEYS["environmentSupported"]} && {CONTEXT_KEYS["accountCount"]} == 0',
   'viewsWelcome.accounts.empty',
   'No accounts are managed yet. Import the Claude Code account you already use, or add a new isolated account.\n[Import Existing Account](command:agentWorkspaceManager.accounts.import)\n[Add Account](command:agentWorkspaceManager.accounts.add)\nNew here? [Open the getting-started guide](command:agentWorkspaceManager.getStarted).'),
  (cid('accounts'), f'!{CONTEXT_KEYS["environmentSupported"]}',
   'viewsWelcome.accounts.unsupported',
   'This window is not supported (VS Code for the Web or a remote window). Agent Workspace Manager manages accounts for local desktop windows only in this version.\n[Run Diagnostics](command:agentWorkspaceManager.diagnostics.run)'),
  (cid('workspaces'), 'workbenchState == empty',
   'viewsWelcome.workspaces.empty',
   'Open a folder or workspace to assign a Claude Code account to it.\n[Show All Workspace Assignments](command:agentWorkspaceManager.workspaces.showAll)'),
  (cid('sessions'), 'workbenchState == empty',
   'viewsWelcome.sessions.empty',
   'Open a folder to see its local Claude Code conversations.'),
  (cid('diagnostics'), 'true',
   'viewsWelcome.diagnostics',
   'Check the Claude Code installation, your accounts, settings conflicts, history and backups.\n[Run Diagnostics](command:agentWorkspaceManager.diagnostics.run)'),
]
views_welcome = []
for view, when, key, text in welcome:
  nls[key] = text
  views_welcome.append({'view': view, 'contents': f'%{key}%', 'when': when})

ACC = 'view == agentWorkspaceManager.accounts'
WS = 'view == agentWorkspaceManager.workspaces'
SES = 'view == agentWorkspaceManager.sessions'
DIA = 'view == agentWorkspaceManager.diagnostics'
TOOLS = 'view == agentWorkspaceManager.tools'
view_title = [
  (cid('accounts.add'), ACC, 'navigation@1'),
  (cid('accounts.import'), ACC, 'navigation@2'),
  (cid('accounts.refresh'), ACC, 'navigation@3'),
  (cid('accounts.verifyAll'), ACC, '1_accounts@1'),
  (cid('accounts.discover'), ACC, '1_accounts@2'),
  (cid('workspaces.assign'), WS, 'navigation@1'),
  (cid('workspaces.showAll'), WS, 'navigation@2'),
  (cid('sessions.search'), SES, 'navigation@1'),
  (cid('sessions.filterByAccount'), SES, 'navigation@2'),
  (cid('sessions.clearFilter'), f'{SES} && {CONTEXT_KEYS["sessionsFiltered"]}', 'navigation@3'),
  (cid('sessions.refresh'), SES, 'navigation@4'),
  (cid('sessions.continueLatest'), SES, '1_sessions@1'),
  (cid('history.configureSharing'), SES, '2_history@1'),
  (cid('openSettings'), TOOLS, 'navigation@1'),
  (cid('diagnostics.run'), DIA, 'navigation@1'),
  (cid('diagnostics.export'), DIA, 'navigation@2'),
]
A = 'viewItem =~ /^awm\\.account/'
B = 'viewItem =~ /^awm\\.binding/'
S = 'viewItem =~ /^awm\\.session/'
item_ctx = [
  (cid('accounts.verify'), f'{ACC} && {A}', 'inline@1'),
  (cid('accounts.signIn'), f'{ACC} && viewItem =~ /^awm\\.account.*;signedOut/', 'inline@2'),
  (cid('switchAccount'), f'{ACC} && {A}', '1_use@1'),
  (cid('openClaudeTerminal'), f'{ACC} && {A}', '1_use@2'),
  (cid('accounts.verify'), f'{ACC} && {A}', '2_status@1'),
  (cid('accounts.signIn'), f'{ACC} && {A}', '2_status@2'),
  (cid('accounts.showDetails'), f'{ACC} && {A}', '2_status@3'),
  (cid('accounts.rename'), f'{ACC} && {A}', '3_edit@1'),
  (cid('accounts.setColor'), f'{ACC} && {A}', '3_edit@2'),
  (cid('accounts.setDefault'), f'{ACC} && {A} && !(viewItem =~ /;default/)', '3_edit@3'),
  (cid('accounts.revealFolder'), f'{ACC} && {A}', '4_folder@1'),
  (cid('accounts.remove'), f'{ACC} && {A}', '9_remove@1'),
  (cid('accounts.archiveFolder'), f'{ACC} && viewItem =~ /^awm\\.account.*;managed/', '9_remove@2'),
  (cid('workspaces.changeBinding'), f'{WS} && {B}', 'inline@1'),
  (cid('workspaces.changeBinding'), f'{WS} && {B}', '1_edit@1'),
  (cid('workspaces.relink'), f'{WS} && viewItem =~ /^awm\\.binding.*;missing/', '1_edit@2'),
  (cid('workspaces.openWorkspace'), f'{WS} && {B} && !(viewItem =~ /;missing|;current/)', '2_open@1'),
  (cid('workspaces.removeBinding'), f'{WS} && {B}', '9_remove@1'),
  (cid('sessions.resume'), f'{SES} && viewItem =~ /^awm\\.session/ && !(viewItem =~ /;foreign|;unhealthy/)', 'inline@1'),
  (cid('sessions.resume'), f'{SES} && {S} && !(viewItem =~ /;foreign|;unhealthy/)', '1_resume@1'),
  (cid('sessions.continueInAccount'), f'{SES} && {S} && !(viewItem =~ /;restricted|;unhealthy/)', '1_resume@2'),
  (cid('sessions.importCopy'), f'{SES} && {S} && !(viewItem =~ /;restricted|;unhealthy/)', '1_resume@3'),
  (cid('sessions.copyId'), f'{SES} && {S}', '2_info@1'),
  (cid('sessions.revealFile'), f'{SES} && {S}', '2_info@2'),
]
palette = [{'command': cid(s), 'when': 'false'} for s, _, _, pal in COMMANDS if pal is False]

menus = {
  'view/title': [{'command': c, 'when': w, 'group': g} for c, w, g in view_title],
  'view/item/context': [{'command': c, 'when': w, 'group': g} for c, w, g in item_ctx],
  'commandPalette': palette,
}

configuration_props = {}
restricted = []
for key, typ, default, scope, desc, extra in SETTINGS:
  nk = f'configuration.{key}.description'
  nls[nk] = desc
  prop = {'type': typ, 'default': default, 'scope': scope, 'markdownDescription': f'%{nk}%'}
  prop.update(extra)
  configuration_props[f'{P}.{key}'] = prop
  restricted.append(f'{P}.{key}')

steps = [
  ('welcome', 'Welcome', 'Agent Workspace Manager keeps several Claude Code accounts signed in side by side, each in its own folder, and remembers which account every project uses. It never sees your password or tokens: you always sign in through Claude Code itself.', 'welcome.md', None, None),
  ('detectClaude', 'Detect Claude Code', 'Find the Claude Code installation and check that its version is supported.\n[Run Diagnostics](command:agentWorkspaceManager.diagnostics.run)', 'detect.md', ['onCommand:agentWorkspaceManager.diagnostics.run'], None),
  ('importAccount', 'Import the account you already use', 'Bring the Claude Code account you already use under management without signing out.\n[Import Existing Account](command:agentWorkspaceManager.accounts.import)', 'import.md', ['onCommand:agentWorkspaceManager.accounts.import'], None),
  ('addAccount', 'Add another account', 'Create an isolated folder for another account (for example a client) and sign in to it in a terminal.\n[Add Account](command:agentWorkspaceManager.accounts.add)', 'add.md', ['onCommand:agentWorkspaceManager.accounts.add'], None),
  ('verify', 'Verify your accounts', 'Ask Claude Code which account each folder is signed in to.\n[Verify All Accounts](command:agentWorkspaceManager.accounts.verifyAll)', 'verify.md', ['onCommand:agentWorkspaceManager.accounts.verifyAll'], None),
  ('assignWorkspace', 'Assign an account to this workspace', 'Choose which account this project uses. The choice is stored on this computer only, never in the project.\n[Assign Account](command:agentWorkspaceManager.workspaces.assign)', 'assign.md', ['onCommand:agentWorkspaceManager.workspaces.assign'], 'workspaceFolderCount > 0'),
  ('historyPolicy', 'Your history stays isolated', 'Each account keeps its own conversations. You can later allow selected accounts to see and import one project\'s conversations.\n[Show History Policy](command:agentWorkspaceManager.history.showPolicy)', 'history.md', ['onCommand:agentWorkspaceManager.history.showPolicy'], None),
  ('legal', 'Privacy and legal notice', 'Everything stays on your computer. Agent Workspace Manager is an independent product of Intshar and is not affiliated with Anthropic or Microsoft.\n[About & Legal Notice](command:agentWorkspaceManager.about)', 'legal.md', ['onCommand:agentWorkspaceManager.about'], None),
]
wsteps = []
for sid, title, desc, media, completion, when in steps:
  tk, dk = f'walkthrough.step.{sid}.title', f'walkthrough.step.{sid}.description'
  nls[tk] = title; nls[dk] = desc
  st = {'id': sid, 'title': f'%{tk}%', 'description': f'%{dk}%', 'media': {'markdown': f'resources/walkthrough/{media}'}}
  if completion: st['completionEvents'] = completion
  if when: st['when'] = when
  wsteps.append(st)
nls['walkthrough.title'] = 'Get started with Agent Workspace Manager'
nls['walkthrough.description'] = 'Import your current account, add more, and assign accounts to your projects.'

contributes = {
  'commands': commands,
  'viewsContainers': {'activitybar': [{'id': P, 'title': '%viewContainer.title%', 'icon': 'resources/icons/activity-bar.svg'}]},
  'views': {P: views},
  'viewsWelcome': views_welcome,
  'menus': menus,
  'configuration': {'title': '%configuration.title%', 'properties': configuration_props},
  'walkthroughs': [{'id': 'gettingStarted', 'title': '%walkthrough.title%', 'description': '%walkthrough.description%', 'steps': wsteps}],
}

pkg_path = ROOT / 'package.json'
pkg = json.loads(pkg_path.read_text())
pkg['displayName'] = '%extension.displayName%'
pkg['description'] = '%extension.description%'
pkg['contributes'] = contributes
pkg['capabilities']['untrustedWorkspaces']['restrictedConfigurations'] = restricted
pkg_path.write_text(json.dumps(pkg, indent=2, ensure_ascii=False) + '\n')
(ROOT / 'package.nls.json').write_text(json.dumps(nls, indent=2, ensure_ascii=False) + '\n')

def const_name(s): return re.sub(r'[^A-Za-z0-9]', '_', s).upper().replace('__', '_')
lines = ['/**', ' * UI identifiers (contract). Generated once from scripts/dev/generate-ui-catalog.py; keep in sync with',
         ' * package.json `contributes`. Command handlers, views and when-clauses must use these constants.', ' */', '',
         f"export const EXTENSION_ID = 'Intshar.agent-workspace-manager';", f"export const PREFIX = '{P}';", '',
         'export const COMMANDS = {']
for s, *_ in COMMANDS:
  key = re.sub(r'\.(\w)', lambda m: m.group(1).upper(), s)
  lines.append(f"  {key}: '{cid(s)}',")
lines += ['} as const;', '', 'export type CommandId = (typeof COMMANDS)[keyof typeof COMMANDS];', '', 'export const VIEWS = {']
for vid, _ in VIEWS: lines.append(f"  {vid}: '{cid(vid)}',")
lines += ['} as const;', '', f"export const VIEW_CONTAINER = '{P}';", f"export const WALKTHROUGH = 'Intshar.agent-workspace-manager#gettingStarted';", '', 'export const CONTEXT_KEYS = {']
for k, v in CONTEXT_KEYS.items(): lines.append(f"  {k}: '{v}',")
lines += ['} as const;', '', '/** Setting keys (relative to the `agentWorkspaceManager` section). */', 'export const SETTINGS = {']
for key, *_ in SETTINGS:
  name = re.sub(r'\.(\w)', lambda m: m.group(1).upper(), key)
  lines.append(f"  {name}: '{key}',")
lines += ['} as const;', '', '/** Settings of the official Claude Code extension that we read or (on explicit request) write. */',
          'export const OFFICIAL_SETTINGS = {', "  environmentVariables: 'claudeCode.environmentVariables',",
          "  claudeProcessWrapper: 'claudeCode.claudeProcessWrapper',", "  useTerminal: 'claudeCode.useTerminal',", '} as const;', '',
          '/** Tree item contextValue prefixes; flags are appended as ";flag" (see package.json menus). */',
          'export const CONTEXT_VALUES = {', "  account: 'awm.account',", "  binding: 'awm.binding',", "  session: 'awm.session',",
          "  tool: 'awm.tool',", "  diagnostic: 'awm.diagnostic',", "  group: 'awm.group',", '} as const;', '',
          'export function contextValue(prefix: string, flags: readonly string[]): string {',
          "  return [prefix, ...flags.filter(Boolean)].join(';');", '}', '']
(ROOT / 'src/shared').mkdir(exist_ok=True)
(ROOT / 'src/shared/ids.ts').write_text('\n'.join(lines))
print(f'commands={len(COMMANDS)} views={len(VIEWS)} settings={len(SETTINGS)} nls_keys={len(nls)} walkthrough_steps={len(wsteps)}')
