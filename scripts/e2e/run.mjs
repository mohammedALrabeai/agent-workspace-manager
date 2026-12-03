// Starts the end-to-end test runner (@vscode/test-cli) with a cleaned environment: none of the
// developer's CLAUDE*/ANTHROPIC* variables and none of the VSCODE_*/ELECTRON_* variables of an editor
// the command may have been started from reach the runner or anything it starts. The configuration
// (.vscode-test.mjs) removes them for the test instances as well, so `npx vscode-test` stays safe;
// this wrapper is the second line of defence and what `npm run test:e2e` uses.
//   node scripts/e2e/run.mjs [vscode-test arguments, e.g. --label minimum]
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, sanitizedEnvironment } from './prepare.mjs';

function testCliEntry() {
  const packageDir = path.join(REPO_ROOT, 'node_modules', '@vscode', 'test-cli');
  const manifestPath = path.join(packageDir, 'package.json');
  if (!existsSync(manifestPath)) {
    throw new Error('@vscode/test-cli is not installed; run `npm ci` first');
  }
  const bin = JSON.parse(readFileSync(manifestPath, 'utf8')).bin?.['vscode-test'];
  if (typeof bin !== 'string') throw new Error('@vscode/test-cli has no `vscode-test` command');
  return path.join(packageDir, bin);
}

const child = spawn(process.execPath, [testCliEntry(), ...process.argv.slice(2)], {
  cwd: REPO_ROOT,
  env: sanitizedEnvironment(),
  stdio: 'inherit',
});

// Ctrl+C reaches the runner through the terminal's process group: it closes VS Code itself, so this
// process only waits for it. Other termination requests are passed on.
process.on('SIGINT', () => undefined);
process.on('SIGTERM', () => child.kill('SIGTERM'));
child.on('error', (error) => {
  console.error(`[e2e] the test runner could not be started: ${error.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal !== null) console.error(`[e2e] the test runner was stopped by ${signal}`);
  process.exit(code ?? 1);
});
