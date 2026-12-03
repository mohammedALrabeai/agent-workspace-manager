/** Types of vsix-verifier.mjs. */
import type { ScanIdentity, SecretRule } from './secret-rules.mjs';

export type VsixProblemKind =
  'archive' | 'unsafe-name' | 'not-allowed' | 'duplicate' | 'missing' | 'secret';

export interface VsixProblem {
  readonly kind: VsixProblemKind;
  /** Entry the problem belongs to (absent when the archive itself cannot be read). */
  readonly entry?: string;
  readonly message: string;
  /** 1-based line of a `secret` finding. */
  readonly line?: number;
  /** Rule id of a `secret` finding. */
  readonly rule?: string;
}

export interface VsixEntryInfo {
  readonly name: string;
  /** Uncompressed size in bytes. */
  readonly size: number;
  readonly compressedSize: number;
}

export interface VsixReport {
  readonly entries: readonly VsixEntryInfo[];
  /** Sum of the uncompressed sizes. */
  readonly totalSize: number;
  /** Empty when the archive may ship. */
  readonly problems: readonly VsixProblem[];
}

export interface VerifyVsixOptions {
  /** Replaces the default rule table. */
  readonly rules?: readonly SecretRule[];
  /** User whose name and home folder must not appear (default: the current user). */
  readonly identity?: ScanIdentity;
}

export const VSIX_ALLOWED_FILES: readonly string[];
export const VSIX_ALLOWED_FOLDERS: readonly string[];
export const VSIX_REQUIRED_FILES: readonly string[];
export function entryNameProblem(name: string): string | undefined;
export function isAllowedEntry(name: string): boolean;
export function verifyVsix(buffer: Buffer, options?: VerifyVsixOptions): VsixReport;
