/**
 * Headless Mobdi host: starts the download engine + local bridge and serves the
 * built renderer, so the same UI runs in a browser tab during development.
 *
 *   npm run build:renderer && npm run dev:bridge
 */
import path from 'node:path';

import fs from 'node:fs';

import { DownloadEngine } from '../src/core/engine';
import { PlaylistRunner } from '../src/core/playlist-runner';
import { TorrentEngine } from '../src/core/torrent-engine';
import { startBridge } from '../src/server/bridge';

const port = Number(process.env.MOBDI_PORT ?? 6390);
const stateDir = path.join(process.cwd(), '.mobdi-dev');

async function main(): Promise<void> {
  const bundledYtDlp = path.join(process.cwd(), 'build', 'bin', 'yt-dlp.exe');
  const engine = new DownloadEngine({
    stateDir,
    ytDlpPath: process.env.MOBDI_YTDLP ?? (fs.existsSync(bundledYtDlp) ? bundledYtDlp : ''),
  });
  await engine.init();

  // The playlist window is exercised in the browser too, so the dev host runs
  // the very same playlist queue the desktop app registers.
  const playlist = new PlaylistRunner({
    storePath: path.join(stateDir, 'playlists.json'),
    environment: () => engine.playlistEnvironment(),
  });

  // Same torrent engine the desktop app runs, so the window can be developed
  // in a browser tab against real aria2 state.
  const aria2 = process.env.MOBDI_ARIA2 ?? path.join(process.cwd(), 'build', 'bin', 'aria2c.exe');
  const torrent = new TorrentEngine({
    binaryPath: aria2,
    stateDir: path.join(stateDir, 'torrent'),
    defaultDir: path.join(stateDir, 'downloads'),
  });
  await torrent.init().catch((error: unknown) => console.warn('[mobdi] torrent engine offline', error));

  const bridge = await startBridge({
    engine,
    playlist,
    torrent,
    port,
    staticDir: path.join(process.cwd(), 'dist'),
  });

  console.log(`[mobdi] bridge ${bridge.origin}`);
  console.log(`[mobdi] renderer ${bridge.origin}/`);
  console.log(`[mobdi] state    ${stateDir}`);

  const shutdown = async () => {
    await torrent.dispose().catch(() => undefined);
    await playlist.shutdown().catch(() => undefined);
    await bridge.close().catch(() => undefined);
    await engine.dispose().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((error: unknown) => {
  console.error('[mobdi] failed to start', error);
  process.exit(1);
});
