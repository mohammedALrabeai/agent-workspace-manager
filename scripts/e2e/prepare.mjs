// Isolation of the end-to-end tests (docs/testing/TESTING_STRATEGY.md §2; AGENTS.md safety rules).
//
// prepareE2eRoot() creates a fresh test root under os.tmpdir() and returns the launch arguments and the
// environment of ONE VS Code test instance:
//
//   <root>/home                 HOME / USERPROFILE of the instance: the extension's registry and backups
//                               (~/.agent-workspace-manager), the managed account folders
//                               (~/.claude-clients) and the default account (~/.claude, empty) live here
//   <root>/workspace            the folder the window opens
//   <root>/data                 --user-data-dir; User/settings.json points the extension at the FAKE CLI
//   <root>/ext                  --extensions-dir (stays empty: the official extension is never installed)
//   <root>/inherited-config     CLAUDE_CONFIG_DIR of the instance (never the developer's value)
//   <root>/bin                  the only PATH entry besides the system folders: `node` and nothing else
//
// The developer's shell may export a REAL CLAUDE_CONFIG_DIR, session markers and credentials, and PATH
// usually leads to the real `claude`. Therefore: every CLAUDE*/ANTHROPIC* variable is removed, the
// editor's own VSCODE_*/ELECTRON_* variables are removed (the tests are often started from a VS Code
// terminal or extension), PATH is rebuilt, and VS Code is told not to resolve the login shell
// (--force-disable-user-env). The fake CLI additionally refuses to run outside os.tmpdir().
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '../lib/zip-reader.mjs';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE_CLAUDE_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'fake-claude');
const ROOT_PREFIX = 'awm-e2e-';
const OWNER_ONLY = 0o700;

/** Set to 1 to keep the test roots after the run (debugging). */
export const KEEP_VARIABLE = 'AWM_E2E_KEEP';

/**
 * Variables that must never reach a test instance: Claude Code / Anthropic configuration, session
 * markers and credentials, the fake CLI's switches, this suite's own variables, and the variables one
 * VS Code process passes to its children.
 */
const UNSAFE_VARIABLE = /^(CLAUDE|ANTHROPIC|FAKE_CLAUDE|AWM_|VSCODE_|ELECTRON_)/i;

/** Names of the variables of `env` that are removed for the tests. */
export function unsafeVariableNames(env = process.env) {
  return Object.keys(env).filter((name) => UNSAFE_VARIABLE.test(name) && name !== KEEP_VARIABLE);
}

/** A copy of `env` without the unsafe variables (the environment of the test runner itself). */
export function sanitizedEnvironment(env = process.env) {
  const unsafe = new Set(unsafeVariableNames(env));
  return Object.fromEntries(Object.entries(env).filter(([name]) => !unsafe.has(name)));
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

const createdRoots = new Set();

/** Removes the roots this process created - and only those: fresh mkdtemp folders inside os.tmpdir(). */
function removeCreatedRoots() {
  if (process.env[KEEP_VARIABLE] === '1') return;
  const tmp = realpathSync(os.tmpdir());
  for (const root of createdRoots) {
    if (!isInside(root, tmp) || !path.basename(root).startsWith(ROOT_PREFIX)) continue;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Left for the operating system's temp cleanup.
    }
  }
  createdRoots.clear();
}

function createRoot() {
  // Canonical (macOS: /private/var/...) so that every path derived from it compares equal later.
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), ROOT_PREFIX)));
  if (!isInside(root, realpathSync(os.tmpdir()))) {
    throw new Error(`e2e: the test root ${root} is not inside the temp folder`);
  }
  if (createdRoots.size === 0) process.once('exit', removeCreatedRoots);
  createdRoots.add(root);
  return root;
}

