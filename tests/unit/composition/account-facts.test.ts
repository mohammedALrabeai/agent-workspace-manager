import { describe, expect, it } from 'vitest';

import { AccountFacts } from '../../../src/composition/account-facts';
import { Emitter } from '../../../src/core/events';
import { createLogger, MemoryLogSink } from '../../../src/core/logger';
import type { AccountIdentity, AccountRecord, ConfigDirRef } from '../../../src/domain/account';
import type { AccountView } from '../../../src/modules/accounts/types';

const T0 = '2026-12-02T12:00:00.000Z';

function view(
  id: string,
  configDir: ConfigDirRef,
  extra: Partial<AccountRecord> = {},
  identity?: AccountIdentity,
): AccountView {
  const record: AccountRecord = {
    id,
    label: `Account ${id}`,
    configDir,
    rememberIdentity: false,
    managedDirectory: false,
    createdAt: T0,
    updatedAt: T0,
    ...extra,
  };
  return {
    record,
    health: 'unknown',
    authState: 'unknown',
    configDirPath: configDir.kind === 'custom' ? configDir.path : '/home/user/.claude',
    directoryExists: true,
    isDefault: false,
    boundWorkspaceCount: 0,
    verifying: false,
    ...(identity === undefined ? {} : { identity }),
  };
}

class ScriptedAccounts {
  private readonly emitter = new Emitter<void>();
  readonly onDidChange = this.emitter.event;
  /** Each list() call takes the next answer (the last one repeats). */
  answers: Array<readonly AccountView[] | Error | Promise<readonly AccountView[]>> = [[]];
  calls = 0;

  list(): Promise<readonly AccountView[]> {
    const answer = this.answers[Math.min(this.calls, this.answers.length - 1)];
    this.calls++;
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(answer ?? []);
  }

  change(): void {
    this.emitter.fire();
  }
}

function harness() {
  const accounts = new ScriptedAccounts();
  const sink = new MemoryLogSink();
  const facts = new AccountFacts({ accounts, logger: createLogger(sink) });
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return { accounts, sink, facts, flush };
}

describe('AccountFacts', () => {
  it('knows nothing before the first refresh', () => {
    const { facts } = harness();
    expect(facts.colorOf({ kind: 'default' })).toBeUndefined();
    expect(facts.identitySecrets()).toEqual([]);
  });

  it('finds an account colour by the exact stored config-dir string', async () => {
    const { accounts, facts } = harness();
    accounts.answers = [
      [
        view(
          'a',
          { kind: 'custom', path: '/Users/alice/.claude-clients/work' },
          { color: 'green' },
        ),
        view('b', { kind: 'default' }, { color: 'purple' }),
        view('c', { kind: 'custom', path: '/Users/alice/other' }),
      ],
    ];
    await facts.refresh();
    expect(facts.colorOf({ kind: 'custom', path: '/Users/alice/.claude-clients/work' })).toBe(
      'green',
    );
    expect(facts.colorOf({ kind: 'default' })).toBe('purple');
    expect(facts.colorOf({ kind: 'custom', path: '/Users/alice/other' })).toBeUndefined();
    // Another spelling of the same folder is another config dir (ADR-0009).
    expect(facts.colorOf({ kind: 'custom', path: '/Users/alice/.claude-clients/work/' })).toBe(
      undefined,
    );
    expect(facts.colorOf({ kind: 'custom', path: '/Users/alice/unknown' })).toBeUndefined();
  });

  it('collects every identity value once, trimmed', async () => {
    const { accounts, facts } = harness();
    accounts.answers = [
      [
        view(
          'a',
          { kind: 'default' },
          {
            expectedIdentity: { email: 'ann@example.com', orgName: 'Acme Research' },
            lastVerification: {
              at: T0,
              outcome: 'authenticated',
              identity: { email: 'ann@example.com', orgId: 'org-1111' },
            },
          },
          { email: ' held@example.com ', orgName: '' },
        ),
        view('b', { kind: 'custom', path: '/x' }, {}, { orgName: 'Acme Research' }),
      ],
    ];
    await facts.refresh();
    expect([...facts.identitySecrets()].sort()).toEqual(
      ['Acme Research', 'ann@example.com', 'held@example.com', 'org-1111'].sort(),
    );
  });

  it('refreshes when the accounts change', async () => {
    const { accounts, facts, flush } = harness();
    accounts.answers = [[], [view('a', { kind: 'default' }, { color: 'cyan' })]];
    await facts.refresh();
    expect(facts.colorOf({ kind: 'default' })).toBeUndefined();
    accounts.change();
    await flush();
    expect(facts.colorOf({ kind: 'default' })).toBe('cyan');
  });

  it('lets the newest refresh win over an older one that finishes later', async () => {
    const { accounts, facts } = harness();
    let releaseOld: (views: readonly AccountView[]) => void = () => undefined;
    const old = new Promise<readonly AccountView[]>((resolve) => {
      releaseOld = resolve;
    });
    accounts.answers = [old, [view('a', { kind: 'default' }, { color: 'red' })]];
    const first = facts.refresh();
    await facts.refresh();
    releaseOld([view('a', { kind: 'default' }, { color: 'blue' })]);
    await first;
    expect(facts.colorOf({ kind: 'default' })).toBe('red');
  });

  it('keeps the last facts and logs when the accounts cannot be read', async () => {
    const { accounts, facts, sink } = harness();
    accounts.answers = [[view('a', { kind: 'default' }, { color: 'red' })], new Error('registry')];
    await facts.refresh();
    await expect(facts.refresh()).resolves.toBeUndefined();
    expect(facts.colorOf({ kind: 'default' })).toBe('red');
    expect(sink.lines.some((entry) => entry.level === 'warn')).toBe(true);
  });

  it('stops following the accounts once disposed', async () => {
    const { accounts, facts, flush } = harness();
    accounts.answers = [[view('a', { kind: 'default' }, { color: 'red' })]];
    facts.dispose();
    accounts.change();
    await flush();
    expect(accounts.calls).toBe(0);
    await facts.refresh();
    expect(facts.colorOf({ kind: 'default' })).toBeUndefined();
  });
});
