import fs from 'node:fs';
import path from 'node:path';

import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'browser',
  target: ['chrome110', 'firefox115'],
  logLevel: 'info',
  sourcemap: false,
};

const targets = [
  { name: 'background', outfile: 'background.js' },
  { name: 'content', outfile: 'content.js' },
  { name: 'options', outfile: 'options.js' },
];

for (const dir of ['extension/dist', 'extension/firefox']) {
  fs.mkdirSync(dir, { recursive: true });
  // Clean previous output so stale bundles never ship.
  for (const file of fs.readdirSync(dir)) fs.rmSync(path.join(dir, file), { recursive: true, force: true });
}

for (const target of targets) {
  await build({
    ...common,
    format: 'iife',
    entryPoints: [`extension/src/${target.name}.ts`],
    outfile: `extension/dist/${target.outfile}`,
  });
  fs.copyFileSync(`extension/dist/${target.outfile}`, `extension/firefox/${target.outfile}`);
}

const chromeManifest = JSON.parse(fs.readFileSync('extension/manifest.chrome.json', 'utf8'));
const firefoxManifest = JSON.parse(fs.readFileSync('extension/manifest.firefox.json', 'utf8'));

const shared = ['options.html', 'identity.json'];
fs.copyFileSync('extension/options.html', 'extension/dist/options.html');
fs.copyFileSync('extension/identity.json', 'extension/dist/identity.json');
fs.writeFileSync('extension/dist/manifest.json', JSON.stringify(chromeManifest, null, 2));

fs.copyFileSync('extension/options.html', 'extension/firefox/options.html');
fs.copyFileSync('extension/identity.json', 'extension/firefox/identity.json');
fs.writeFileSync('extension/firefox/manifest.json', JSON.stringify(firefoxManifest, null, 2));

for (const dir of ['extension/dist', 'extension/firefox']) {
  const icons = path.join(dir, 'icons');
  fs.mkdirSync(icons, { recursive: true });
  for (const [from, to] of [
    ['public/icons/mobdi-16.png', 'icon16.png'],
    ['public/icons/mobdi-48.png', 'icon48.png'],
    ['public/icons/mobdi-128.png', 'icon128.png'],
  ]) {
    fs.copyFileSync(from, path.join(icons, to));
  }
}

console.log(`Extension built: extension/dist (Chromium) and extension/firefox (Firefox) — ${shared.length} shared files`);
