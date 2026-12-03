/**
 * The identifiers the code uses for itself must be spelled exactly like the manifest. VS Code compares
 * extension ids without regard to case in most places, but a walkthrough is opened by an id that is
 * built from the publisher and the name AS WRITTEN in package.json: a different capital letter there
 * silently opens nothing.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { EXTENSION_ID, WALKTHROUGH } from '../../../src/shared/ids';

interface Manifest {
  readonly publisher: string;
  readonly name: string;
  readonly contributes: { readonly walkthroughs: ReadonlyArray<{ readonly id: string }> };
}

const manifest = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
) as Manifest;

describe('identity of the extension', () => {
  it('uses the publisher and name of the manifest, letter for letter', () => {
    expect(EXTENSION_ID).toBe(`${manifest.publisher}.${manifest.name}`);
  });

  it('opens a walkthrough that the manifest contributes', () => {
    const [extensionId, walkthroughId] = WALKTHROUGH.split('#');
    expect(extensionId).toBe(EXTENSION_ID);
    expect(manifest.contributes.walkthroughs.map((walkthrough) => walkthrough.id)).toContain(
      walkthroughId,
    );
  });
});
