/**
 * Static product invariants (AGENTS.md "Non-negotiable safety rules", SECURITY_MODEL.md, AC-008, AC-017,
 * AC-022, AC-043, AC-044). These rules are true "by design"; this test keeps them true by scanning the
 * product sources, so a future change that adds network code, telemetry, a sign-out, a credential read or
 * a write to the process environment fails the security project instead of slipping through review.
 *
 * The scan works on source text with comments removed, so documentation may still mention the forbidden
 * things (for example the user-facing instruction to run "claude auth logout" by hand).
 */
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');

interface SourceFile {
  /** Repository-relative path with forward slashes. */
  readonly file: string;
  /** Source text without comments. */
  readonly code: string;
}

function listTypeScriptFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...listTypeScriptFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) found.push(full);
  }
  return found;
}

/**
 * Removes block and line comments while keeping string, template and regular-expression-free code
 * intact enough for pattern checks. String contents are preserved (several rules look at literals).
 */
function stripComments(text: string): string {
  let result = '';
  let index = 0;
  let quote: string | undefined;
  while (index < text.length) {
    const char = text.charAt(index);
    const next = text.charAt(index + 1);
    if (quote !== undefined) {
      result += char;
      if (char === '\\') {
        result += next;
        index += 2;
        continue;
      }
      if (char === quote) quote = undefined;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      result += char;
      index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      const end = text.indexOf('\n', index);
      index = end === -1 ? text.length : end;
      continue;
    }
    if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? text.length : end + 2;
      continue;
    }
    result += char;
    index += 1;
  }
  return result;
}

const SOURCES: readonly SourceFile[] = listTypeScriptFiles(SRC_ROOT).map((full) => ({
  file: path.relative(REPO_ROOT, full).split(path.sep).join('/'),
  code: stripComments(readFileSync(full, 'utf8')),
}));

/** Files (repository-relative) whose code matches the pattern, except the allowed ones. */
function offenders(pattern: RegExp, allowed: readonly string[] = []): string[] {
  return SOURCES.filter((source) => !allowed.some((prefix) => source.file.startsWith(prefix)))
    .filter((source) => pattern.test(source.code))
    .map((source) => source.file);
}

interface Rule {
  readonly criterion: string;
  readonly name: string;
  readonly pattern: RegExp;
  /** Path prefixes that may match (each with the reason in a comment next to the rule). */
  readonly allowed?: readonly string[];
  /** Offending snippets the pattern must recognise, so that a weakened pattern fails the test. */
  readonly samples: readonly string[];
}

