// VSIX content verifier (no external dependencies).
//   node scripts/verify-vsix.mjs <file.vsix>   verify that package
//   node scripts/verify-vsix.mjs               verify ./<name>-<version>.vsix (from ./package.json)
// Lists every entry with its uncompressed size and exits with code 1 when
//   - an entry is not on the allow-list (scripts/lib/vsix-verifier.mjs), or a required entry is missing;
//   - an entry name is unsafe ("..", absolute, backslash, control characters) or appears twice;
//   - the archive cannot be read as a plain ZIP (damaged, ZIP64, encrypted, unknown compression);
//   - a text entry matches the secret, personal-path, bidi or control-character rules shared with
//     scripts/secret-scan.mjs (the "secret-scan:allow" marker is not honoured inside a package).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyVsix } from './lib/vsix-verifier.mjs';

function fail(message) {
  console.error(`verify-vsix: ${message}`);
  process.exit(1);
}

/** The package `vsce package` writes for ./package.json, when no file was named. */
function defaultPackagePath() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof manifest?.name !== 'string' || typeof manifest?.version !== 'string') return undefined;
  return resolve(`${manifest.name}-${manifest.version}.vsix`);
}

const argument = process.argv[2];
const file = argument === undefined ? defaultPackagePath() : resolve(argument);
if (file === undefined) fail('usage: node scripts/verify-vsix.mjs <file.vsix>');
if (!existsSync(file)) fail(`file not found: ${file}`);

let archive;
try {
  archive = readFileSync(file);
} catch (error) {
  fail(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
}

const report = verifyVsix(archive);
const width = String(Math.max(0, ...report.entries.map((entry) => entry.size))).length;

console.log(`verify-vsix: ${file} (${archive.length} bytes)`);
console.log(
  `  entries: ${report.entries.length}, uncompressed: ${report.totalSize} bytes (${(report.totalSize / 1024).toFixed(1)} KiB)`,
);
for (const entry of report.entries) {
  console.log(`  ${String(entry.size).padStart(width)}  ${entry.name}`);
}

if (report.problems.length > 0) {
  console.error(`verify-vsix: FAILED (${report.problems.length} problem(s))`);
  for (const found of report.problems) {
    const where =
      found.entry === undefined
        ? ''
        : `${found.entry}${found.line === undefined ? '' : `:${found.line}`}  `;
    console.error(`  [${found.kind}] ${where}${found.message}`);
  }
  process.exit(1);
}
console.log('verify-vsix: OK');
