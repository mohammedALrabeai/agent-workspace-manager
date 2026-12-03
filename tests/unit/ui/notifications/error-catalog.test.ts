import { describe, expect, it } from 'vitest';
import {
  ERROR_DEFINITIONS,
  type ErrorCode,
  type RecoveryAction,
} from '../../../../src/core/errors';
import { ERROR_TEXTS, RECOVERY_LABELS, errorMessages } from '../../../../src/ui/messages/errors';

const CODES = Object.keys(ERROR_DEFINITIONS) as ErrorCode[];
const RECOVERY_ACTIONS: readonly RecoveryAction[] = [
  'verifyAccount',
  'loginAccount',
  'reconnectAccount',
  'chooseAccount',
  'openSettings',
  'installClaude',
  'runDiagnostics',
  'recoverOperations',
  'restoreBackup',
  'reloadWindow',
  'trustWorkspace',
  'relinkWorkspace',
  'showLogs',
];

describe('error message catalog', () => {
  it('has exactly one entry for every error code', () => {
    expect(Object.keys(ERROR_TEXTS).sort()).toEqual([...CODES].sort());
  });

  it.each(CODES)(
    '%s has a message, a likely cause and a resolution as complete sentences',
    (code) => {
      const text = ERROR_TEXTS[code];
      for (const part of [text.message(), text.cause(), text.resolution()]) {
        expect(part.length).toBeGreaterThan(10);
        expect(part).toMatch(/^[A-Z"]/);
        expect(part).toMatch(/[.]$/);
        expect(part).not.toMatch(/\{\d+\}/);
      }
      expect(text.cause()).not.toBe(text.message());
      expect(text.resolution()).not.toBe(text.cause());
    },
  );

  it('builds the notification text from message, cause, resolution and code', () => {
    const text = errorMessages.notification('AWM-CFG-001');
    expect(text).toBe(
      'The account folder is missing. Likely cause: The folder was moved, renamed or deleted outside Agent Workspace Manager. What to do: Put the folder back, or remove the account and import the folder from its new location. (AWM-CFG-001)',
    );
  });

  it('labels every recovery action with a verb', () => {
    expect(Object.keys(RECOVERY_LABELS).sort()).toEqual([...RECOVERY_ACTIONS].sort());
    for (const action of RECOVERY_ACTIONS)
      expect(RECOVERY_LABELS[action]()).toMatch(/^[A-Z][a-z]+ /);
  });

  it('labels every recovery action used by an error definition', () => {
    const used = new Set(
      CODES.map((code) => (ERROR_DEFINITIONS[code] as { recovery?: RecoveryAction }).recovery),
    );
    used.delete(undefined);
    for (const action of used)
      expect(RECOVERY_LABELS[action as RecoveryAction]).toBeTypeOf('function');
  });
});
