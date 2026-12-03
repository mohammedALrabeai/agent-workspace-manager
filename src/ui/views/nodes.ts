/**
 * Tree elements shared by views (which create them) and commands (which receive them as the first
 * argument of context-menu/inline actions).
 *
 * SECURITY: commands can also be invoked by other extensions or command links with forged arguments.
 * Nodes therefore carry IDS ONLY — never paths, specs or other data that would be trusted. Every command
 * validates the node shape with the guards below and re-resolves the ids through the services
 * (registry, session catalog) before acting.
 */
import { isUuid } from '../../shared/clock';

export type ToolId =
  | 'history-policy'
  | 'retention'
  | 'backups'
  | 'restore-settings'
  | 'recovery'
  | 'account-preferences'
  | 'platform-settings'
  | 'language'
  | 'advanced'
  | 'about';

export type DiagnosticCategoryId =
  | 'installation'
  | 'compatibility'
  | 'environment'
  | 'accounts'
  | 'settings'
  | 'workspace'
  | 'history'
  | 'backups'
  | 'recovery';

export interface AccountNode {
  readonly kind: 'account';
  readonly accountId: string;
}

export interface BindingGroupNode {
  readonly kind: 'binding-group';
  readonly group: 'current' | 'all';
}

export interface BindingNode {
  readonly kind: 'binding';
  readonly bindingId: string;
}

export interface SessionGroupNode {
  readonly kind: 'session-group';
  readonly accountId: string;
}

export interface SessionNode {
  readonly kind: 'session';
  /** Account whose config folder contains the transcript. */
  readonly accountId: string;
  readonly sessionId: string;
}

export interface ToolNode {
  readonly kind: 'tool';
  readonly toolId: ToolId;
}

export interface DiagnosticCategoryNode {
  readonly kind: 'diagnostic-category';
  readonly category: DiagnosticCategoryId;
}

export interface DiagnosticCheckNode {
  readonly kind: 'diagnostic-check';
  /** Stable check id (e.g. "cli.version-support") + index within the last report. */
  readonly checkId: string;
  readonly index: number;
}

/** Informational leaf (empty states, hints) without actions. */
export interface MessageNode {
  readonly kind: 'message';
  readonly messageId: string;
}

export type TreeNode =
  | AccountNode
  | BindingGroupNode
  | BindingNode
  | SessionGroupNode
  | SessionNode
  | ToolNode
  | DiagnosticCategoryNode
  | DiagnosticCheckNode
  | MessageNode;

function hasKind(value: unknown, kind: string): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === kind;
}

export function isAccountNode(value: unknown): value is AccountNode {
  return (
    hasKind(value, 'account') && typeof value.accountId === 'string' && isUuid(value.accountId)
  );
}

export function isBindingNode(value: unknown): value is BindingNode {
  return (
    hasKind(value, 'binding') && typeof value.bindingId === 'string' && isUuid(value.bindingId)
  );
}

export function isSessionNode(value: unknown): value is SessionNode {
  return (
    hasKind(value, 'session') &&
    typeof value.accountId === 'string' &&
    isUuid(value.accountId) &&
    typeof value.sessionId === 'string' &&
    isUuid(value.sessionId)
  );
}

export function isToolNode(value: unknown): value is ToolNode {
  return hasKind(value, 'tool') && typeof value.toolId === 'string';
}
