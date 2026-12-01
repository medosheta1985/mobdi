/**
 * Downloads the yt-dlp executable used by the site video downloader.
 *
 * Release builds ship it next to FFmpeg so the installed app can resolve
 * YouTube/Facebook/TikTok/… without a Python install. The download is skipped
 * when the file is already there, so the build stays offline-friendly.
 */
import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = join(root, 'build', 'bin', 'yt-dlp.exe');

if (existsSync(target) && statSync(target).size > 1_000_000) {
  console.log('[yt-dlp] already present:', target);
  process.exit(0);
}

mkdirSync(dirname(target), { recursive: true });
const url = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
console.log('[yt-dlp] downloading', url);
try {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  await pipeline(response.body, createWriteStream(target));
  console.log('[yt-dlp] saved', target);
} catch (error) {
  console.warn('[yt-dlp] download failed:', error instanceof Error ? error.message : error);
  console.warn('[yt-dlp] the app will look for yt-dlp on PATH instead (set MOBDI_YTDLP to override)');
}
