// End-to-end tests in a real VS Code extension host (@vscode/test-cli; `npm run test:e2e`).
//
// Two configurations: `stable` (the current release) and `minimum` (the floor of `engines.vscode`).
// Each gets its own isolated root under the system temp folder - home, workspace, user data,
// extensions, CLAUDE_CONFIG_DIR - and the fake Claude Code CLI (scripts/e2e/prepare.mjs). Nothing of
// the developer's Claude Code or VS Code data is visible to the instance, and the official Claude Code
// extension is never installed into it.
//
//   npm run test:e2e                      build, then run both configurations
//   npm run test:e2e -- --label minimum   build, then run one configuration
import { defineConfig } from '@vscode/test-cli';
import { prepareE2eRoot } from './scripts/e2e/prepare.mjs';

const CONFIGURATIONS = [
  { label: 'stable', version: 'stable' },
  { label: 'minimum', version: '1.94.0' },
];

export default defineConfig(
  CONFIGURATIONS.map(({ label, version }) => {
    const isolated = prepareE2eRoot(label);
    return {
      label,
      version,
      files: 'out/e2e/**/*.test.js',
      workspaceFolder: isolated.workspace,
      launchArgs: isolated.launchArgs,
      env: isolated.env,
      mocha: { ui: 'bdd', timeout: 120000 },
    };
  }),
);
