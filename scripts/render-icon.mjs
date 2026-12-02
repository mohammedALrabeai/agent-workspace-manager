// Renders resources/icons/icon.svg to resources/icons/icon.png (256x256, transparent background) using
// a locally installed Chromium-based browser in headless mode. The PNG is committed; re-run this script
// only when the SVG source changes. Usage: node scripts/render-icon.mjs [browserExecutable]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const candidates = [
  process.argv[2],
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);
const browser = candidates.find((c) => existsSync(c));
if (!browser) {
  console.error('No Chromium-based browser found; pass its path as the first argument.');
  process.exit(1);
}

const svg = resolve('resources/icons/icon.svg');
const out = resolve('resources/icons/icon.png');
const work = mkdtempSync(join(tmpdir(), 'awm-icon-'));
const html = join(work, 'icon.html');
writeFileSync(
  html,
  `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}img{display:block;width:256px;height:256px}</style></head><body><img src="file://${svg}"></body></html>`,
);
execFileSync(browser, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--allow-file-access-from-files',
  '--default-background-color=00000000',
  '--window-size=256,256',
  `--screenshot=${join(work, 'icon.png')}`,
  `file://${html}`,
]);
copyFileSync(join(work, 'icon.png'), out);
console.log(`Rendered ${out}`);
