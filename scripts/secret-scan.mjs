// Secret & personal-data scanner (no external dependencies).
// Scans the repository (git-tracked + untracked, not ignored) or a directory/VSIX listing for
// credentials, tokens and personal data that must never ship.
//   node scripts/secret-scan.mjs              scan the repository
//   node scripts/secret-scan.mjs --dir <path> scan an arbitrary directory (e.g. an unpacked VSIX)
// Exit code 1 when findings exist. Lines containing "secret-scan:allow" are skipped (test fixtures
// that deliberately contain FAKE token shapes must carry that marker).
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BINARY_FILE_PATTERN, createSecretRules, scanText } from './lib/secret-rules.mjs';

// The rule table (shared with scripts/verify-vsix.mjs). It includes the user running the scan: that
// user's name and home folder must never be committed or shipped.
const RULES = createSecretRules();
const RULES_FILE = 'scripts/lib/secret-rules.mjs';

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'coverage',
  '.vscode-test',
  '.qodo',
]);
const SKIP_EXT = BINARY_FILE_PATTERN;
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
  if (rel.replace(/\\/g, '/') === RULES_FILE) continue; // contains the rule patterns themselves
  let text;
  try {
    const full = join(root, rel);
    if (statSync(full).size > 5_000_000) continue;
    text = readFileSync(full, 'utf8');
  } catch {
    continue;
  }
  for (const finding of scanText(text, RULES)) findings.push({ file: rel, ...finding });
}

if (findings.length) {
  console.error(`secret-scan: ${findings.length} finding(s)`);
  for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.rule}`);
  process.exit(1);
}
console.log(`secret-scan: OK (${files.length} files scanned in ${root})`);
