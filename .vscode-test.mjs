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
//   npm run test:e2e:vsix -- <file.vsix>  build the tests, then run them against a package's content
import { defineConfig } from '@vscode/test-cli';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { PACKAGED_VSIX_VARIABLE, prepareE2eRoot, unpackVsix } from './scripts/e2e/prepare.mjs';

const CONFIGURATIONS = [
  { label: 'stable', version: 'stable' },
  { label: 'minimum', version: '1.94.0' },
];

// `npm run test:e2e:vsix -- <file.vsix>`: the same tests against the unpacked CONTENT of a package.
const packagedVsix = process.env[PACKAGED_VSIX_VARIABLE];
if (packagedVsix) {
  CONFIGURATIONS.push({ label: 'packaged', version: 'stable', vsix: path.resolve(packagedVsix) });
}

/** The compiled test files of a folder outside the repository, by name (patterns are repository-relative). */
function compiledTestsIn(directory) {
  return readdirSync(directory, { recursive: true })
    .filter((name) => name.endsWith('.test.js'))
    .map((name) => path.join(directory, name));
}

export default defineConfig(
  CONFIGURATIONS.map(({ label, version, vsix }) => {
    const isolated = prepareE2eRoot(label);
    const packaged = vsix ? unpackVsix(vsix, isolated.root) : undefined;
    return {
      label,
      version,
      ...(packaged ? { extensionDevelopmentPath: packaged } : {}),
      files: packaged ? compiledTestsIn(path.join(packaged, 'out', 'e2e')) : 'out/e2e/**/*.test.js',
      workspaceFolder: isolated.workspace,
      launchArgs: isolated.launchArgs,
      env: isolated.env,
      mocha: { ui: 'bdd', timeout: 120000 },
    };
  }),
);
