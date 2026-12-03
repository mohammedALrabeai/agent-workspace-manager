/** Types of secret-rules.mjs (the scripts are plain JavaScript; tests import them from TypeScript). */

export interface SecretRule {
  readonly id: string;
  readonly re: RegExp;
}

export interface ScanIdentity {
  /** User name that must not appear in paths (default: the current user). */
  readonly username?: string;
  /** Home folder that must not appear (default: the current user's). */
  readonly homeDir?: string;
}

export interface ScanFinding {
  /** 1-based line number. */
  readonly line: number;
  /** Id of the rule that matched. */
  readonly rule: string;
}

export interface ScanOptions {
  /** Skip lines that contain ALLOW_MARKER (default true). */
  readonly honorAllowMarker?: boolean;
}

export const ALLOW_MARKER: string;
export const BINARY_FILE_PATTERN: RegExp;
export function createSecretRules(identity?: ScanIdentity): SecretRule[];
export function scanText(
  text: string,
  rules: readonly SecretRule[],
  options?: ScanOptions,
): ScanFinding[];
