// Secret, personal-path, bidi and control-character rules shared by scripts/secret-scan.mjs (repository)
// and scripts/verify-vsix.mjs (packaged extension). No external dependencies.
//
// A line that contains ALLOW_MARKER is skipped by the repository scan (test fixtures that deliberately
// carry FAKE token shapes). The VSIX verifier does not honour the marker: nothing that ships may need it.
import { homedir, userInfo } from 'node:os';

export const ALLOW_MARKER = 'secret-scan:allow';

/** Files that are never scanned as text. */
export const BINARY_FILE_PATTERN = /\.(png|jpe?g|gif|ico|webp|vsix|zip|gz|woff2?|ttf|lock)$/i;

// Placeholder user names that may appear in synthetic test paths and documentation examples.
const PLACEHOLDERS =
  '(?:<|\\$|%|user|username|name|you|me\\b|runner|runneradmin|example|tester|test|someone|alice|bob|jane|john|dev|demo|sample|person|other|linuxbrew)';

const BASE_RULES = [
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

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function currentUsername() {
  try {
    return userInfo().username;
  } catch {
    return '';
  }
}

/**
 * The rule table. The user running the scan is part of it: that user's name and home folder must never
 * be committed or shipped (`identity` replaces the current user in tests).
 */
export function createSecretRules(identity = {}) {
  const username = identity.username ?? currentUsername();
  const home = identity.homeDir ?? homedir();
  const rules = [...BASE_RULES];
  if (username && username.length >= 3 && !new RegExp(`^${PLACEHOLDERS}$`, 'i').test(username)) {
    rules.push({
      id: 'current-user-path',
      re: new RegExp(`[/\\\\](?:Users|home)[/\\\\]${escapeRegExp(username)}(?:[/\\\\]|$)`, 'i'),
    });
  }
  if (home && home.length > 3) {
    rules.push({ id: 'current-home-dir', re: new RegExp(escapeRegExp(home), 'i') });
  }
  return rules;
}

/** Findings of one text, line by line and rule by rule: `{ line (1-based), rule }`. */
export function scanText(text, rules, options = {}) {
  const honorAllowMarker = options.honorAllowMarker ?? true;
  const findings = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (honorAllowMarker && line.includes(ALLOW_MARKER)) return;
    for (const rule of rules) {
      if (rule.re.test(line)) findings.push({ line: index + 1, rule: rule.id });
    }
  });
  return findings;
}
