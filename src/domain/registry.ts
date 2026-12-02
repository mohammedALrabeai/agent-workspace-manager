/**
 * Local registry document (schema v1). Stored as JSON in the extension data root (shared by all VS Code
 * windows and profiles on the machine) with atomic writes, a file lock and an optimistic `revision`.
 * It never contains secrets; identity fields are present only when the user opted in per account.
 */
import type { AccountRecord } from './account';
import type { ImportRecord, ShareGrantRecord } from './history';
import type { WorkspaceBindingRecord } from './workspace';

export const REGISTRY_SCHEMA_VERSION = 1 as const;

export interface RegistryPreferences {
  /** Account used for new/unbound windows when the user chose one explicitly (never implicit). */
  readonly defaultAccountId?: string;
  /** Onboarding completion marker (ISO timestamp). */
  readonly onboardingCompletedAt?: string;
}

export interface RegistryDocument {
  readonly schemaVersion: typeof REGISTRY_SCHEMA_VERSION;
  /** Incremented on every write; writers must re-read and retry on mismatch. */
  readonly revision: number;
  readonly updatedAt: string;
  readonly accounts: readonly AccountRecord[];
  readonly bindings: readonly WorkspaceBindingRecord[];
  readonly shareGrants: readonly ShareGrantRecord[];
  /** Provenance of explicit cross-account imports (newest last, capped at MAX_IMPORT_RECORDS). */
  readonly importRecords: readonly ImportRecord[];
  readonly preferences: RegistryPreferences;
}

export function emptyRegistry(nowIso: string): RegistryDocument {
  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    revision: 0,
    updatedAt: nowIso,
    accounts: [],
    bindings: [],
    shareGrants: [],
    importRecords: [],
    preferences: {},
  };
}

/** A pure transformation applied under the registry lock (may be retried on concurrent change). */
export type RegistryMutation = (current: RegistryDocument) => RegistryDocument;
