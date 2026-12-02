/**
 * Derivation of display-ready account views (never persisted).
 */
import {
  healthFromVerification,
  type AccountHealth,
  type AccountRecord,
  type ConfigDirRef,
  type VerificationRecord,
} from '../../domain/account';
import type { RegistryDocument } from '../../domain/registry';
import type { AccountAuthState } from '../../domain/state-machines';
import type { DirectoryProbe } from './account-folders';
import { bindingCount } from './registry-records';
import type { AccountView } from './types';

/**
 * Health shown for an account: a running verification first, then what a cheap `stat` of a custom
 * folder reveals, then the latest verification. The default account's folder may legitimately be
 * missing (Claude Code creates it on first use), so it is not stat-checked for health.
 */
export function deriveHealth(
  configDir: ConfigDirRef,
  folder: DirectoryProbe,
  verifying: boolean,
  latest: VerificationRecord | undefined,
): AccountHealth {
  if (verifying) return 'verifying';
  if (configDir.kind === 'custom') {
    switch (folder.kind) {
      case 'missing':
        return 'missing-directory';
      case 'not-directory':
        return 'invalid-configuration';
      case 'inaccessible':
        return 'error';
      case 'directory':
        break;
    }
  }
  return healthFromVerification(latest);
}

export interface AccountViewFacts {
  readonly record: AccountRecord;
  readonly doc: RegistryDocument;
  readonly configDirPath: string;
  readonly folder: DirectoryProbe;
  readonly verifying: boolean;
  readonly authState: AccountAuthState;
  /** Newest verification known to this window (identity included when it is held in memory). */
  readonly latest: VerificationRecord | undefined;
}

export function buildAccountView(facts: AccountViewFacts): AccountView {
  const { record, doc, latest } = facts;
  return {
    record,
    health: deriveHealth(record.configDir, facts.folder, facts.verifying, latest),
    authState: facts.authState,
    configDirPath: facts.configDirPath,
    directoryExists: facts.folder.kind === 'directory',
    isDefault: doc.preferences.defaultAccountId === record.id,
    boundWorkspaceCount: bindingCount(doc, record.id),
    ...(latest?.identity === undefined ? {} : { identity: latest.identity }),
    ...(latest === undefined ? {} : { lastVerification: latest }),
    verifying: facts.verifying,
  };
}