/** The committed launcher of the fake CLI; git may drop the executable bit, so it is restored. */
function fakeClaudeLauncher() {
  if (process.platform === 'win32') return path.join(FAKE_CLAUDE_DIR, 'claude.cmd');
  const launcher = path.join(FAKE_CLAUDE_DIR, 'claude');
  chmodSync(launcher, 0o755);
  return realpathSync(launcher);
}

/** A folder that offers `node` (the fake CLI's launchers need it) and nothing else. */
function createBinDir(root) {
  const bin = path.join(root, 'bin');
  mkdirSync(bin, { mode: OWNER_ONLY });
  if (process.platform === 'win32') {
    writeFileSync(path.join(bin, 'node.cmd'), `@echo off\r\n"${process.execPath}" %*\r\n`);
  } else {
    symlinkSync(process.execPath, path.join(bin, 'node'));
  }
  return bin;
}

function systemPathDirs() {
  if (process.platform !== 'win32') return ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
  return [path.join(systemRoot, 'System32'), systemRoot];
}

/**
 * Real Claude Code executables the extension's discovery can still reach: on the rebuilt PATH or at the
 * well-known system locations it always looks at. They are never selected (the setting names the fake)
 * and never started for an account, but discovery probes each with `--version` against its own empty
 * folder inside the test home.
 */
function reachableClaudeExecutables(pathDirs) {
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const wellKnown = {
    darwin: ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'],
    linux: ['/usr/bin/claude', '/usr/local/bin/claude'],
  }[process.platform];
  const candidates = [
    ...pathDirs.flatMap((dir) => names.map((name) => path.join(dir, name))),
    ...(wellKnown ?? []),
  ];
  return [...new Set(candidates)].filter((candidate) => existsSync(candidate));
}

