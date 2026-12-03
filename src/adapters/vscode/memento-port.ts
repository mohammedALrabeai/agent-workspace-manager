/**
 * MementoPort over a VS Code Memento (`ExtensionContext.globalState` per profile, or `workspaceState`).
 * Keys are never registered for Settings Sync (`setKeysForSync` is not called), so nothing stored here
 * leaves the machine (VSCODE_API_CAPABILITIES.md §11). Values must be JSON-serializable; a failed write
 * becomes AWM-INT-001 with the cause kept for logs.
 */
import type * as vscode from 'vscode';
import { AwmError } from '../../core/errors';
import type { MementoPort } from './ports';

export class VscodeMementoPort implements MementoPort {
  constructor(private readonly memento: vscode.Memento) {}

  get<T>(key: string): T | undefined {
    return this.memento.get<T>(key);
  }

  /** Stores a value; `undefined` removes the key. */
  async update(key: string, value: unknown): Promise<void> {
    try {
      await this.memento.update(key, value);
    } catch (error) {
      throw new AwmError('AWM-INT-001', {
        cause: error,
        details: { reason: 'state-write-failed' },
      });
    }
  }
}
