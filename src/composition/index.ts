/**
 * Composition root: builds the services of one extension host (window) and the glue the module
 * contracts require (CLI discovery inputs, account facts, canonical window folders, catalog refresh).
 * Only src/extension.ts uses it.
 */
export { AccountFacts, type AccountFactsDeps } from './account-facts';
export {
  createAppServices,
  DATA_ROOT_MODE,
  manifestVersion,
  retentionPolicyFor,
  type AppComposition,
  type CompositionContext,
  type CompositionDeps,
  type ExtensionMemento,
  type WindowEnvironmentCollection,
} from './create-services';
export {
  discoveryOptions,
  DiscoveryRuntime,
  type DiscoveryRuntimeDeps,
  type DiscoverySettings,
} from './discovery-runtime';
export { CatalogRefreshingImports } from './session-imports';
export { WindowFolders, type WindowFoldersDeps } from './window-folders';
