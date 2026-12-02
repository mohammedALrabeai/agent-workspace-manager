// Fake Claude Code CLI for Agent Workspace Manager tests (never the real binary; no network code at all).
//
// SAFETY: it refuses to run (exit 97) unless its config folder lies inside os.tmpdir(): either
// CLAUDE_CONFIG_DIR points inside os.tmpdir(), or CLAUDE_CONFIG_DIR is unset and HOME (the default
// account's home) is inside os.tmpdir(). A misconfigured test can therefore never touch a real account.
//
// Behaviour:
//   <configDir>/fake-auth.json   {loggedIn, email, orgId, orgName, subscriptionType, authMethod, ...}
//   FAKE_CLAUDE_VERSION          reported version (default 2.1.334); gates fields like the real CLI
//   FAKE_CLAUDE_MODE             garbage | ansi | hang | slow:<ms> | crash
//   FAKE_CLAUDE_HANG_MS          how long 'hang' waits before giving up (default 120000)
//   FAKE_CLAUDE_LOGIN_AS=<email> `auth login` signs in as <email>; FAKE_CLAUDE_LOGIN=cancel|fail
// Every invocation appends {argv, pid, configDir, claudeEnv, ...} to <configDir>/fake-invocations.log;
// every finished command appends {argv, pid, exitCode} to <configDir>/fake-completions.log.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const EXIT_UNSAFE = 97;
const VERSION = process.env.FAKE_CLAUDE_VERSION || '2.1.334';
const MODE = process.env.FAKE_CLAUDE_MODE || '';
const HANG_MS = Number(process.env.FAKE_CLAUDE_HANG_MS || 120000);
const ARGV = process.argv.slice(2);
const FOLDS_CASE = process.platform === 'win32' || process.platform === 'darwin';

// ------------------------------------------------------------------------------------------------
// Safety guard
// ------------------------------------------------------------------------------------------------

/** realpath of the deepest existing ancestor plus the missing tail. */
function physical(target) {
  const missing = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(realpathSync.native(current), ...missing);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...missing);
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

function strictlyInside(child, parent) {
  const fold = (value) => (FOLDS_CASE ? value.toLowerCase() : value);
  const relative = path.relative(fold(physical(parent)), fold(physical(child)));
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function refuse(reason) {
  process.stderr.write(
    `fake-claude: refusing to run (${reason}); config folders must lie inside os.tmpdir()\n`,
  );
  process.exit(EXIT_UNSAFE);
}

/** Effective folders, like the real CLI: CLAUDE_CONFIG_DIR verbatim (NFC) or ~/.claude with ~/.claude.json. */
function resolveContext() {
  const raw = process.env.CLAUDE_CONFIG_DIR;
  const tmp = os.tmpdir();
  if (raw === undefined) {
    const home = os.homedir();
    if (!strictlyInside(home, tmp))
      refuse('CLAUDE_CONFIG_DIR is unset and HOME is not inside os.tmpdir()');
    const configRoot = path.join(home, '.claude');
    return {
      raw: null,
      configRoot,
      configDir: configRoot,
      globalConfig: path.join(home, '.claude.json'),
    };
  }
  if (raw === '') refuse('CLAUDE_CONFIG_DIR is empty');
  const configDir = path.resolve(process.cwd(), raw);
  if (!strictlyInside(configDir, tmp)) refuse('CLAUDE_CONFIG_DIR is not inside os.tmpdir()');
  return {
    raw,
    configRoot: raw.normalize('NFC'),
    configDir,
    globalConfig: path.join(configDir, '.claude.json'),
  };
}

// ------------------------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------------------------

function versionNumbers(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [2, 1, 334];
}

function atLeast(minimum) {
  const actual = versionNumbers(VERSION);
  const wanted = versionNumbers(minimum);
  for (let index = 0; index < 3; index++) {
    if (actual[index] !== wanted[index]) return actual[index] > wanted[index];
  }
  return true;
}

function claudeEnvNames() {
  return Object.keys(process.env)
    .filter((name) => /^(CLAUDE|ANTHROPIC)/i.test(name))
    .sort();
}

function appendRecord(ctx, fileName, record) {
  mkdirSync(ctx.configDir, { recursive: true, mode: 0o700 });
  appendFileSync(path.join(ctx.configDir, fileName), `${JSON.stringify(record)}\n`, {
    mode: 0o600,
  });
}

function logInvocation(ctx) {
  appendRecord(ctx, 'fake-invocations.log', {
    argv: ARGV,
    pid: process.pid,
    cwd: process.cwd(),
    version: VERSION,
    mode: MODE,
    configDir: ctx.raw,
    claudeEnv: claudeEnvNames(),
    time: new Date().toISOString(),
  });
}

/** Writes the output in the requested mode, records the completion and sets the exit code. */
function finish(ctx, stdout, exitCode, stderr = '') {
  appendRecord(ctx, 'fake-completions.log', { argv: ARGV, pid: process.pid, exitCode });
  if (MODE === 'garbage') {
    process.stdout.write('Ω garbage output {not: json, "unterminated\n');
  } else if (MODE === 'ansi') {
    process.stdout.write(
      `\u001b]0;claude\u0007\u001b[2K\u001b[1G\u001b[32m${stdout.trimEnd()}\u001b[39m\u001b[2G\n`,
    );
  } else {
    process.stdout.write(stdout);
  }
  if (stderr !== '') process.stderr.write(stderr);
  process.exitCode = exitCode;
}

function readFakeAuth(ctx) {
  const file = path.join(ctx.configDir, 'fake-auth.json');
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    process.stderr.write(
      'fake-claude: fake-auth.json is not valid JSON; treating the account as signed out\n',
    );
    return undefined;
  }
}

