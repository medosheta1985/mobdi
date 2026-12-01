/**
 * Downloads the aria2c binary that powers the BitTorrent client.
 *
 * The engine runs as a separate process (`--enable-rpc`), so release builds ship
 * aria2c.exe next to FFmpeg and yt-dlp. The download is skipped when the binary
 * is already there, which keeps offline builds working.
 */
import { copyFileSync, createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { unlinkSync } from 'node:fs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = join(root, 'build', 'bin', 'aria2c.exe');

if (existsSync(target) && statSync(target).size > 1_000_000) {
  console.log('[aria2] already present:', target);
  process.exit(0);
}

const version = '1.37.0';
const url = `https://github.com/aria2/aria2/releases/download/release-${version}/aria2-${version}-win-64bit-build1.zip`;
const archive = join(tmpdir(), `aria2-${version}.zip`);
const unpacked = join(tmpdir(), `aria2-${version}`);

mkdirSync(dirname(target), { recursive: true });
console.log('[aria2] downloading', url);
try {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  await pipeline(response.body, createWriteStream(archive));
  if (process.platform === 'win32') {
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${unpacked}' -Force`,
    ]);
  } else {
    execFileSync('unzip', ['-o', archive, '-d', unpacked]);
  }
  copyFileSync(join(unpacked, `aria2-${version}-win-64bit-build1`, 'aria2c.exe'), target);
  console.log('[aria2] saved', target);
} catch (error) {
  console.warn('[aria2] download failed:', error instanceof Error ? error.message : error);
  console.warn('[aria2] the app will look for aria2c on PATH instead (set MOBDI_ARIA2 to override)');
} finally {
  try {
    unlinkSync(archive);
  } catch {
    /* nothing to clean */
  }
}
