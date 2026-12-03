import { describe, expect, it } from 'vitest';

import type { PathService } from '../../../src/adapters/platforms/types';
import { WindowFolders } from '../../../src/composition/window-folders';
import { FakeWorkspacePort } from '../../support/fakes';

/** Canonical forms by path; unknown paths fail to canonicalize; `hold` delays one path. */
class ScriptedPaths {
  readonly canonical = new Map<string, string>();
  readonly held = new Map<string, (value: string) => void>();
  hold: string | undefined;

  readonly service = {
    canonicalize: (path: string): Promise<string> => {
      if (this.hold === path) {
        return new Promise((resolve) => this.held.set(path, resolve));
      }
      const known = this.canonical.get(path);
      return known === undefined
        ? Promise.reject(new Error('no such folder'))
        : Promise.resolve(known);
    },
  } as unknown as PathService;
}

function harness(folders: string[]) {
  const workspace = new FakeWorkspacePort({ kind: 'folder', folders });
  const paths = new ScriptedPaths();
  const windowFolders = new WindowFolders({ workspace, paths: paths.service });
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return { workspace, paths, windowFolders, flush };
}

describe('WindowFolders', () => {
  it('reports the folders as VS Code gives them until they were canonicalized', async () => {
    const h = harness(['/Users/alice/link-to-project']);
    h.paths.canonical.set('/Users/alice/link-to-project', '/Volumes/Data/project');
    expect(h.windowFolders.current()).toEqual(['/Users/alice/link-to-project']);
    await h.windowFolders.refresh();
    expect(h.windowFolders.current()).toEqual(['/Volumes/Data/project']);
  });

  it('keeps the NFC spelling of a folder that cannot be resolved', async () => {
    const decomposed = '/Users/alice/cafe\u0301';
    const h = harness([decomposed]);
    await h.windowFolders.refresh();
    expect(h.windowFolders.current()).toEqual(['/Users/alice/caf\u00e9']);
  });

  it('follows added and removed folders', async () => {
    const h = harness(['/work/a']);
    h.paths.canonical.set('/work/a', '/real/a');
    h.paths.canonical.set('/work/b', '/real/b');
    await h.windowFolders.refresh();
    h.workspace.change({ kind: 'untitled-multi-root', folders: ['/work/a', '/work/b'] });
    // At once: the reported folders, never the canonical folders of the previous set.
    expect(h.windowFolders.current()).toEqual(['/work/a', '/work/b']);
    await h.flush();
    expect(h.windowFolders.current()).toEqual(['/real/a', '/real/b']);
  });

  it('never lets an older canonicalization replace a newer one', async () => {
    const h = harness(['/work/slow']);
    h.paths.hold = '/work/slow';
    h.paths.canonical.set('/work/fast', '/real/fast');
    const slow = h.windowFolders.refresh();
    h.workspace.change({ folders: ['/work/fast'] });
    await h.flush();
    expect(h.windowFolders.current()).toEqual(['/real/fast']);
    h.paths.held.get('/work/slow')?.('/real/slow');
    await slow;
    expect(h.windowFolders.current()).toEqual(['/real/fast']);
  });

  it('stops following the workspace once disposed', async () => {
    const h = harness(['/work/a']);
    h.paths.canonical.set('/work/a', '/real/a');
    h.windowFolders.dispose();
    h.workspace.change({ folders: ['/work/b'] });
    await h.windowFolders.refresh();
    expect(h.windowFolders.current()).toEqual(['/work/a']);
  });
});
