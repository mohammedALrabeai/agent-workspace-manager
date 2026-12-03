/**
 * Files and folders inside a Claude config dir that the extension must NEVER read, copy, back up,
 * link or share. Matching is done on the path relative to the config dir, case-insensitively.
 * (Authentication material, global config that may hold API keys, and per-account configuration.)
 */
export const NEVER_TOUCH_FILE_NAMES: readonly string[] = [
  '.credentials.json',
  'credentials.json',
  '.claude.json',
  '.claude.json.lock',
  '.env',
];

/** Name fragments that mark a file as credential material wherever it appears. */
export const NEVER_TOUCH_NAME_FRAGMENTS: readonly string[] = [
  'credential',
  'oauth',
  'token',
  'keychain',
  'secret',
];

/** Per-account configuration that must not be shared together with conversation history. */
export const NEVER_SHARE_TOP_LEVEL: readonly string[] = [
  'settings.json',
  'settings.local.json',
  'CLAUDE.md',
  'agents',
  'commands',
  'hooks',
  'plugins',
  'skills',
  'output-styles',
  'statsig',
  'ide',
  'backups',
  'mcp.json',
  '.mcp.json',
];

/** True when a path (relative to a config dir, any separator) must never be read/copied/backed up. */
export function isSensitiveRelativePath(relativePath: string): boolean {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean);
  const base = (parts[parts.length - 1] ?? '').toLowerCase();
  if (NEVER_TOUCH_FILE_NAMES.some((n) => n.toLowerCase() === base)) return true;
  if (/^\.claude\.json\.backup/i.test(base)) return true;
  return NEVER_TOUCH_NAME_FRAGMENTS.some((f) => base.includes(f));
}
