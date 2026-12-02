/**
 * Pure registry transformations for accounts. They run inside RegistryStore.update (under the file lock,
 * possibly more than once on concurrent changes), so they never perform I/O. Returning the input document
 * unchanged means "nothing to write".
 */
import { AwmError } from '../../core/errors';
import type {
  AccountIdentity,
  AccountRecord,
  ConfigDirRef,
  VerificationRecord,
} from '../../domain/account';
import type { RegistryDocument } from '../../domain/registry';
import { isUuid } from '../../shared/clock';
import { identitiesEqual, newerVerification, withoutIdentity } from './verification';

export function unknownAccount(accountId: string): AwmError {
  return new AwmError('AWM-CFG-006', {
    details: { accountId: isUuid(accountId) ? accountId : 'invalid' },
  });
}

export function requireAccount(doc: RegistryDocument, accountId: string): AccountRecord {
  const record = doc.accounts.find((account) => account.id === accountId);
  if (record === undefined) throw unknownAccount(accountId);
  return record;
}

export function withoutKey<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const { [key]: _removed, ...rest } = value;
  return rest;
}

function replaceAccount(doc: RegistryDocument, next: AccountRecord): RegistryDocument {
  return {
    ...doc,
    accounts: doc.accounts.map((account) => (account.id === next.id ? next : account)),
  };
}

/** Applies `change` to one account (AWM-CFG-006 when it does not exist). */
export function updateAccount(
  doc: RegistryDocument,
  accountId: string,
  change: (record: AccountRecord) => AccountRecord,
): RegistryDocument {
  const current = requireAccount(doc, accountId);
  const next = change(current);
  return next === current ? doc : replaceAccount(doc, next);
}

/** Like updateAccount, but an account removed in the meantime leaves the document as it is. */
export function updateAccountIfPresent(
  doc: RegistryDocument,
  accountId: string,
  change: (record: AccountRecord) => AccountRecord,
): RegistryDocument {
  return doc.accounts.some((account) => account.id === accountId)
    ? updateAccount(doc, accountId, change)
    : doc;
}

export function appendAccount(doc: RegistryDocument, record: AccountRecord): RegistryDocument {
  return { ...doc, accounts: [...doc.accounts, record] };
}

/** Removes the account and an explicit default preference pointing at it; bindings are kept. */
export function removeAccount(doc: RegistryDocument, accountId: string): RegistryDocument {
  requireAccount(doc, accountId);
  const clearsDefault = doc.preferences.defaultAccountId === accountId;
  return {
    ...doc,
    accounts: doc.accounts.filter((account) => account.id !== accountId),
    preferences: clearsDefault ? withoutKey(doc.preferences, 'defaultAccountId') : doc.preferences,
  };
}

export function setDefaultAccount(
  doc: RegistryDocument,
  accountId: string | undefined,
): RegistryDocument {
  if (accountId === undefined) {
    return doc.preferences.defaultAccountId === undefined
      ? doc
      : { ...doc, preferences: withoutKey(doc.preferences, 'defaultAccountId') };
  }
  requireAccount(doc, accountId);
  if (doc.preferences.defaultAccountId === accountId) return doc;
  return { ...doc, preferences: { ...doc.preferences, defaultAccountId: accountId } };
}

export function bindingCount(doc: RegistryDocument, accountId: string): number {
  return doc.bindings.filter((binding) => binding.accountId === accountId).length;
}

/**
 * AWM-CFG-005 when an account already uses the folder: the default account exists only once; custom
 * folders compare by key (`keyOf(accountId, path)` must work without I/O: this runs inside a mutation).
 */
export function assertFolderAvailable(
  doc: RegistryDocument,
  configDir: ConfigDirRef,
  folderKey: string | undefined,
  keyOf: (accountId: string, path: string) => string,
): RegistryDocument {
  const existing = doc.accounts.find((account) =>
    configDir.kind === 'default'
      ? account.configDir.kind === 'default'
      : account.configDir.kind === 'custom' &&
        keyOf(account.id, account.configDir.path) === folderKey,
  );
  if (existing !== undefined) {
    throw new AwmError('AWM-CFG-005', {
      params: { label: existing.label },
      details: { reason: configDir.kind === 'default' ? 'default-account' : 'same-folder' },
    });
  }
  return doc;
}

export function renamed(record: AccountRecord, label: string, now: string): AccountRecord {
  return record.label === label ? record : { ...record, label, updatedAt: now };
}

export function recolored(
  record: AccountRecord,
  color: AccountRecord['color'],
  now: string,
): AccountRecord {
  if (record.color === color) return record;
  const base = { ...withoutKey(record, 'color'), updatedAt: now };
  return color === undefined ? base : { ...base, color };
}

/** Records a confirmed identity: persisted with consent, otherwise any persisted value is dropped. */
export function withConfirmedIdentity(
  record: AccountRecord,
  identity: AccountIdentity,
  now: string,
): AccountRecord {
  if (!record.rememberIdentity) {
    return record.expectedIdentity === undefined
      ? record
      : { ...withoutKey(record, 'expectedIdentity'), updatedAt: now };
  }
  if (identitiesEqual(record.expectedIdentity, identity)) return record;
  return { ...record, expectedIdentity: identity, updatedAt: now };
}

/**
 * Opt-in: persists the identity values this window holds in memory (the confirmed identity and the
 * latest verification), since the user now consents to remembering them.
 */
export function rememberingIdentity(
  record: AccountRecord,
  held: AccountIdentity | undefined,
  sessionVerification: VerificationRecord | undefined,
  now: string,
): AccountRecord {
  if (record.rememberIdentity) return record;
  const expectedIdentity = record.expectedIdentity ?? held;
  const lastVerification = newerVerification(sessionVerification, record.lastVerification);
  return {
    ...record,
    rememberIdentity: true,
    ...(expectedIdentity === undefined ? {} : { expectedIdentity }),
    ...(lastVerification === undefined ? {} : { lastVerification }),
    updatedAt: now,
  };
}

/** Opt-out: drops every persisted identity value immediately. */
export function forgettingIdentity(record: AccountRecord, now: string): AccountRecord {
  const storesIdentity =
    record.expectedIdentity !== undefined || record.lastVerification?.identity !== undefined;
  if (!record.rememberIdentity && !storesIdentity) return record;
  const base: AccountRecord = {
    ...withoutKey(record, 'expectedIdentity'),
    rememberIdentity: false,
  };
  return record.lastVerification === undefined
    ? { ...base, updatedAt: now }
    : { ...base, lastVerification: withoutIdentity(record.lastVerification), updatedAt: now };
}

/** Stores a verification result; identity values only when the user opted in. */
export function withVerification(
  record: AccountRecord,
  verification: VerificationRecord,
): AccountRecord {
  return {
    ...record,
    lastVerification: record.rememberIdentity ? verification : withoutIdentity(verification),
  };
}
