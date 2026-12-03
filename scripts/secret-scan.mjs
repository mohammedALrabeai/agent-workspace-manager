// Secret & personal-data scanner (no external dependencies).
// Scans the repository (git-tracked + untracked, not ignored) or a directory/VSIX listing for
// credentials, tokens and personal data that must never ship.
//   node scripts/secret-scan.mjs              scan the repository
//   node scripts/secret-scan.mjs --dir <path> scan an arbitrary directory (e.g. an unpacked VSIX)
// Exit code 1 when findings exist. Lines containing "secret-scan:allow" are skipped (test fixtures
// that deliberately contain FAKE token shapes must carry that marker).
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, relative } from 'node:path';

// Placeholder user names that may appear in synthetic test paths and documentation examples.
const PLACEHOLDERS =
  '(?:<|\\$|%|user|username|name|you|me\\b|runner|runneradmin|example|tester|test|someone|alice|bob|jane|john|dev|demo|sample|person|other|linuxbrew)';

const RULES = [
  { id: 'anthropic-api-key', re: /sk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{20,}/ },
  { id: 'anthropic-oauth-token', re: /sk-ant-o(?:at|rt)\d{2}-[A-Za-z0-9_-]{20,}/ },
  { id: 'generic-anthropic-key', re: /sk-ant-[A-Za-z0-9_-]{30,}/ },
  { id: 'private-key-block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { id: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { id: 'github-fine-grained-token', re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/ },
  { id: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { id: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  {
    id: 'credential-json-field',
    re: /"(?:accessToken|refreshToken|access_token|refresh_token|claudeAiOauth)"\s*:\s*"[^"]{12,}"/,
  },
  // Generic personal paths. Conventional placeholder names used in tests and docs are allowed.
  {
    id: 'macos-personal-path',
    re: new RegExp(`/Users/(?!${PLACEHOLDERS})[a-z][a-z0-9._-]+/`, 'i'),
  },
  {
    id: 'windows-personal-path',
    re: new RegExp(`[A-Za-z]:\\\\Users\\\\(?!${PLACEHOLDERS})[A-Za-z][\\w.-]+\\\\`, 'i'),
  },
  { id: 'linux-personal-path', re: new RegExp(`/home/(?!${PLACEHOLDERS})[a-z][a-z0-9._-]+/`, 'i') },
  // "Trojan Source" (CVE-2021-42574): invisible bidirectional control characters must never appear in
  // the repository; write them as \\u escapes in source code instead.
  { id: 'bidi-control-character', re: /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/ },
  // Literal control characters (other than tab/newline/CR) do not belong in text files; use escapes.
  // eslint-disable-next-line no-control-regex -- detecting control characters is the purpose of this rule
  { id: 'control-character', re: /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ },
];

// The real user running the scan: its user name and home folder must never be committed or shipped.
const realUser = (() => {
  try {
    return userInfo().username;
  } catch {
    return '';
  }
})();
if (realUser && realUser.length >= 3 && !new RegExp(`^${PLACEHOLDERS}$`, 'i').test(realUser)) {
  const escaped = realUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  RULES.push({
    id: 'current-user-path',
    re: new RegExp(`[/\\\\](?:Users|home)[/\\\\]${escaped}(?:[/\\\\]|$)`, 'i'),
  });
}
const realHome = homedir();
if (realHome && realHome.length > 3) {
  RULES.push({
    id: 'current-home-dir',
    re: new RegExp(realHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
  });
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'coverage',
  '.vscode-test',
  '.qodo',
]);
const SKIP_EXT = /\.(png|jpe?g|gif|ico|webp|vsix|zip|gz|woff2?|ttf|lock)$/i;
const SKIP_FILES = new Set(['package-lock.json']);

function walk(dir, base, out) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, base, out);
    else out.push(relative(base, full));
  }
  return out;
}

function repoFiles(root) {
  try {
    const raw = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root });
    return raw.toString('utf8').split('\0').filter(Boolean);
  } catch {
    return walk(root, root, []);
  }
}

const dirFlag = process.argv.indexOf('--dir');
const root = dirFlag > -1 ? process.argv[dirFlag + 1] : process.cwd();
const files = dirFlag > -1 ? walk(root, root, []) : repoFiles(root);

const findings = [];
for (const rel of files) {
  const name = rel.split(/[\\/]/).pop() ?? rel;
  if (SKIP_EXT.test(rel) || SKIP_FILES.has(name)) continue;
  if (rel === 'scripts/secret-scan.mjs') continue; // contains the rule patterns themselves
  let text;
  try {
    const full = join(root, rel);
    if (statSync(full).size > 5_000_000) continue;
    text = readFileSync(full, 'utf8');
  } catch {
    continue;
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.includes('secret-scan:allow')) return;
    for (const rule of RULES) {
      if (rule.re.test(line)) findings.push({ file: rel, line: i + 1, rule: rule.id });
    }
  });
}

if (findings.length) {
  console.error(`secret-scan: ${findings.length} finding(s)`);
  for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.rule}`);
  process.exit(1);
}
console.log(`secret-scan: OK (${files.length} files scanned in ${root})`);
