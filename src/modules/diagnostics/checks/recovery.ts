/**
 * Recovery checks (FR-BAK-03; ADR-0004): transactions that were interrupted (planned, running or rolling
 * back, with a dead owner process) and need the user's decision. Recovery is offered, never automatic.
 */
import { outcome, type CheckDefinition } from '../context';

const incompleteTransactions: CheckDefinition = {
  id: 'recovery.incomplete-transactions',
  category: 'recovery',
  async run(context) {
    const journals = await context.deps.transactions.findIncomplete();
    if (journals.length === 0) return [outcome('ok', { count: 0 })];
    return journals.map((journal) =>
      outcome(
        'warning',
        {
          journalId: journal.id,
          operation: journal.operation,
          status: journal.status,
          createdAt: journal.createdAt,
          stepsDone: journal.steps.filter((step) => step.status === 'done').length,
          steps: journal.steps.length,
        },
        { errorCode: 'AWM-TX-001' },
      ),
    );
  },
};

export const RECOVERY_CHECKS: readonly CheckDefinition[] = [incompleteTransactions];
