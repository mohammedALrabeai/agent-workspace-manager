// Content verification of a packaged extension (.vsix): an allow-list of entries plus the secret,
// personal-path, bidi and control-character rules of scripts/lib/secret-rules.mjs for every text entry.
// Used by scripts/verify-vsix.mjs; kept free of process/console access so it can be unit-tested.
import { BINARY_FILE_PATTERN, createSecretRules, scanText } from './secret-rules.mjs';
import { readZipEntries } from './zip-reader.mjs';

/** Files a VSIX of this extension may contain (vsce stores README/CHANGELOG/LICENSE under its own names). */
export const VSIX_ALLOWED_FILES = Object.freeze([
  'extension.vsixmanifest',
  '[Content_Types].xml',
  'extension/package.json',
  'extension/package.nls.json',
  'extension/package.nls.ar.json',
  'extension/l10n/bundle.l10n.json',
  'extension/l10n/bundle.l10n.ar.json',
  'extension/dist/extension.js',
  'extension/README.md',
  'extension/readme.md',
  'extension/CHANGELOG.md',
  'extension/changelog.md',
  'extension/LICENSE',
  'extension/LICENSE.txt',
  'extension/LICENSE.md',
  'extension/SECURITY.md',
  'extension/PRIVACY.md',
]);

/** Folders whose whole content may ship. */
export const VSIX_ALLOWED_FOLDERS = Object.freeze([
  'extension/resources/icons/',
  'extension/resources/walkthrough/',
]);

/** Without these the archive is not an installable extension. */
export const VSIX_REQUIRED_FILES = Object.freeze([
  'extension.vsixmanifest',
  '[Content_Types].xml',
  'extension/package.json',
  'extension/dist/extension.js',
]);

/** Anything but printable text in a name: C0/C1 controls and bidi marks, embeddings, overrides, isolates. */
const UNSAFE_NAME_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- detecting control characters is the purpose of this pattern
  /[\x00-\x1f\x7f-\x9f\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/u;

/**
 * Why an entry name cannot be trusted, or undefined. Names must be relative, use forward slashes and
 * contain no empty, "." or ".." segment: otherwise `extension/resources/icons/../../x` would pass a
 * prefix check and extract somewhere else.
 */
export function entryNameProblem(name) {
  if (typeof name !== 'string' || name === '') return 'empty name';
  if (UNSAFE_NAME_CHARACTERS.test(name)) return 'control or bidirectional character in the name';
  if (name.includes('\\')) return 'backslash in the name';
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return 'absolute path';
  const segments = (name.endsWith('/') ? name.slice(0, -1) : name).split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return 'empty, "." or ".." path segment';
  }
  return undefined;
}

/** True for an allow-listed file, a file inside an allow-listed folder, or a folder leading to one. */
export function isAllowedEntry(name) {
  if (entryNameProblem(name) !== undefined) return false;
  if (name.endsWith('/')) {
    return (
      VSIX_ALLOWED_FOLDERS.some((folder) => folder.startsWith(name) || name.startsWith(folder)) ||
      VSIX_ALLOWED_FILES.some((file) => file.startsWith(name))
    );
  }
  return (
    VSIX_ALLOWED_FILES.includes(name) ||
    VSIX_ALLOWED_FOLDERS.some((folder) => name.startsWith(folder))
  );
}

function problem(kind, entry, message, extra = {}) {
  return { kind, ...(entry === undefined ? {} : { entry }), message, ...extra };
}

function namingProblems(entries) {
  const problems = [];
  const seen = new Set();
  for (const entry of entries) {
    const unsafe = entryNameProblem(entry.name);
    if (unsafe !== undefined) {
      problems.push(problem('unsafe-name', entry.name, unsafe));
    } else if (!isAllowedEntry(entry.name)) {
      problems.push(problem('not-allowed', entry.name, 'not on the allow-list'));
    }
    // Two entries with one name: installers disagree about which one wins.
    const key = entry.name.toLowerCase();
    if (seen.has(key))
      problems.push(problem('duplicate', entry.name, 'more than one entry with this name'));
    seen.add(key);
  }
  for (const required of VSIX_REQUIRED_FILES) {
    if (!entries.some((entry) => entry.name === required)) {
      problems.push(problem('missing', required, 'required entry is missing'));
    }
  }
  return problems;
}

function contentProblems(entries, rules) {
  const problems = [];
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    let content;
    try {
      content = entry.read();
    } catch (error) {
      problems.push(
        problem('archive', entry.name, error instanceof Error ? error.message : String(error)),
      );
      continue;
    }
    if (BINARY_FILE_PATTERN.test(entry.name)) continue;
    // The allow marker of the repository scan is NOT honoured: nothing that ships may need it.
    for (const finding of scanText(content.toString('utf8'), rules, { honorAllowMarker: false })) {
      problems.push(
        problem('secret', entry.name, `matches rule ${finding.rule}`, {
          line: finding.line,
          rule: finding.rule,
        }),
      );
    }
  }
  return problems;
}

/**
 * Verifies a VSIX held in memory. Never throws for a bad archive: every reason to reject it is a
 * problem (`archive`, `unsafe-name`, `not-allowed`, `duplicate`, `missing`, `secret`).
 * `options.rules` replaces the default rule table (tests); `options.identity` is passed to it.
 */
export function verifyVsix(buffer, options = {}) {
  let entries;
  try {
    entries = readZipEntries(buffer);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { entries: [], totalSize: 0, problems: [problem('archive', undefined, message)] };
  }
  const rules = options.rules ?? createSecretRules(options.identity);
  return {
    entries: entries.map((entry) => ({
      name: entry.name,
      size: entry.size,
      compressedSize: entry.compressedSize,
    })),
    totalSize: entries.reduce((sum, entry) => sum + entry.size, 0),
    problems: [...namingProblems(entries), ...contentProblems(entries, rules)],
  };
}
