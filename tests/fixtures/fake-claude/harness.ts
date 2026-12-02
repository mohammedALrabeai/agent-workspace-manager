/**
 * Test-side helpers for the fake Claude Code CLI (fake-claude.mjs). Tests never run the real binary:
 * every launcher here starts the fake, whose own guard refuses config folders outside os.tmpdir().
 */
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const FAKE_CLAUDE_DIR = dirname(fileURLToPath(import.meta.url));
export const FAKE_CLAUDE_SCRIPT = join(FAKE_CLAUDE_DIR, 'fake-claude.mjs');
export const FAKE_CLAUDE_POSIX_LAUNCHER = join(FAKE_CLAUDE_DIR, 'claude');
export const FAKE_CLAUDE_WINDOWS_LAUNCHER = join(FAKE_CLAUDE_DIR, 'claude.cmd');
/** Exit code of the fake's safety guard (config folder outside os.tmpdir()). */
export const FAKE_CLAUDE_UNSAFE_EXIT = 97;

export interface FakeAuth {
  readonly loggedIn: boolean;
  readonly email?: string;
  readonly orgId?: string;
  readonly orgName?: string;
  readonly subscriptionType?: string | null;
  readonly authMethod?: string;
  readonly apiKeySource?: string;
  readonly loginExpiresAt?: string;
}

export interface InvocationRecord {
  readonly argv: readonly string[];
  readonly pid: number;
  readonly cwd: string;
  readonly version: string;
  readonly mode: string;
  /** Raw CLAUDE_CONFIG_DIR the fake received; null when the variable was unset. */
  readonly configDir: string | null;
  /** Names (never values) of CLAUDE* / ANTHROPIC* variables present in the fake's environment. */
  readonly claudeEnv: readonly string[];
}

export interface CompletionRecord {
  readonly argv: readonly string[];
  readonly pid: number;
  readonly exitCode: number;
}

export interface LauncherOptions {
  readonly version?: string;
  readonly mode?: string;
  /** File name (default "claude", or "claude.cmd" on Windows). */
  readonly fileName?: string;
}

/** The committed launcher; git may drop the executable bit, so the mode is restored to 0755 first. */
export async function fixtureLauncher(): Promise<string> {
  if (process.platform === 'win32') return FAKE_CLAUDE_WINDOWS_LAUNCHER;
  await chmod(FAKE_CLAUDE_POSIX_LAUNCHER, 0o755);
  return FAKE_CLAUDE_POSIX_LAUNCHER;
}

function launcherVariables(options: LauncherOptions): Array<readonly [string, string]> {
  const variables: Array<readonly [string, string]> = [];
  if (options.version !== undefined) variables.push(['FAKE_CLAUDE_VERSION', options.version]);
  if (options.mode !== undefined) variables.push(['FAKE_CLAUDE_MODE', options.mode]);
  return variables;
}

/** Writes a launcher variant (own version/mode) into `dir` and returns its path. */
export async function createLauncher(dir: string, options: LauncherOptions = {}): Promise<string> {
  await mkdir(dir, { recursive: true });
  const variables = launcherVariables(options);
  if (process.platform === 'win32') {
    const file = join(dir, options.fileName ?? 'claude.cmd');
    const sets = variables.map(([name, value]) => `set "${name}=${value}"`);
    const lines = [
      '@echo off',
      'setlocal',
      ...sets,
      `"${process.execPath}" "${FAKE_CLAUDE_SCRIPT}" %*`,
      'exit /b %ERRORLEVEL%',
      '',
    ];
    await writeFile(file, lines.join('\r\n'));
    return file;
  }
  const file = join(dir, options.fileName ?? 'claude');
  const assignments = variables.map(
    ([name, value]) => `process.env[${JSON.stringify(name)}] = ${JSON.stringify(value)};`,
  );
  const scriptUrl = JSON.stringify(pathToFileURL(FAKE_CLAUDE_SCRIPT).href);
  const lines = [
    '#!/usr/bin/env node',
    "'use strict';",
    ...assignments,
    `import(${scriptUrl}).catch((error) => { process.stderr.write(String(error) + '\\n'); process.exitCode = 98; });`,
    '',
  ];
  await writeFile(file, lines.join('\n'));
  await chmod(file, 0o755);
  return file;
}

/**
 * Environment for children started by tests: node first on PATH (the launchers use `env node`), a temp
 * HOME, and none of the developer's CLAUDE* / ANTHROPIC* / FAKE_CLAUDE* variables (the developer's shell
 * may export a REAL CLAUDE_CONFIG_DIR).
 */
export function testHostEnv(
  home: string,
  extra: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!/^(CLAUDE|ANTHROPIC|FAKE_CLAUDE)/i.test(name) && name.toUpperCase() !== 'PATH')
      env[name] = value;
  }
  const inheritedPath = Object.entries(process.env).find(
    ([name]) => name.toUpperCase() === 'PATH',
  )?.[1];
  env.PATH = [dirname(process.execPath), inheritedPath ?? ''].join(delimiter);
  env.HOME = home;
  env.USERPROFILE = home;
  return { ...env, ...extra };
}

async function readJsonLines<T>(file: string): Promise<T[]> {
  if (!existsSync(file)) return [];
  const text = await readFile(file, 'utf8');
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}

export function readInvocations(configDir: string): Promise<InvocationRecord[]> {
  return readJsonLines<InvocationRecord>(join(configDir, 'fake-invocations.log'));
}

export function readCompletions(configDir: string): Promise<CompletionRecord[]> {
  return readJsonLines<CompletionRecord>(join(configDir, 'fake-completions.log'));
}

export async function writeFakeAuth(configDir: string, auth: FakeAuth): Promise<void> {
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, 'fake-auth.json'), JSON.stringify(auth, null, 2));
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

/**
 * Only a single, real process id may ever be signalled: pid 0 and negative pids address whole process
 * groups (-1 = every process of the user), so they are refused outright.
 */
function isSingleProcessId(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0;
}

/** True while a process with this pid exists (signal 0 only checks; it delivers nothing). */
export function isProcessAlive(pid: number): boolean {
  if (!isSingleProcessId(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Test cleanup for processes the code under test deliberately abandoned (e.g. the 'hang' mode). */
export function terminate(pid: number): void {
  if (!isSingleProcessId(pid)) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

/** Waits until the fake has recorded `count` invocations in `configDir` and returns them. */
export async function waitForInvocations(
  configDir: string,
  count: number,
  timeoutMs = 10_000,
): Promise<InvocationRecord[]> {
  await waitFor(async () => (await readInvocations(configDir)).length >= count, timeoutMs);
  return readInvocations(configDir);
}
