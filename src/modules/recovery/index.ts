/**
 * Recovery module: data-driven transaction journals, the built-in step handlers and the quarantine
 * (ADR-0004). Undo never deletes user data; it moves things into <dataRoot>/quarantine.
 */
export type * from './types';
export { STEP_ACTIONS, leftResidue, withResidue } from './types';
export {
  TEMP_NAME_SUFFIX,
  isTemporarySiblingOf,
  temporarySiblingOf,
  treeDigest,
  type TreeDigestOptions,
} from './copy-identity';
export {
  DEFAULT_JOURNAL_STALE_MS,
  JournalTransactionManager,
  type JournalTransactionManagerDeps,
  type ValidatingStepHandler,
} from './transaction-manager';
export {
  ROLLBACK_QUARANTINE_LABEL,
  STEP_QUARANTINE_LABEL,
  createBuiltInStepHandlers,
  type StepHandlerDeps,
} from './step-handlers';
export {
  Quarantine,
  foldsCase,
  isSameOrInside,
  pathKey,
  requireAbsolutePath,
  requireSafeName,
  samePath,
  segmentsBelow,
  type MoveBackOutcome,
  type QuarantineDeps,
  type QuarantineEntry,
} from './quarantine';