/** Like the real CLI, `auth status` creates the folder and the global config file (never overwritten). */
function ensureGlobalConfig(ctx) {
  mkdirSync(ctx.configDir, { recursive: true, mode: 0o700 });
  if (existsSync(ctx.globalConfig)) return;
  const content = {
    firstStartTime: new Date().toISOString(),
    migrationVersion: 13,
    machineID: 'fake-machine-id',
  };
  writeFileSync(ctx.globalConfig, `${JSON.stringify(content, null, 2)}\n`, {
    mode: 0o600,
    flag: 'wx',
  });
}

// ------------------------------------------------------------------------------------------------
// auth status
// ------------------------------------------------------------------------------------------------

/** Credential sources of the environment beat the folder sign-in (CLAUDE_CODE_INTEGRATION.md §4.3). */
function environmentCredential() {
  const env = process.env;
  const providers = [
    ['CLAUDE_CODE_USE_BEDROCK', 'bedrock'],
    ['CLAUDE_CODE_USE_VERTEX', 'vertex'],
    ['CLAUDE_CODE_USE_FOUNDRY', 'foundry'],
  ];
  for (const [name, provider] of providers) {
    if (env[name] === '1') return { authMethod: 'third_party', apiProvider: provider };
  }
  if (env.ANTHROPIC_AUTH_TOKEN) return { authMethod: 'oauth_token', apiProvider: 'firstParty' };
  if (env.ANTHROPIC_API_KEY) {
    return { authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' };
  }
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return { authMethod: 'oauth_token', apiProvider: 'firstParty' };
  return undefined;
}

function statusObject(ctx, auth) {
  const fromEnv = environmentCredential();
  const loggedIn = fromEnv !== undefined || auth?.loggedIn === true;
  const status = {
    loggedIn,
    authMethod: fromEnv?.authMethod ?? (loggedIn ? (auth.authMethod ?? 'claude.ai') : 'none'),
    apiProvider: fromEnv?.apiProvider ?? auth?.apiProvider ?? 'firstParty',
  };
  if (fromEnv?.apiKeySource) status.apiKeySource = fromEnv.apiKeySource;
  if (fromEnv === undefined && loggedIn) {
    if (auth.apiKeySource) status.apiKeySource = auth.apiKeySource;
    status.email = auth.email ?? null;
    status.orgId = auth.orgId ?? null;
    status.orgName = auth.orgName ?? null;
    status.subscriptionType = auth.subscriptionType ?? null;
  }
  if (atLeast('2.1.333')) status.analyticsDisabled = false;
  if (atLeast('2.1.268')) {
    status.projectsDirectory = path.join(ctx.configRoot, 'projects');
    status.configDirectory = ctx.configRoot;
  }
  if (atLeast('2.1.318')) {
    const in30Days = new Date(Date.now() + 30 * 86_400_000).toISOString();
    status.loginExpiresAt =
      loggedIn && fromEnv === undefined ? (auth.loginExpiresAt ?? in30Days) : null;
  }
  if (atLeast('2.1.333')) status.consoleProfileSignInOffered = !loggedIn;
  return status;
}

function statusText(status) {
  if (!status.loggedIn) return 'Not logged in. Run claude auth login to authenticate.\n';
  if (status.apiKeySource) return `API key: ${status.apiKeySource}\n`;
  if (status.authMethod !== 'claude.ai') return `Auth method: ${status.authMethod}\n`;
  return `Login method: Claude account\nOrganization: ${status.orgName ?? ''}\nEmail: ${status.email ?? ''}\n`;
}

function authStatus(ctx, options) {
  const unknown = options.find((option) => option !== '--json' && option !== '--text');
  if (unknown !== undefined) return finish(ctx, '', 1, `error: unknown option '${unknown}'\n`);
  ensureGlobalConfig(ctx);
  const status = statusObject(ctx, readFakeAuth(ctx));
  const exitCode = status.loggedIn ? 0 : 1;
  // With both flags, text wins (V05).
  const text = options.includes('--text')
    ? statusText(status)
    : `${JSON.stringify(status, null, 2)}\n`;
  return finish(ctx, text, exitCode);
}

// ------------------------------------------------------------------------------------------------
// auth login
// ------------------------------------------------------------------------------------------------

function parseLoginOptions(options) {
  const parsed = { method: 'claudeai', email: undefined, unknown: undefined };
  for (let index = 0; index < options.length; index++) {
    const option = options[index];
    if (option === '--claudeai') parsed.method = 'claudeai';
    else if (option === '--console') parsed.method = 'console';
    else if (option === '--sso') parsed.method = 'sso';
    else if (option === '--email') parsed.email = options[++index];
    else parsed.unknown ??= option;
  }
  return parsed;
}

function authLogin(ctx, options) {
  const parsed = parseLoginOptions(options);
  if (parsed.unknown !== undefined)
    return finish(ctx, '', 1, `error: unknown option '${parsed.unknown}'\n`);
  if (process.env.FAKE_CLAUDE_LOGIN === 'cancel') return finish(ctx, '', 130, '\n');
  if (process.env.FAKE_CLAUDE_LOGIN === 'fail') {
    return finish(ctx, '', 1, 'Login failed: simulated failure (FAKE_CLAUDE_LOGIN=fail)\n');
  }
  const email = process.env.FAKE_CLAUDE_LOGIN_AS;
  if (!email)
    return finish(ctx, '', 1, 'Login failed: no fake identity (set FAKE_CLAUDE_LOGIN_AS)\n');
  mkdirSync(ctx.configDir, { recursive: true, mode: 0o700 });
  const auth = {
    loggedIn: true,
    email,
    orgId: '00000000-0000-4000-8000-0000000000aa',
    orgName: 'Fake Organization',
    subscriptionType: parsed.method === 'console' ? null : 'pro',
    authMethod: parsed.method === 'console' ? 'api_key' : 'claude.ai',
    ...(parsed.method === 'console' ? { apiKeySource: '/login managed key' } : {}),
  };
  writeFileSync(path.join(ctx.configDir, 'fake-auth.json'), `${JSON.stringify(auth, null, 2)}\n`, {
    mode: 0o600,
  });
  return finish(ctx, 'Login successful.\n', 0);
}

// ------------------------------------------------------------------------------------------------
// Dispatch
// ------------------------------------------------------------------------------------------------

/** Before 2.1.41 (and for unknown words) the CLI treats its arguments as a PROMPT (§4.6). */
function promptMode(ctx) {
  return finish(ctx, 'Not logged in · Please run /login\n', 1);
}

function resume(ctx, options) {
  const target = options[0];
  if (target === undefined || target.startsWith('-')) {
    return finish(ctx, '', 1, "error: option '--resume' needs a session id or transcript path\n");
  }
  const fork = options.includes('--fork-session');
  return finish(ctx, `fake-claude: resume ${target}${fork ? ' (fork)' : ''}\n`, 0);
}

function dispatch(ctx) {
  const [first, second, ...rest] = ARGV;
  if (first === '--version' || first === '-v') return finish(ctx, `${VERSION} (Claude Code)\n`, 0);
  if (first === 'auth' && !atLeast('2.1.41')) return promptMode(ctx);
  if (first === 'auth' && second === 'status') return authStatus(ctx, rest);
  if (first === 'auth' && second === 'login') return authLogin(ctx, rest);
  if (first === 'auth')
    return finish(ctx, '', 2, `fake-claude: 'auth ${second ?? ''}' is not supported by the fake\n`);
  if (first === '--resume') return resume(ctx, ARGV.slice(1));
  if (first === '--continue') return finish(ctx, 'fake-claude: continue latest session\n', 0);
  if (first === undefined) return finish(ctx, 'fake-claude: interactive session\n', 0);
  return promptMode(ctx);
}

async function main() {
  const ctx = resolveContext();
  logInvocation(ctx);
  if (MODE === 'hang') {
    await delay(HANG_MS);
    process.stderr.write('fake-claude: hang mode gave up\n');
    process.exitCode = 124;
    return;
  }
  const slow = /^slow:(\d+)$/.exec(MODE);
  if (slow) await delay(Number(slow[1]));
  if (MODE === 'crash') {
    process.stdout.write('{\n  "loggedIn": ');
    process.stderr.write('fake-claude: simulated crash (SIGABRT)\n');
    process.exitCode = 134;
    return;
  }
  dispatch(ctx);
}

await main();
