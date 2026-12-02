import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * Test projects:
 *  - unit:          pure logic, fakes only, no real file system outside temp dirs
 *  - integration:   real file system in isolated temp dirs + fake Claude CLI
 *  - security:      injection / traversal / symlink / leakage / trust tests
 *  - compatibility: platform adapters, path rules, CLI output variants
 * The `vscode` module is aliased to an in-repo fake so logic can be tested outside the extension host.
 * End-to-end tests run inside a real VS Code extension host via @vscode/test-cli (see .vscode-test.mjs).
 */
export default defineConfig({
  resolve: {
    alias: {
      vscode: `${root}tests/support/vscode-fake.ts`,
    },
  },
  test: {
    environment: 'node',
    restoreMocks: true,
    testTimeout: 20_000,
    hookTimeout: 20_000,
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { extends: true, test: { name: 'integration', include: ['tests/integration/**/*.test.ts'] } },
      { extends: true, test: { name: 'security', include: ['tests/security/**/*.test.ts'] } },
      {
        extends: true,
        test: { name: 'compatibility', include: ['tests/compatibility/**/*.test.ts'] },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/extension.ts'],
      reporter: ['text-summary', 'json-summary', 'html', 'lcov'],
      reportsDirectory: 'coverage',
      thresholds: {
        statements: 85,
        lines: 85,
        functions: 85,
        branches: 80,
        // Critical modules: data safety, isolation and security.
        'src/modules/history/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/modules/backup/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/modules/recovery/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/modules/security/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/infrastructure/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/adapters/claude/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/adapters/platforms/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/modules/sessions/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/modules/switching/**': { statements: 90, lines: 90, functions: 90, branches: 85 },
      },
    },
  },
});
