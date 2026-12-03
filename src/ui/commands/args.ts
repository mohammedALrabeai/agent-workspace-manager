/**
 * Validation of command arguments. Commands are invoked from tree items (nodes carrying ids only), from
 * command links and by other extensions, so every argument is untrusted: nodes are checked with the
 * guards of ../views/nodes, structured automation arguments must match their documented shape EXACTLY
 * (plain object, known keys, valid values). Anything else is ignored and the interactive flow runs.
 * Arguments only ever carry ids and user choices; handlers re-resolve ids through the services and never
 * use paths from arguments except the folder an import was explicitly asked for (validated and confirmed).
 */
import type { LoginMethod } from '../../adapters/claude/types';
import type { AccountColor } from '../../domain/account';
import {
  isAccountColor,
  validateAbsolutePath,
  validateLabel,
} from '../../modules/security/validators';
import { isUuid } from '../../shared/clock';
import { SETTINGS } from '../../shared/ids';
import { isAccountNode, isBindingNode, isSessionNode, type SessionNode } from '../views/nodes';

type ArgRecord = Readonly<Record<string, unknown>>;

const LOGIN_METHODS: readonly LoginMethod[] = ['claudeai', 'console', 'sso'];

/** Plain objects only (no arrays, class instances or exotic prototypes). */
function plainObject(value: unknown): ArgRecord | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? (value as ArgRecord) : undefined;
}

/** The record when it has only allowed keys and every required key. */
function shaped(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[] = [],
): ArgRecord | undefined {
  const record = plainObject(value);
  if (record === undefined) return undefined;
  const keys = Object.keys(record);
  if (!keys.every((key) => allowed.includes(key))) return undefined;
  return required.every((key) => key in record) ? record : undefined;
}

function isLoginMethod(value: unknown): value is LoginMethod {
  return typeof value === 'string' && (LOGIN_METHODS as readonly string[]).includes(value);
}

function optionalBoolean(
  record: ArgRecord,
  key: string,
): { readonly ok: boolean; readonly value?: boolean } {
  const value = record[key];
  if (value === undefined) return { ok: true };
  return typeof value === 'boolean' ? { ok: true, value } : { ok: false };
}

function optionalColor(record: ArgRecord): { readonly ok: boolean; readonly value?: AccountColor } {
  const value = record.color;
  if (value === undefined) return { ok: true };
  return isAccountColor(value) ? { ok: true, value } : { ok: false };
}

/** Normalized label, or undefined when absent or invalid. */
function labelOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return validateLabel(value);
  } catch {
    return undefined;
  }
}

/** Account id of an account node or of `{ accountId }`. */
export function accountIdArg(arg: unknown): string | undefined {
  if (isAccountNode(arg)) return arg.accountId;
  const record = shaped(arg, ['accountId'], ['accountId']);
  const id = record?.accountId;
  return typeof id === 'string' && isUuid(id) ? id : undefined;
}

export interface SignInArgs {
  readonly accountId: string;
  readonly method?: LoginMethod;
}

/** An account node, or `{ accountId, method? }`. */
export function signInArgs(arg: unknown): SignInArgs | undefined {
  if (isAccountNode(arg)) return { accountId: arg.accountId };
  const record = shaped(arg, ['accountId', 'method'], ['accountId']);
  if (record === undefined) return undefined;
  const { accountId, method } = record;
  if (typeof accountId !== 'string' || !isUuid(accountId)) return undefined;
  if (method === undefined) return { accountId };
  return isLoginMethod(method) ? { accountId, method } : undefined;
}

export interface AddAccountArgs {
  readonly label: string;
  readonly color?: AccountColor;
  /** `false` skips the identity question (nothing is stored); `true` still asks for consent. */
  readonly rememberIdentity?: boolean;
  /** `true` starts the sign-in right away, `false` skips the offer. */
  readonly signIn?: boolean;
  readonly method?: LoginMethod;
}

/** `{ label, color?, rememberIdentity?, signIn?, method? }`. */
export function addAccountArgs(arg: unknown): AddAccountArgs | undefined {
  const record = shaped(arg, ['label', 'color', 'rememberIdentity', 'signIn', 'method'], ['label']);
  if (record === undefined) return undefined;
  const label = labelOf(record.label);
  const color = optionalColor(record);
  const remember = optionalBoolean(record, 'rememberIdentity');
  const signIn = optionalBoolean(record, 'signIn');
  const method = record.method;
  if (label === undefined || !color.ok || !remember.ok || !signIn.ok) return undefined;
  if (method !== undefined && !isLoginMethod(method)) return undefined;
  return {
    label,
    ...(color.value === undefined ? {} : { color: color.value }),
    ...(remember.value === undefined ? {} : { rememberIdentity: remember.value }),
    ...(signIn.value === undefined ? {} : { signIn: signIn.value }),
    ...(method === undefined ? {} : { method }),
  };
}

export type ImportSource =
  { readonly kind: 'default' } | { readonly kind: 'path'; readonly path: string };

export interface ImportAccountArgs {
  readonly source: ImportSource;
  readonly label?: string;
  readonly color?: AccountColor;
  readonly rememberIdentity?: boolean;
}

function importSourceOf(record: ArgRecord, platform: NodeJS.Platform): ImportSource | undefined {
  const hasDefault = record.default !== undefined;
  const hasPath = record.path !== undefined;
  if (hasDefault === hasPath) return undefined;
  if (hasDefault) return record.default === true ? { kind: 'default' } : undefined;
  if (typeof record.path !== 'string') return undefined;
  try {
    return { kind: 'path', path: validateAbsolutePath(record.path, platform) };
  } catch {
    return undefined;
  }
}

/**
 * `{ default: true }` or `{ path }`, each with optional `label`, `color` and `rememberIdentity`. The path
 * must be absolute under the rules of `platform` (the services' platform; default: the host).
 */
export function importAccountArgs(
  arg: unknown,
  platform: NodeJS.Platform = process.platform,
): ImportAccountArgs | undefined {
  const record = shaped(arg, ['default', 'path', 'label', 'color', 'rememberIdentity']);
  if (record === undefined) return undefined;
  const source = importSourceOf(record, platform);
  const label = record.label === undefined ? undefined : labelOf(record.label);
  const color = optionalColor(record);
  const remember = optionalBoolean(record, 'rememberIdentity');
  if (source === undefined || !color.ok || !remember.ok) return undefined;
  if (record.label !== undefined && label === undefined) return undefined;
  return {
    source,
    ...(label === undefined ? {} : { label }),
    ...(color.value === undefined ? {} : { color: color.value }),
    ...(remember.value === undefined ? {} : { rememberIdentity: remember.value }),
  };
}

/** A session node (ids only). */
export function sessionArg(arg: unknown): SessionNode | undefined {
  return isSessionNode(arg)
    ? { kind: 'session', accountId: arg.accountId, sessionId: arg.sessionId }
    : undefined;
}

/** Binding id of a binding node. */
export function bindingIdArg(arg: unknown): string | undefined {
  return isBindingNode(arg) ? arg.bindingId : undefined;
}

export type SettingKey = (typeof SETTINGS)[keyof typeof SETTINGS];

/** `{ setting }` naming one of this extension's settings (relative key). */
export function settingArg(arg: unknown): SettingKey | undefined {
  const record = shaped(arg, ['setting'], ['setting']);
  const setting = record?.setting;
  return (Object.values(SETTINGS) as readonly unknown[]).includes(setting)
    ? (setting as SettingKey)
    : undefined;
}
