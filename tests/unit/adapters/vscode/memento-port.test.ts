import { describe, expect, it, vi } from 'vitest';
import { VscodeMementoPort } from '../../../../src/adapters/vscode/memento-port';
import { createFakeExtensionContext } from '../../../support/vscode-fake';
import { rejectedAwmError } from './support';

function profileState() {
  const memento = createFakeExtensionContext('/fake/storage').globalState;
  return { memento, port: new VscodeMementoPort(memento) };
}

describe('VscodeMementoPort', () => {
  it('reads and writes values, and removes them with undefined', async () => {
    const { port } = profileState();
    expect(port.get('panel.baseline')).toBeUndefined();
    await port.update('panel.baseline', { backupId: 'b-1' });
    expect(port.get<{ backupId: string }>('panel.baseline')).toEqual({ backupId: 'b-1' });
    await port.update('panel.baseline', undefined);
    expect(port.get('panel.baseline')).toBeUndefined();
  });

  it('never registers keys for Settings Sync', async () => {
    const { memento, port } = profileState();
    const sync = vi.spyOn(memento, 'setKeysForSync');
    await port.update('panel.baseline', 'x');
    port.get('panel.baseline');
    expect(sync).not.toHaveBeenCalled();
  });

  it('reports a failed write as AWM-INT-001 with the cause kept for logs', async () => {
    const { memento, port } = profileState();
    vi.spyOn(memento, 'update').mockRejectedValue(new TypeError('not serializable'));
    const error = await rejectedAwmError(port.update('k', 1));
    expect(error.code).toBe('AWM-INT-001');
    expect(error.details).toEqual({ reason: 'state-write-failed' });
    expect(error.cause).toBeInstanceOf(TypeError);
  });
});
