// Build script (esbuild). Produces a single CommonJS bundle for the VS Code extension host.
//   node scripts/build.mjs               development build with source maps
//   node scripts/build.mjs --production  minified production build (used by vsce)
//   node scripts/build.mjs --watch       incremental development build
//   node scripts/build.mjs --e2e         bundles end-to-end tests into out/e2e for @vscode/test-cli
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const e2e = process.argv.includes('--e2e');

// VS Code 1.94 ships Electron 30 / Node 20, the minimum runtime we must support.
const TARGET = 'node20';

// NFR-PERF-03: upper bound of the minified production bundle (zero runtime dependencies).
const BUNDLE_BUDGET_BYTES = 600 * 1024;

/** @param {string} dir */
function listTests(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listTests(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** @type {import('esbuild').BuildOptions} */
const extensionOptions = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: TARGET,
  outfile: 'dist/extension.js',
  external: ['vscode'],
  minify: production,
  sourcemap: production ? false : 'linked',
  sourcesContent: false,
  legalComments: 'none',
  logLevel: 'info',
  metafile: true,
  define: { 'process.env.AWM_BUILD': JSON.stringify(production ? 'production' : 'development') },
};

/** @type {import('esbuild').BuildOptions} */
const e2eOptions = {
  entryPoints: listTests('tests/e2e').filter((f) => !f.endsWith('.d.ts')),
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: TARGET,
  outdir: 'out/e2e',
  outbase: 'tests/e2e',
  external: ['vscode', 'mocha', 'assert', 'node:*'],
  sourcemap: 'linked',
  logLevel: 'info',
};

const options = e2e ? e2eOptions : extensionOptions;

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('[build] watching for changes...');
} else {
  const result = await esbuild.build(options);
  if (!e2e && result.metafile) {
    const bytes = Object.values(result.metafile.outputs).reduce((sum, o) => sum + o.bytes, 0);
    console.log(
      `[build] ${production ? 'production' : 'development'} bundle: ${(bytes / 1024).toFixed(1)} KiB`,
    );
    if (production && bytes > BUNDLE_BUDGET_BYTES) {
      console.error(
        `[build] the production bundle exceeds its budget of ${BUNDLE_BUDGET_BYTES / 1024} KiB (NFR-PERF-03)`,
      );
      process.exit(1);
    }
  }
}
