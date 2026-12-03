/**
 * File and folder names of Claude Code's config-dir layout (docs/research/SESSION_STORAGE_RESEARCH.md
 * §2.3, §2.4, §3.2) and the validation applied before any of them is joined into a path.
 */
import { AwmError } from '../../../core/errors';
import { isUuid } from '../../../shared/clock';

export const PROJECTS_DIR_NAME = 'projects';
export const FILE_HISTORY_DIR_NAME = 'file-history';
export const SETTINGS_FILE_NAME = 'settings.json';
/** VS Code / Desktop title sidecar inside the session folder: `{ customTitle, by, at }`. */
export const CUSTOM_TITLE_SIDECAR_NAME = 'custom-title.json';
export const TRANSCRIPT_EXTENSION = '.jsonl';

/**
 * Session sidecar folders that belong with a copied session. `mcp-tasks/` is deliberately absent: running
 * MCP tasks belong to the source account (§7.2).
 */
export const SESSION_SIDECAR_DIR_NAMES: readonly string[] = Object.freeze([
  'subagents',
  'tool-results',
]);

/**
 * "<uuid>.jsonl": the uuid part in any letter case, the extension exactly as Claude Code writes it. Rejects
 * `agent-*.jsonl`, `*.jsonl.superseded-<ts>`, `*.orphaned-<ts>-<suffix>.jsonl` and `*.jsonl.compact.tmp.*`.
 */
const TRANSCRIPT_FILE_NAME =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.jsonl$/;
/** Separators, the drive/alternate-stream colon and NUL can never be part of one folder name. */
const UNSAFE_FOLDER_NAME_CHARACTER = /[/\\:\0]/;

export function isTranscriptFileName(name: string): boolean {
  return typeof name === 'string' && TRANSCRIPT_FILE_NAME.test(name);
}

/** Session id carried by a transcript file name (letter case as on disk), if it is "<uuid>.jsonl". */
export function sessionIdOfTranscriptFileName(name: string): string | undefined {
  return isTranscriptFileName(name) ? name.slice(0, -TRANSCRIPT_EXTENSION.length) : undefined;
}

/** Session ids are UUIDs; anything else is refused before it becomes part of a path (AWM-VAL-001). */
export function requireSessionId(sessionId: string): string {
  if (typeof sessionId !== 'string' || !isUuid(sessionId)) {
    throw new AwmError('AWM-VAL-001', { details: { field: 'sessionId', reason: 'not-a-uuid' } });
  }
  return sessionId;
}

/**
 * A folder name under `projects/` must be exactly one plain path segment (Claude Code's names only use
 * [A-Za-z0-9_-]); "", ".", "..", separators, ":" and NUL are refused (AWM-VAL-001).
 */
export function requireProjectDirName(name: string): string {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    UNSAFE_FOLDER_NAME_CHARACTER.test(name)
  ) {
    throw new AwmError('AWM-VAL-001', {
      details: { field: 'projectDirName', reason: 'not-a-folder-name' },
    });
  }
  return name;
}
