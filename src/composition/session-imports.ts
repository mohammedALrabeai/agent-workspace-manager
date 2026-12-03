/**
 * SessionImportService as the UI sees it: the module's service, followed by SessionCatalog.invalidate()
 * after every import attempt. A copy import adds (or, when rolled back, quarantines) files in the
 * target account, and a fork starts a new conversation there, so cached listings must be re-read.
 */
import type { SessionSummary } from '../domain/session';
import type {
  ImportMethod,
  ImportResult,
  SessionCatalog,
  SessionImportPlan,
  SessionImportService,
} from '../modules/sessions/types';

export class CatalogRefreshingImports implements SessionImportService {
  constructor(
    private readonly imports: SessionImportService,
    private readonly catalog: Pick<SessionCatalog, 'invalidate'>,
  ) {}

  plan(
    session: SessionSummary,
    targetAccountId: string,
    method: ImportMethod,
  ): Promise<SessionImportPlan> {
    return this.imports.plan(session, targetAccountId, method);
  }

  async execute(plan: SessionImportPlan): Promise<ImportResult> {
    try {
      return await this.imports.execute(plan);
    } finally {
      this.catalog.invalidate();
    }
  }
}
