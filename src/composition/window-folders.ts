/**
 * The folders of the workspace open in this window in canonical form (realpath + NFC, as Claude Code
 * records working directories), for services that read them synchronously: session import (cwd checks)
 * and resume (fallback working directory). Recomputed when folders are added or removed; until a
 * canonicalization finished, the folders are returned as VS Code reports them (absolute paths).
 */
import type { PathService } from '../adapters/platforms/types';
import type { WorkspacePort } from '../adapters/vscode/ports';
import type { Disposable } from '../core/events';
import { resolvePath } from '../modules/sessions';

export interface WindowFoldersDeps {
  readonly workspace: Pick<WorkspacePort, 'describe' | 'onDidChange'>;
  readonly paths: PathService;
}

export class WindowFolders implements Disposable {
  private readonly subscription: Disposable;
  private reported: readonly string[];
  private canonical: readonly string[] | undefined;
  private generation = 0;
  private disposed = false;

  constructor(private readonly deps: WindowFoldersDeps) {
    this.reported = deps.workspace.describe().folders;
    this.subscription = deps.workspace.onDidChange((descriptor) => {
      this.reported = descriptor.folders;
      this.canonical = undefined;
      void this.refresh();
    });
  }

  /** Canonical folders when known, otherwise the folders as reported. */
  current(): readonly string[] {
    return this.canonical ?? this.reported;
  }

  /** Canonicalizes the current folders; a newer refresh wins. Never rejects. */
  async refresh(): Promise<void> {
    const generation = ++this.generation;
    const folders = this.reported;
    const canonical = await Promise.all(
      folders.map((folder) => resolvePath(this.deps.paths, folder)),
    );
    if (!this.disposed && generation === this.generation) this.canonical = canonical;
  }

  dispose(): void {
    this.disposed = true;
    this.subscription.dispose();
  }
}
