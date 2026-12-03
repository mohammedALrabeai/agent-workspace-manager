import { describe, expect, it, vi } from 'vitest';

import { CatalogRefreshingImports } from '../../../src/composition/session-imports';
import { AwmError } from '../../../src/core/errors';
import type { SessionSummary } from '../../../src/domain/session';
import type {
  ImportResult,
  SessionImportPlan,
  SessionImportService,
} from '../../../src/modules/sessions/types';

const SESSION = { sessionId: '7f1b0c7e-1111-4222-8333-444455556666' } as unknown as SessionSummary;
const PLAN = { method: 'copy', session: SESSION, blockers: [] } as unknown as SessionImportPlan;
const RESULT: ImportResult = { method: 'copy', provenanceId: 'provenance-1' };

function harness(execute: SessionImportService['execute']) {
  const inner: SessionImportService = {
    plan: vi.fn(async () => PLAN),
    execute: vi.fn(execute),
  };
  const catalog = { invalidate: vi.fn() };
  return { inner, catalog, imports: new CatalogRefreshingImports(inner, catalog) };
}

describe('CatalogRefreshingImports', () => {
  it('plans through the import service without touching the catalog', async () => {
    const h = harness(async () => RESULT);
    await expect(h.imports.plan(SESSION, 'target-account', 'fork')).resolves.toBe(PLAN);
    expect(h.inner.plan).toHaveBeenCalledWith(SESSION, 'target-account', 'fork');
    expect(h.catalog.invalidate).not.toHaveBeenCalled();
  });

  it('invalidates the catalog after an import', async () => {
    const h = harness(async () => RESULT);
    await expect(h.imports.execute(PLAN)).resolves.toBe(RESULT);
    expect(h.inner.execute).toHaveBeenCalledWith(PLAN);
    expect(h.catalog.invalidate).toHaveBeenCalledTimes(1);
  });

  it('invalidates the catalog after a failed import and rethrows its error', async () => {
    const failure = new AwmError('AWM-TX-002');
    const h = harness(async () => {
      throw failure;
    });
    await expect(h.imports.execute(PLAN)).rejects.toBe(failure);
    expect(h.catalog.invalidate).toHaveBeenCalledTimes(1);
  });
});