function writeUserSettings(userDataDir, launcher) {
  const settings = {
    // Machine-scoped setting (user settings only): the extension runs the FAKE Claude Code CLI.
    'agentWorkspaceManager.claude.executablePath': launcher,
    'security.workspace.trust.startupPrompt': 'never',
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'extensions.autoCheckUpdates': false,
    'extensions.autoUpdate': false,
    'extensions.ignoreRecommendations': true,
    'workbench.enableExperiments': false,
    // The built-in AI features are not under test and would look for sign-in sessions.
    'chat.disableAIFeatures': true,
  };
  const userDir = path.join(userDataDir, 'User');
  mkdirSync(userDir, { recursive: true, mode: OWNER_ONLY });
  writeFileSync(path.join(userDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
}

/** Environment overlay of the test instance (`undefined` removes a variable the runner inherited). */
function instanceEnvironment(layout, pathDirs, reachable) {
  const env = Object.fromEntries(unsafeVariableNames().map((name) => [name, undefined]));
  for (const name of Object.keys(process.env)) {
    if (name.toUpperCase() === 'PATH') env[name] = undefined;
  }
  Object.assign(env, {
    PATH: pathDirs.join(path.delimiter),
    HOME: layout.home,
    USERPROFILE: layout.home,
    CLAUDE_CONFIG_DIR: layout.claudeConfigDir,
    AWM_TEST_MODE: '1',
    AWM_E2E_ROOT: layout.root,
    AWM_E2E_HOME: layout.home,
    AWM_E2E_WORKSPACE: layout.workspace,
    AWM_E2E_FAKE_CLAUDE: layout.launcher,
    AWM_E2E_REACHABLE_CLAUDE: JSON.stringify(reachable),
  });
  if (process.platform === 'win32') {
    // The extension looks for an npm-installed CLI under %APPDATA%\npm.
    env.APPDATA = path.join(layout.home, 'AppData', 'Roaming');
    env.LOCALAPPDATA = path.join(layout.home, 'AppData', 'Local');
  }
  return env;
}

/** Set by scripts/e2e/run.mjs --vsix <file>: the package whose CONTENT is tested instead of the repository. */
export const PACKAGED_VSIX_VARIABLE = 'E2E_PACKAGED_VSIX';

/**
 * Unpacks the `extension/` folder of a VSIX into `<root>/packaged` and returns that folder: what VS Code
 * would install, loaded as the extension under test (production bundle, shipped manifest and l10n only).
 * The compiled tests are copied next to it (`out/e2e`); nothing else of the repository is visible there.
 * Entry names are confined to the target folder; the archive is read with the dependency-free reader.
 */
export function unpackVsix(vsixPath, root) {
  const target = path.join(root, 'packaged');
  mkdirSync(target, { mode: OWNER_ONLY });
  const prefix = 'extension/';
  for (const entry of readZipEntries(readFileSync(vsixPath))) {
    if (entry.isDirectory || !entry.name.startsWith(prefix)) continue;
    const destination = path.resolve(target, entry.name.slice(prefix.length));
    if (!isInside(destination, target)) {
      throw new Error(`e2e: unsafe entry name in ${vsixPath}: ${entry.name}`);
    }
    mkdirSync(path.dirname(destination), { recursive: true, mode: OWNER_ONLY });
    writeFileSync(destination, entry.read());
  }
  if (!existsSync(path.join(target, 'package.json'))) {
    throw new Error(`e2e: ${vsixPath} contains no extension/package.json`);
  }
  // VS Code hands every extension its own `vscode` API object, chosen by the folder a module is loaded
  // from. The tests observe the extension's notifications through that object, so the compiled tests
  // must live inside the folder of the extension under test.
  const compiledTests = path.join(REPO_ROOT, 'out', 'e2e');
  if (!existsSync(compiledTests)) throw new Error('e2e: run `npm run build:e2e` first');
  cpSync(compiledTests, path.join(target, 'out', 'e2e'), { recursive: true });
  return target;
}

/**
 * Creates the isolated root of one test configuration. Returns its folders, the `launchArgs` and the
 * `env` for @vscode/test-cli. The root is removed when the process exits (unless AWM_E2E_KEEP=1).
 */
export function prepareE2eRoot(label) {
  const root = createRoot();
  const layout = {
    label,
    root,
    home: path.join(root, 'home'),
    workspace: path.join(root, 'workspace'),
    userDataDir: path.join(root, 'data'),
    extensionsDir: path.join(root, 'ext'),
    claudeConfigDir: path.join(root, 'inherited-config'),
    launcher: fakeClaudeLauncher(),
  };
  for (const dir of [
    layout.home,
    // The default account's folder exists and is empty; managed accounts are created next to it.
    path.join(layout.home, '.claude'),
    path.join(layout.home, '.claude-clients'),
    layout.workspace,
    layout.userDataDir,
    layout.extensionsDir,
    layout.claudeConfigDir,
  ]) {
    mkdirSync(dir, { mode: OWNER_ONLY });
  }
  writeFileSync(
    path.join(layout.workspace, 'README.md'),
    '# Fixture workspace of the Agent Workspace Manager end-to-end tests\n',
  );
  writeUserSettings(layout.userDataDir, layout.launcher);

  const pathDirs = [createBinDir(root), ...systemPathDirs()];
  const reachable = reachableClaudeExecutables(pathDirs);
  if (reachable.length > 0) {
    console.warn(
      `[e2e] A Claude Code executable is installed at a system location (${reachable.join(', ')}). ` +
        'The extension under test will probe it with `--version` against an empty folder in the test ' +
        'home; it is never selected and never started for an account.',
    );
  }
  return {
    ...layout,
    launchArgs: [
      // Never resolve the developer's login shell: its variables would override `env`.
      '--force-disable-user-env',
      // Only the extension under test runs; the official Claude Code extension never does.
      '--disable-extensions',
      `--user-data-dir=${layout.userDataDir}`,
      `--extensions-dir=${layout.extensionsDir}`,
      '--disable-telemetry',
      // VS Code keeps its own secrets in memory: the operating system's credential store is not used.
      '--use-inmemory-secretstorage',
    ],
    env: instanceEnvironment(layout, pathDirs, reachable),
  };
}