const RULES: readonly Rule[] = [
  // --- No data leaves the machine (AC-022) ---------------------------------------------------------
  {
    criterion: 'AC-022',
    name: 'imports no network module',
    pattern:
      /(?:from\s+|require\(\s*|import\(\s*)['"](?:node:)?(?:http|https|http2|net|tls|dgram|dns|dns\/promises|undici|ws|inspector)['"]/,
    samples: [
      "import * as https from 'node:https';",
      "import { request } from 'http';",
      "const net = require('net');",
      'const dns = await import("node:dns/promises");',
    ],
  },
  {
    criterion: 'AC-022',
    name: 'uses no network global',
    pattern:
      /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|\bnavigator\./,
    samples: [
      "await fetch('https://example.invalid');",
      'new XMLHttpRequest()',
      'new WebSocket(url)',
      'navigator.sendBeacon(url, data)',
    ],
  },
  {
    criterion: 'AC-022',
    name: 'uses no telemetry API',
    pattern:
      /createTelemetryLogger|TelemetryLogger|TelemetrySender|isTelemetryEnabled|onDidChangeTelemetryEnabled/,
    samples: ['vscode.env.createTelemetryLogger(sender)', 'vscode.env.isTelemetryEnabled'],
  },
  {
    criterion: 'AC-022',
    name: 'never opens an external address or forwards a port',
    pattern: /\bopenExternal\b|\basExternalUri\b|\bopenTunnel\b/,
    samples: ['vscode.env.openExternal(uri)', 'vscode.env.asExternalUri(uri)'],
  },
  {
    criterion: 'AC-022',
    name: 'registers nothing for Settings Sync',
    pattern: /\bsetKeysForSync\b/,
    samples: ["context.globalState.setKeysForSync(['key'])"],
  },
  // --- No credential handling (AC-017) -------------------------------------------------------------
  {
    criterion: 'AC-017',
    name: 'names credential files only in the denylist',
    pattern: /\.?credentials\.json/,
    allowed: ['src/shared/sensitive-files.ts'], // the denylist itself
    samples: ["path.join(dir, '.credentials.json')"],
  },
  {
    criterion: 'AC-017',
    name: 'never touches an operating-system credential store or VS Code secret storage',
    pattern:
      /keytar|find-generic-password|add-generic-password|secret-tool|libsecret|cmdkey|CredRead|SecretStorage|context\.secrets\b/,
    samples: [
      "run('security', ['find-generic-password', '-s', name])",
      "run('secret-tool', ['lookup'])",
      'await context.secrets.get(key)',
    ],
  },
  {
    criterion: 'AC-017',
    name: 'never reads .claude.json',
    pattern: /read(?:File|Text|Json|Range)[A-Za-z]*\([^)]*\.claude\.json/,
    samples: ["await fs.readFile(path.join(home, '.claude.json'))"],
  },
  // --- No sign-out, no token set-up, no headless prompts (AC-008) ------------------------------------
  {
    criterion: 'AC-008',
    name: 'builds no logout or setup-token invocation',
    pattern: /\blogout\b|setup-token/,
    allowed: [
      'src/ui/messages/', // tells the USER to run "claude auth logout" by hand before archiving
      'src/adapters/claude/cli/version.ts', // rationale text of the auth-subcommand version gate
    ],
    samples: ["args: ['auth', 'logout']", "args: ['setup-token']"],
  },
  {
    criterion: 'AC-008',
    name: 'never passes -p / --print to Claude Code',
    pattern: /['"](?:-p|--print)['"]/,
    samples: ["args.push('-p')", 'args.push("--print")'],
  },
  // --- No automatic switching on usage limits (AC-044) ----------------------------------------------
  {
    criterion: 'AC-044',
    name: 'contains no usage-limit or rate-limit detection',
    pattern: /rate[ _-]?limit|usage[ _-]?limit|\b429\b|\bquota\b|overloaded/i,
    allowed: ['src/ui/messages/'], // the legal notice tells users not to circumvent limits
    samples: [
      "if (output.includes('usage limit')) switchAccount()",
      'status === 429',
      'rate_limit',
    ],
  },
  // --- No modification of the environment or of other products (AC-043) ------------------------------
  {
    criterion: 'AC-043',
    name: 'never writes to process.env',
    pattern:
      /process\.env(?:\.[A-Za-z_]\w*|\[[^\]]+\])\s*(?:=(?!=)|\+=|\?\?=|\|\|=)|delete\s+process\.env|Object\.assign\(\s*process\.env/,
    samples: [
      "process.env.CLAUDE_CONFIG_DIR = '/tmp/x';",
      "process.env['CLAUDE_CONFIG_DIR'] = dir;",
      'delete process.env.CLAUDE_CONFIG_DIR;',
      'Object.assign(process.env, overlay);',
    ],
  },
  {
    criterion: 'AC-043',
    name: 'imports the vscode API only in the layers that may use it',
    pattern: /from\s+['"]vscode['"]/,
    allowed: ['src/extension.ts', 'src/ui/', 'src/adapters/vscode/'],
    samples: ["import * as vscode from 'vscode';"],
  },
  {
    criterion: 'AC-043',
    name: 'spawns processes only through the process infrastructure',
    pattern: /['"](?:node:)?child_process['"]/,
    allowed: ['src/infrastructure/process/'],
    samples: ["import { spawn } from 'node:child_process';"],
  },
  {
    criterion: 'AC-043',
    name: 'creates links only in the file-system infrastructure and the platform capability probe',
    pattern: /\b(?:symlink|symlinkSync|link|linkSync)\s*\(/,
    allowed: ['src/infrastructure/fs/', 'src/adapters/platforms/platform-adapter.ts'],
    samples: ["await fsp.symlink(target, link, 'dir');", 'fs.linkSync(a, b);'],
  },
  {
    criterion: 'AC-043',
    name: 'never writes below the official Claude Code extension or to its binary',
    pattern:
      /(?:writeFile|rename|copyFile|chmod|unlink|rm)[A-Za-z]*\([^)]*(?:extensionPath|bundledBinaryPath)/,
    samples: ['await fs.writeFile(path.join(info.extensionPath, name), data)'],
  },
];

describe('static product invariants', () => {
  it('scans the real product sources', () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(SOURCES.some((source) => source.file === 'src/extension.ts')).toBe(true);
    expect(SOURCES.every((source) => source.code.length > 0)).toBe(true);
  });

  it('the comment stripper keeps code and string contents and drops comments', () => {
    const sample = [
      "const a = 'https://example.invalid'; // fetch(",
      '/* XMLHttpRequest */ const b = `// not a comment`;',
    ].join('\n');
    const stripped = stripComments(sample);
    expect(stripped).toContain("'https://example.invalid'");
    expect(stripped).toContain('`// not a comment`');
    expect(stripped).not.toContain('fetch(');
    expect(stripped).not.toContain('XMLHttpRequest');
  });

  describe.each(RULES)('$criterion: $name', (rule) => {
    it('the pattern recognises every offending sample', () => {
      for (const sample of rule.samples) expect(sample).toMatch(rule.pattern);
    });

    it('no product source violates the rule', () => {
      expect(offenders(rule.pattern, rule.allowed)).toEqual([]);
    });

    it('every exemption is still needed', () => {
      for (const prefix of rule.allowed ?? []) {
        const used = SOURCES.some(
          (source) => source.file.startsWith(prefix) && rule.pattern.test(source.code),
        );
        expect(used, `unused exemption: ${prefix}`).toBe(true);
      }
    });
  });

  it('the logout rationale of the version gate is never an argument', () => {
    const version = SOURCES.find((source) => source.file === 'src/adapters/claude/cli/version.ts');
    expect(version).toBeDefined();
    expect(version?.code ?? '').not.toMatch(/\[[^\]]*['"]logout['"][^\]]*\]/);
  });

  it('has no runtime dependencies', () => {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
    );
    const dependencies =
      typeof manifest === 'object' && manifest !== null && 'dependencies' in manifest
        ? manifest.dependencies
        : undefined;
    expect(Object.keys((dependencies ?? {}) as Record<string, unknown>)).toEqual([]);
  });
});
