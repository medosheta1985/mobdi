import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { BrowserWindow, Menu, Tray, app, clipboard, dialog, ipcMain, nativeImage, screen, session, shell } from 'electron';

import { DownloadEngine } from '../core/engine';
import { hasSystemAction } from '../core/scheduler';
import { isExcludedUrl, urlHasExtension } from '../core/options';
import { CLI_HELP, parseCliArgs } from '../core/cli';
import { isSilentCompletion, planCompletion } from '../core/lifecycle';
import { streamKindOf } from '../core/streams';
import { findNativeOrigin, runNativeHost } from './native-host';
import { hostOf, isRefreshLink } from '../core/refresh-link';
import { proxyUrlFromCustom, proxiedFetch, setProxyUrl } from '../core/proxy';
import { isNewerVersion, parseUpdateManifest, type UpdateManifest } from '../core/updates';
import type { DownloadJob, QueueFinishAction, SchedulerPostActions } from '../core/types';
import { PlaylistRunner } from '../core/playlist-runner';
import { parseTorrentFile } from '../core/torrent';
import { TorrentEngine } from '../core/torrent-engine';
import { startBridge, type Bridge } from '../server/bridge';

let mainWindow: BrowserWindow | null = null;
const progressWindows = new Map<string, BrowserWindow>();
/** Progress windows opened for a queue run: hidden until their tray icon is clicked. */
const backgroundProgress = new Set<string>();
/**
 * Downloads whose progress window has already appeared once. A window that is
 * still starting up is hidden for a moment and must not flash a tray icon.
 */
const shownProgress = new Set<string>();
const auxWindows = new Map<string, BrowserWindow>();
let clipboardTimer: NodeJS.Timeout | null = null;
let lastClipboard = '';
let lastLaunchSetting = false;
let tray: Tray | null = null;
let bridge: Bridge | null = null;
let engine: DownloadEngine | null = null;
let playlist: PlaylistRunner | null = null;
let torrent: TorrentEngine | null = null;

/**
 * What every Mobdi window learns through its preload: the bridge origin, and the
 * token of this run. The video and stream routes of the bridge refuse a request
 * without that token, so the app's own renderer must send it too.
 */
function windowArguments(): string[] {
  return [
    // Never hand a window an empty origin: the renderer would fall back to the
    // default port and report the bridge offline for the whole session.
    `--mobdi-bridge=${bridge?.origin ?? 'http://127.0.0.1:6390'}`,
    `--mobdi-token=${engine?.getOptions().general.extensionToken ?? ''}`,
  ];
}
let quitting = false;
let booted = false;

/**
 * A real Windows edit menu on right click. The bundled Chromium has none of
 * its own, so without this a link could only be pasted with the keyboard.
 * Roles keep every entry in sync with the focused control; anywhere that is
 * neither editable nor selected keeps the page's own context menus.
 */
function installEditMenu(contents: Electron.WebContents): void {
  contents.on('context-menu', (_event, params) => {
    const editable = params.isEditable;
    const selected = params.selectionText.trim().length > 0;
    if (!editable && !selected) return;
    const template: Electron.MenuItemConstructorOptions[] = [];
    if (editable) {
      template.push(
        { role: 'undo', label: 'تراجع / Undo' },
        { role: 'redo', label: 'إعادة / Redo' },
        { type: 'separator' },
        { role: 'cut', label: 'قص / Cut' },
      );
    }
    template.push({ role: 'copy', label: 'نسخ / Copy' });
    if (editable) {
      template.push(
        { role: 'paste', label: 'لصق / Paste' },
        { role: 'delete', label: 'حذف / Delete' },
      );
    }
    template.push({ type: 'separator' }, { role: 'selectAll', label: 'تحديد الكل / Select all' });
    Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(contents) ?? undefined });
  });
}

app.on('web-contents-created', (_event, contents) => installEditMenu(contents));

function appendLog(line: string): void {
  try {
    const dir = path.join(app.getPath('userData'), 'engine');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'main.log'), `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* logging must never throw */
  }
}

process.on('uncaughtException', (error) => {
  appendLog(`UNCAUGHT: ${error?.stack ?? error}`);
  console.error('[mobdi] uncaught exception:', error);
});
process.on('unhandledRejection', (reason) => {
  appendLog(`UNHANDLED REJECTION: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`);
  console.error('[mobdi] unhandled rejection:', reason);
});
// Keep the app alive and log instead of crashing silently when a listener or
// async handler throws — a crashed main process is what left the queue
// unreachable in the first place.
process.on('uncaughtException', (error) => {
  console.error('[mobdi] uncaught exception:', error);
});
process.on('unhandledRejection', (reason) => {
  console.error('[mobdi] unhandled rejection:', reason);
});

let pulseTimer: NodeJS.Timeout | null = null;
let pulseWindow: BrowserWindow | null = null;

/** Ends a temporary always-on-top pulse and detaches its blur listener. */
function releasePulse(): void {
  if (pulseTimer) {
    clearTimeout(pulseTimer);
    pulseTimer = null;
  }
  const window = pulseWindow;
  pulseWindow = null;
  if (window && !window.isDestroyed()) {
    window.removeListener('blur', releasePulse);
    if (window.isAlwaysOnTop()) window.setAlwaysOnTop(false);
  }
}

/**
 * One-shot bring-to-front for one window: restores, shows and focuses *that*
 * window only.
 *
 * `app.focus({ steal: true })` is deliberately not used here: it activates the
 * whole application, and on Windows that raises the app's first window — the
 * main window — above whatever dialog asked for the foreground. A short
 * always-on-top pulse is enough to beat the OS foreground lock without touching
 * any other window.
 */
function surfaceWindow(window: BrowserWindow | null | undefined): void {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();

  releasePulse();
  pulseWindow = window;
  window.once('blur', releasePulse);
  // Raised first so the focus request is allowed through the Windows
  // foreground lock; it is released right after (see the pulse timer).
  // A window created for a silent launch starts outside the taskbar; asking for
  // it gives it its taskbar button back.
  window.setSkipTaskbar(false);
  window.setAlwaysOnTop(true);
  window.show();
  window.moveTop();
  window.focus();
  // One retry on the next tick: the first focus request can be dropped while the
  // window is still being shown, and then the OS keeps the previously active
  // window (the main one) in front.
  setImmediate(() => {
    if (!window.isDestroyed() && window.isVisible() && !window.isFocused()) window.focus();
  });
  pulseTimer = setTimeout(releasePulse, 200);
  pulseTimer.unref?.();
}

/**
 * Places a window in the middle of the main window — or of the screen's work
 * area when the main window is hidden in the tray.
 */
function centerOverMain(window: BrowserWindow): void {
  const [width, height] = window.getSize();
  const host =
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow.getBounds() : null;
  const area = host ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  window.setPosition(
    Math.round(area.x + (area.width - width) / 2),
    Math.round(area.y + (area.height - height) / 2),
  );
}

/** Brings the already-running app forward, restoring it if hidden in the tray. */
function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    // A second launch (or the tray) can ask for the window while boot is still
    // running. Creating it then would hand the renderer an empty bridge origin
    // and leave it retrying forever, so boot creates the window when it is
    // ready instead.
    if (!booted) return;
    createWindow();
    return;
  }
  surfaceWindow(mainWindow);
}

const nativeOrigin = findNativeOrigin(process.argv);
// Launched by the Windows login item: no window and no taskbar button, only the
// notification-area icon. Clicking the tray or the desktop shortcut reveals the
// already-running window (a second launch asks this instance to show itself).
const startupLaunch = process.argv.includes('--mobdi-startup');

// Only one Mobdi process may run; a second launch just reveals the first one.
// Native-messaging launches run headless next to the main instance.
const singleInstance = nativeOrigin ? true : app.requestSingleInstanceLock();
if (!nativeOrigin && !singleInstance) {
  app.quit();
} else if (!nativeOrigin) {
  app.on('second-instance', (_event, argv) => {
    // A .torrent handed over by Explorer raises the torrent client, not the
    // download window; openFromArguments adds it and opens that window.
    if (!torrentArgument(argv)) showMainWindow();
    void openFromArguments(argv);
  });
}

const distDir = path.join(__dirname, '..', 'dist');
const iconsDir = path.join(distDir, 'icons');

/** Runs the per-download completion actions chosen in the progress window. */
async function applyCompletion(job: DownloadJob): Promise<void> {
  const options = job.completion;
  if (!hasSystemAction(options) || !options) return;

  const steps: string[] = [];
  if (options.disconnect) steps.push('Disconnect the network / VPN connection');
  if (options.shutdown) steps.push('Shut down the computer (20 second delay)');
  if (options.sleep) steps.push('Put the computer to sleep');
  if (options.hibernate) steps.push('Hibernate the computer');
  if (options.exit) steps.push('Exit Mobdi');

  const arabic = engine?.getSettings().language === 'ar';
  const answer = await dialog.showMessageBox({
    type: 'warning',
    buttons: arabic ? ['إلغاء', 'متابعة'] : ['Cancel', 'Continue'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'مبدع | Mobdi',
    message: arabic
      ? `اكتمل تحميل «${job.filename}».`
      : `“${job.filename}” finished downloading.`,
    detail: arabic
      ? `سيقوم مبدع بالآتي:\n• ${steps.join('\\n• ')}`
      : `Mobdi is about to:\n• ${steps.join('\\n• ')}`,
  });
  if (answer.response !== 1) return;

  if (options.disconnect) {
    execFile('rasdial', ['/disconnect'], { windowsHide: true }, () => undefined);
  }
  if (options.hibernate) {
    execFile('shutdown', ['/h'], { windowsHide: true }, () => undefined);
  }
  if (options.sleep) {
    execFile('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { windowsHide: true }, () => undefined);
  }
  if (options.shutdown) {
    const args = ['/s', '/t', '20', '/c', 'Mobdi: download complete'];
    if (options.force) args.push('/f');
    execFile('shutdown', args, { windowsHide: true }, () => undefined);
  }
  if (options.exit) {
    setTimeout(() => app.quit(), 1500);
  }
}

function createWindow(options: { hidden?: boolean } = {}): void {
  const window = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 940,
    minHeight: 600,
    frame: false,
    resizable: true,
    backgroundColor: '#00000000',
    transparent: true,
    hasShadow: false,
    show: false,
    title: 'مبدع | Mobdi',
    icon: path.join(iconsDir, 'mobdi-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: windowArguments(),
    },
  });

  void window.loadFile(path.join(distDir, 'index.html'));
  if (options.hidden) {
    // Loaded and ready behind the tray icon: never shown, never in the taskbar.
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) window.setSkipTaskbar(true);
    });
  } else {
    window.once('ready-to-show', () => window.show());
  }
  window.on('closed', () => {
    mainWindow = null;
  });

  mainWindow = window;
}

/**
 * One real OS window per download, reusing the bundled renderer in progress
 * mode. A download started by its queue opens in the background: the window is
 * created and kept behind its own notification-area icon, so the desktop stays
 * clean until the user clicks that icon.
 */
function openProgressWindow(jobId: string, options: { background?: boolean } = {}): void {
  const existing = progressWindows.get(jobId);
  if (existing && !existing.isDestroyed()) {
    // A background window is hidden until it is asked for; asking shows it (and
    // gives it its taskbar button back).
    if (!options.background) {
      if (backgroundProgress.has(jobId)) {
        backgroundProgress.delete(jobId);
        existing.setSkipTaskbar(false);
      }
      surfaceWindow(existing);
    }
    return;
  }

  const window = new BrowserWindow({
    width: 780,
    height: 640,
    minWidth: 640,
    minHeight: 300,
    frame: false,
    resizable: true,
    backgroundColor: '#00000000',
    transparent: true,
    hasShadow: false,
    show: false,
    title: 'مبدع | Mobdi',
    icon: path.join(iconsDir, 'mobdi-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: windowArguments(),
    },
  });

  void window.loadFile(path.join(distDir, 'index.html'), { query: { view: 'progress', job: jobId } });
  if (options.background) {
    backgroundProgress.add(jobId);
    window.once('ready-to-show', () => {
      if (window.isDestroyed()) return;
      // Loaded and painted, but never shown: the tray icon is the entry point.
      window.setSkipTaskbar(true);
    });
  } else {
    window.once('ready-to-show', () => surfaceWindow(window));
  }
  window.on('closed', () => {
    progressWindows.delete(jobId);
    backgroundProgress.delete(jobId);
    shownProgress.delete(jobId);
    syncDownloadTrays();
  });
  // The per-download notification icon follows visibility: it appears while the
  // window is hidden (queue/background run or "minimize to tray") and goes away
  // the moment the window is on screen.
  window.on('show', () => {
    shownProgress.add(jobId);
    syncDownloadTrays();
  });
  window.on('hide', () => syncDownloadTrays());
  progressWindows.set(jobId, window);
}

/**
 * Shows one download's progress window and asks for the foreground once: a
 * queue download that ran behind its tray icon becomes a normal window again.
 */
function revealProgressWindow(jobId: string): void {
  if (!progressWindows.has(jobId)) openProgressWindow(jobId);
  const window = progressWindows.get(jobId);
  if (!window || window.isDestroyed()) return;
  if (backgroundProgress.has(jobId)) {
    backgroundProgress.delete(jobId);
    window.setSkipTaskbar(false);
  }
  surfaceWindow(window);
}

/**
 * The YouTube playlist downloader: one window of its own, with the playlist,
 * the queue and its settings. A link handed over by the browser pre-fills it.
 */
function openPlaylistWindow(url = ''): void {
  const existing = auxWindows.get('playlist');
  if (existing && !existing.isDestroyed()) {
    if (url) existing.webContents.send('mobdi:playlist-url', url);
    surfaceWindow(existing);
    return;
  }

  const window = new BrowserWindow({
    width: 840,
    height: 560,
    minWidth: 760,
    minHeight: 480,
    frame: false,
    resizable: true,
    backgroundColor: '#00000000',
    transparent: true,
    hasShadow: false,
    show: false,
    title: 'YouTube playlists — Mobdi',
    icon: path.join(iconsDir, 'mobdi-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: windowArguments(),
    },
  });

  void window.loadFile(path.join(distDir, 'index.html'), {
    query: { view: 'playlist', ...(url ? { url } : {}) },
  });
  window.once('ready-to-show', () => {
    centerOverMain(window);
    surfaceWindow(window);
  });
  window.on('closed', () => auxWindows.delete('playlist'));
  auxWindows.set('playlist', window);
}

/** Options and Queue Manager get their own OS windows, one instance each. */
function openAuxWindow(view: 'options' | 'queues'): void {
  const existing = auxWindows.get(view);
  if (existing && !existing.isDestroyed()) {
    surfaceWindow(existing);
    return;
  }

  const options = view === 'options';
  const window = new BrowserWindow({
    width: options ? 1000 : 900,
    height: options ? 720 : 680,
    minWidth: options ? 860 : 760,
    minHeight: 560,
    frame: false,
    resizable: true,
    backgroundColor: '#00000000',
    transparent: true,
    hasShadow: false,
    show: false,
    title: options ? 'Options — Mobdi' : 'Scheduler & Queues — Mobdi',
    icon: path.join(iconsDir, 'mobdi-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: windowArguments(),
    },
  });

  void window.loadFile(path.join(distDir, 'index.html'), { query: { view } });
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => auxWindows.delete(view));
  auxWindows.set(view, window);
}

/** The first existing .torrent path on the command line (double click / "open with"). */
function torrentArgument(argv: string[]): string | null {
  for (const value of argv) {
    const clean = value.replace(/^"|"$/g, '').trim();
    if (!/\.torrent$/i.test(clean)) continue;
    try {
      if (fs.existsSync(clean) && fs.statSync(clean).isFile()) return clean;
    } catch {
      /* an unreadable path is simply not the one */
    }
  }
  return null;
}

/** Waits for the aria2 daemon at boot: a double click can arrive while it starts. */
async function waitForTorrent(timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (torrent?.state().ready) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return Boolean(torrent?.state().ready);
}

/** A free `<dir>/<name> (n)` folder for a numbered copy of the same torrent. */
function numberedTorrentDir(baseDir: string, name: string): string {
  const used = new Set((torrent?.state().items ?? []).map((item) => item.dir.toLowerCase()));
  for (let index = 1; index < 1000; index += 1) {
    const candidate = path.join(baseDir, `${name} (${index})`);
    if (!fs.existsSync(candidate) && !used.has(candidate.toLowerCase())) return candidate;
  }
  return path.join(baseDir, `${name} (${Date.now()})`);
}

/** A .torrent handed over by Explorer or a drop, waiting for the add dialog. */
let pendingTorrent: { name: string; data: string } | null = null;

/**
 * A .torrent handed over by the OS or a drop opens the torrent window's add
 * dialog (file list, folder, duplicate notice) instead of being added silently.
 */
function queueTorrentFile(name: string, data: Buffer): void {
  pendingTorrent = { name, data: data.toString('base64') };
  const window = openTorrentWindow();
  // A window that is still loading asks for the payload when the renderer
  // mounts; an already open one is told to pick it up right away.
  if (!window.webContents.isLoading()) {
    window.webContents.send('mobdi:torrent-incoming');
    return;
  }
  window.webContents.once('did-finish-load', () => {
    if (!window.isDestroyed()) window.webContents.send('mobdi:torrent-incoming');
  });
}

/** Browser/CLI integration: a URL passed on the command line is added right away, with optional folder, name, queue, stream, start and shutdown actions. */
async function openFromArguments(argv: string[]): Promise<void> {
  // "Open with Mobdi", or a double click on a .torrent in Explorer: the file
  // path is the whole argument, and it is not a download URL.
  const torrentFile = torrentArgument(argv);
  if (torrentFile) {
    const data = await fs.promises.readFile(torrentFile).catch(() => null);
    if (data) queueTorrentFile(path.basename(torrentFile), data);
    return;
  }
  if (!engine) return;
  const cli = parseCliArgs(argv);
  if (cli.help) {
    void dialog.showMessageBox({ title: 'مبدع | Mobdi', message: 'Command line', detail: CLI_HELP, noLink: true });
    return;
  }
  if (!cli.url) return;
  const options = engine.getOptions();
  const explicit = Boolean(cli.save || cli.filename || cli.queue || cli.stream || cli.start || cli.now);
  if (!options.general.browserIntegration && !explicit) return;
  if (isExcludedUrl(cli.url, options.fileTypes.excludedUrls)) return;
  try {
    const shared = {
      url: cli.url,
      dir: cli.save,
      filename: cli.filename,
      queue: cli.queue,
      startNow: false,
    };
    const job =
      cli.stream || streamKindOf(cli.url)
        ? await engine.addStream({ ...shared, format: cli.format })
        : await engine.add({ ...shared, startNow: false });
    if (cli.shutdown || cli.exit) {
      engine.setJobOptions(job.id, { completion: { shutdown: cli.shutdown, exit: cli.exit } });
    }
    if (cli.start) engine.setQueueRunning(true);
    if (cli.now || (!cli.start && !options.downloads.backgroundStart)) void engine.start(job.id);
  } catch {
    /* ignore malformed links */
  }
}

/** Absolute path to the yt-dlp binary (bundled in release builds). */
function resolveYtDlp(): string {
  if (process.env.MOBDI_YTDLP && fs.existsSync(process.env.MOBDI_YTDLP)) return process.env.MOBDI_YTDLP;
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, 'yt-dlp.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  const local = path.join(app.getAppPath(), 'build', 'bin', 'yt-dlp.exe');
  return fs.existsSync(local) ? local : 'yt-dlp';
}

/** Absolute path to the bundled BitTorrent engine (aria2c). */
function resolveAria2(): string {
  if (process.env.MOBDI_ARIA2 && fs.existsSync(process.env.MOBDI_ARIA2)) return process.env.MOBDI_ARIA2;
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, 'aria2c.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  const local = path.join(app.getAppPath(), 'build', 'bin', 'aria2c.exe');
  return fs.existsSync(local) ? local : 'aria2c';
}

/** Absolute path to the FFmpeg binary (bundled in release builds). */
function resolveFfmpeg(): string {
  if (process.env.MOBDI_FFMPEG) return process.env.MOBDI_FFMPEG;
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, 'ffmpeg.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  const local = path.join(app.getAppPath(), 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
  return fs.existsSync(local) ? local : 'ffmpeg';
}

/** Copies the extension and registers the native-messaging host for browsers. */
function registerNativeHost(): void {
  if (process.platform !== 'win32') return;
  try {
    const source = app.isPackaged
      ? path.join(process.resourcesPath, 'extension')
      : path.join(app.getAppPath(), 'extension', 'dist');
    const identitySource = app.isPackaged
      ? path.join(process.resourcesPath, 'extension', 'identity.json')
      : path.join(app.getAppPath(), 'extension', 'identity.json');
    if (!fs.existsSync(source)) return;
    const root = path.join(app.getPath('userData'), 'browser-extension');
    fs.mkdirSync(root, { recursive: true });
    fs.cpSync(source, root, { recursive: true, force: true });
    const identity = JSON.parse(fs.readFileSync(identitySource, 'utf8')) as { id?: string; firefoxId?: string };
    const extensionId = identity.id ?? 'bjmkkhcmagcnpjipjgkihffeckkphibl';
    const firefoxId = identity.firefoxId ?? 'mobdi@mobdi.app';
    const bundledHost = app.isPackaged
      ? path.join(process.resourcesPath, 'mobdi-host.exe')
      : path.join(app.getAppPath(), 'build', 'mobdi-host.exe');
    const executable = fs.existsSync(bundledHost) ? bundledHost : process.execPath;
    const hostDir = path.join(app.getPath('userData'), 'native-host');
    fs.mkdirSync(hostDir, { recursive: true });

    const chromiumManifest = path.join(hostDir, 'com.mobdi.host.chrome.json');
    fs.writeFileSync(
      chromiumManifest,
      JSON.stringify(
        {
          name: 'com.mobdi.host',
          description: 'مبدع | Mobdi download manager',
          path: executable,
          type: 'stdio',
          allowed_origins: [`chrome-extension://${extensionId}/`],
        },
        null,
        2,
      ),
    );
    const firefoxManifest = path.join(hostDir, 'com.mobdi.host.firefox.json');
    fs.writeFileSync(
      firefoxManifest,
      JSON.stringify(
        {
          name: 'com.mobdi.host',
          description: 'مبدع | Mobdi download manager',
          path: executable,
          type: 'stdio',
          allowed_extensions: [firefoxId],
        },
        null,
        2,
      ),
    );

    const chromiumKeys = [
      'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.mobdi.host',
      'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.mobdi.host',
      'HKCU\\Software\\Chromium\\NativeMessagingHosts\\com.mobdi.host',
      // Brave has its own root and does not fall back to Chrome's keys.
      'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.mobdi.host',
      'HKCU\\Software\\Opera Software\\Opera\\NativeMessagingHosts\\com.mobdi.host',
    ];
    for (const key of chromiumKeys) {
      execFile('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', chromiumManifest, '/f'], { windowsHide: true }, () => undefined);
    }
    execFile(
      'reg',
      ['add', 'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\\\com.mobdi.host', '/ve', '/t', 'REG_SZ', '/d', firefoxManifest, '/f'],
      { windowsHide: true },
      () => undefined,
    );
  } catch {
    /* registration is best-effort */
  }
}

/**
 * The unpacked extension folder the browser wizard points at: the packaged copy
 * under resources, or `extension/dist` while running from source. It is
 * refreshed on every call so the wizard always offers the built version.
 */
function extensionFolder(): string | null {
  const source = app.isPackaged
    ? path.join(process.resourcesPath, 'extension')
    : path.join(app.getAppPath(), 'extension', 'dist');
  if (!fs.existsSync(source)) return null;
  const root = path.join(app.getPath('userData'), 'browser-extension');
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.cpSync(source, root, { recursive: true, force: true });
    return root;
  } catch {
    return null;
  }
}

interface BrowserCandidate {
  id: string;
  name: string;
  exe: string;
}

/** Chromium browsers plus Firefox that the extension can be loaded into. */
function browserCandidates(): BrowserCandidate[] {
  const local = process.env.LOCALAPPDATA ?? '';
  const programs = process.env.ProgramFiles ?? 'C:\\Program Files';
  const programs86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const candidates: { id: string; name: string; paths: string[] }[] = [
    {
      id: 'chrome',
      name: 'Google Chrome',
      paths: [
        path.join(programs, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ],
    },
    {
      id: 'edge',
      name: 'Microsoft Edge',
      paths: [
        path.join(programs86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(programs, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
    },
    {
      id: 'brave',
      name: 'Brave',
      paths: [
        path.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        path.join(programs, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      ],
    },
    {
      id: 'firefox',
      name: 'Mozilla Firefox',
      paths: [
        path.join(programs, 'Mozilla Firefox', 'firefox.exe'),
        path.join(local, 'Mozilla Firefox', 'firefox.exe'),
      ],
    },
  ];
  return candidates
    .map((entry) => {
      const exe = entry.paths.find((candidate) => fs.existsSync(candidate)) ?? '';
      return { id: entry.id, name: entry.name, exe };
    })
    .filter((entry) => Boolean(entry.exe));
}

function applyStartupSettings(): void {
  if (!engine) return;
  const options = engine.getOptions();
  if (options.general.launchOnStartup !== lastLaunchSetting) {
    lastLaunchSetting = options.general.launchOnStartup;
    try {
      app.setLoginItemSettings({
        openAtLogin: options.general.launchOnStartup,
        path: process.execPath,
        args: ['--mobdi-startup'],
      });
    } catch {
      /* login items are not available in every environment */
    }
  }
}

/**
 * Applies the saved proxy to the engine. "system" asks Electron for the OS
 * proxy; "custom" uses the HTTP/HTTPS entries. SOCKS has no dispatcher yet.
 */
let lastProxyKey = '';
async function applyProxySettings(): Promise<void> {
  if (!engine) return;
  const proxy = engine.getOptions().proxy;
  const key = JSON.stringify(proxy);
  if (key === lastProxyKey) return;
  lastProxyKey = key;
  if (proxy.mode === 'none') {
    setProxyUrl(null);
    return;
  }
  if (proxy.mode === 'custom') {
    const url = proxyUrlFromCustom(proxy);
    if (!url && (proxy.socks5.host || proxy.socks4.host)) {
      appendLog('proxy: SOCKS entries are not supported yet; requests stay direct');
    }
    setProxyUrl(url);
    return;
  }
  try {
    const resolved = await session.defaultSession.resolveProxy('https://example.com');
    const match = /PROXY\s+([^\s;]+)/i.exec(resolved);
    setProxyUrl(match ? `http://${match[1]}` : null);
    if (match) appendLog(`proxy: system ${match[1]}`);
  } catch {
    setProxyUrl(null);
  }
}

/** Clipboard monitoring: captures links that end in an auto-capture extension. */
function startClipboardWatch(): void {
  if (clipboardTimer) return;
  clipboardTimer = setInterval(() => {
    if (!engine) return;
    const options = engine.getOptions();
    // While a download waits for a fresh address the clipboard is read even if
    // general monitoring is off: the waiting dialog explicitly asks for that
    // link, and token URLs (.../dl/<token>) carry no file extension to filter on.
    if (!options.general.monitorClipboard && !refreshWait) return;
    const text = clipboard.readText().trim();
    if (!text || text === lastClipboard || text.length > 4096) return;
    if (!/^https?:\/\//i.test(text)) {
      lastClipboard = text;
      return;
    }
    // The waiting job takes the freshly copied link before any other capture
    // rule. A deliberate copy during the wait is accepted even when its host is
    // new: the dialog probes it and asks before replacing a different file.
    if (refreshWait) {
      if (deliverRefreshCapture(text, {}, true)) {
        lastClipboard = text;
        return;
      }
      return;
    }
    lastClipboard = text;
    if (!options.general.monitorClipboard) return;
    if (!urlHasExtension(text, options.fileTypes.extensions)) return;
    if (isExcludedUrl(text, options.fileTypes.excludedUrls)) return;
    // Clipboard capture confirms in its own Download File Info window.
    openFileInfoWindow({ url: text });
  }, 1200);
  clipboardTimer.unref?.();
}

/** Runs the system steps of a post-completion action, with no further asking. */
function executePostActions(post: SchedulerPostActions): void {
  if (post.disconnect) execFile('rasdial', ['/disconnect'], { windowsHide: true }, () => undefined);
  if (post.hibernate) execFile('shutdown', ['/h'], { windowsHide: true }, () => undefined);
  if (post.sleep) execFile('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { windowsHide: true }, () => undefined);
  if (post.shutdown) {
    const args = ['/s', '/t', '20', '/c', 'Mobdi: queue finished'];
    if (post.force) args.push('/f');
    execFile('shutdown', args, { windowsHide: true }, () => undefined);
  }
  if (post.exit) setTimeout(() => app.quit(), 800);
}

/** Runs the post-completion actions of a scheduled stop, after confirmation. */
async function applyPostActions(post: SchedulerPostActions): Promise<void> {
  if (!post.disconnect && !post.exit && !post.shutdown && !post.sleep && !post.hibernate) return;
  const steps: string[] = [];
  if (post.disconnect) steps.push('Disconnect the network / VPN connection');
  if (post.shutdown) steps.push('Shut down the computer');
  if (post.sleep) steps.push('Put the computer to sleep');
  if (post.hibernate) steps.push('Hibernate the computer');
  if (post.exit) steps.push('Exit Mobdi');
  const arabic = engine?.getSettings().language === 'ar';
  const answer = await dialog.showMessageBox({
    type: 'warning',
    buttons: arabic ? ['إلغاء', 'متابعة'] : ['Cancel', 'Continue'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'مبدع | Mobdi',
    message: arabic ? 'انتهت مهمة الجدولة المجدولة.' : 'A scheduled queue task has stopped.',
    detail: arabic ? `سيقوم مبدع بالآتي:\n• ${steps.join('\\n• ')}` : `Mobdi is about to:\n• ${steps.join('\\n• ')}`,
  });
  if (answer.response !== 1) return;
  executePostActions(post);
}

/** The countdown window of a finished queue, and whoever is waiting for it. */
let countdownWindow: BrowserWindow | null = null;
let countdownAnswer: ((choice: 'run' | 'cancel') => void) | null = null;

/**
 * A small always-on-top card that counts down to a queue's "after the queue"
 * action. Expiring runs it, "إلغاء" stops it, "تنفيذ الآن" runs it at once —
 * nothing happens to the machine without this clear, cancelable wait.
 */
function openCountdownWindow(
  action: Exclude<QueueFinishAction, 'none'>,
  queue: string,
  seconds = 30,
): Promise<'run' | 'cancel' | 'timeout'> {
  const previous = countdownWindow;
  if (previous && !previous.isDestroyed()) previous.close();
  return new Promise((resolve) => {
    const window = new BrowserWindow({
      width: 430,
      height: 250,
      frame: false,
      resizable: false,
      maximizable: false,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
    transparent: true,
    hasShadow: false,
      show: false,
      title: 'مبدع | Mobdi',
      icon: path.join(iconsDir, 'mobdi-256.png'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        additionalArguments: windowArguments(),
      },
    });
    countdownWindow = window;
    let settled = false;
    const finish = (result: 'run' | 'cancel' | 'timeout') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      countdownAnswer = null;
      if (!window.isDestroyed()) window.close();
      if (countdownWindow === window) countdownWindow = null;
      resolve(result);
    };
    countdownAnswer = (choice) => finish(choice);
    const timer = setTimeout(() => finish('timeout'), Math.max(5, seconds) * 1000);
    window.on('closed', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      countdownAnswer = null;
      resolve('cancel');
    });
    void window.loadFile(path.join(distDir, 'index.html'), {
      query: { view: 'countdown', action, queue, seconds: String(seconds) },
    });
    window.once('ready-to-show', () => {
      if (window.isDestroyed()) return;
      window.moveTop();
      window.show();
      window.focus();
    });
  });
}

/** Carries out a queue's "after the queue" action once its countdown allows it. */
async function runQueueFinish(queue: string, action: QueueFinishAction): Promise<void> {
  if (action === 'none') return;
  const answer = await openCountdownWindow(action, queue, 30);
  if (answer === 'cancel') return;
  executePostActions({
    retryFailed: false,
    disconnect: false,
    exit: action === 'exit',
    shutdown: action === 'shutdown',
    sleep: action === 'sleep',
    hibernate: false,
    force: false,
  });
}

/** Optional antivirus scan after a download completes. */
function runAntivirus(job: DownloadJob): void {
  if (!engine) return;
  const options = engine.getOptions();
  if (!options.downloads.antivirusEnabled || !options.downloads.antivirusPath.trim()) return;
  try {
    spawn(options.downloads.antivirusPath.trim(), [job.savePath], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  } catch {
    /* the configured command may not exist */
  }
}

/** Context headers captured by the browser for a link awaiting confirmation. */
const pendingHandoffHeaders = new Map<string, Record<string, string>>();

/**
 * A download whose address is being refreshed: after «موافق» the browser is
 * opened on the page the link came from, and the next link the browser hands
 * back for that file becomes the new address instead of opening the download
 * info dialog.
 */
interface RefreshWait {
  jobId: string;
  filename: string;
  /** Hosts (the download's own and its page's) a captured link may come from. */
  hosts: string[];
  window: BrowserWindow | null;
}

let refreshWait: RefreshWait | null = null;

/** The page a download came from when the browser told us, else its own link. */
function refreshPageUrl(job: DownloadJob): string {
  const referer = job.headers?.Referer ?? job.headers?.referer ?? '';
  return /^https?:\/\//i.test(referer) ? referer : job.url;
}

/** Drops the waiting state (the browser link is no longer expected). */
function endRefreshWait(window?: BrowserWindow): void {
  if (!refreshWait) return;
  if (window && refreshWait.window && refreshWait.window !== window) return;
  console.info('[mobdi refresh] wait stopped', refreshWait.jobId);
  refreshWait = null;
}

/**
 * Hands a captured link to the refresh window. Returns true when it was
 * consumed, so the caller does not also open the download info dialog for that
 * same link. Copies made while the window waits are accepted even when the site
 * is unfamiliar (`acceptAny`): the dialog probes the link and only replaces the
 * file after the mismatch prompt.
 */
function deliverRefreshCapture(url: string, headers: Record<string, string>, acceptAny = false): boolean {
  const wait = refreshWait;
  if (!wait || !url || !/^https?:\/\//i.test(url)) return false;
  if (!acceptAny && !isRefreshLink(wait, url)) return false;
  const target = wait.window;
  if (target && !target.isDestroyed()) {
    target.webContents.send('mobdi:refresh-captured', { url, headers });
    surfaceWindow(target);
  }
  console.info('[mobdi refresh] new address captured', url);
  return true;
}

/** Animation frames the download badge is generated with (scripts/gen-icons.mjs). */
const DOWNLOAD_BADGE_FRAMES = 6;
/** Cache of the tray badge animation frames loaded from dist/icons. */
const downloadBadgeCache = new Map<number, Electron.NativeImage>();

/** One animation frame of the 32px download badge: the mark with travelling light. */
function downloadBadge(frame: number): Electron.NativeImage | null {
  const index = ((frame % DOWNLOAD_BADGE_FRAMES) + DOWNLOAD_BADGE_FRAMES) % DOWNLOAD_BADGE_FRAMES;
  const cached = downloadBadgeCache.get(index);
  if (cached) return cached;
  const image = nativeImage.createFromPath(path.join(iconsDir, `tray-download-anim-${index}.png`));
  if (image.isEmpty()) return null;
  downloadBadgeCache.set(index, image);
  return image;
}

/** Live jobs that own a tray badge: queued-but-not-yet-started jobs are skipped. */
function liveDownloadJobs(): DownloadJob[] {
  const snapshot = engine?.getSnapshot();
  if (!snapshot) return [];
  return snapshot.jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting');
}

function percentOf(job: DownloadJob): number {
  if (!job.size || job.size <= 0) return 0;
  return Math.min(100, Math.max(0, (job.downloaded / job.size) * 100));
}

/** Per-download tray badges, one distinct Tray per active progress window. */
const downloadTrays = new Map<string, { tray: Tray; running: boolean }>();

/** Drives the travelling light on the badges while a download is running. */
let downloadBadgeFrame = 0;
let downloadBadgeTimer: ReturnType<typeof setInterval> | null = null;

function stopDownloadBadgeAnimation(): void {
  if (!downloadBadgeTimer) return;
  clearInterval(downloadBadgeTimer);
  downloadBadgeTimer = null;
}

function stepDownloadBadges(): void {
  const running = [...downloadTrays.values()].filter((entry) => entry.running);
  if (running.length === 0) {
    stopDownloadBadgeAnimation();
    return;
  }
  downloadBadgeFrame = (downloadBadgeFrame + 1) % DOWNLOAD_BADGE_FRAMES;
  const image = downloadBadge(downloadBadgeFrame);
  if (!image) return;
  for (const entry of running) {
    try {
      entry.tray.setImage(image);
    } catch {
      /* the badge went away between ticks */
    }
  }
}

function startDownloadBadgeAnimation(): void {
  if (downloadBadgeTimer) return;
  downloadBadgeTimer = setInterval(stepDownloadBadges, 120);
}

/** Destroys a per-download tray badge and drops it from the map. */
function disposeDownloadTray(jobId: string): void {
  const entry = downloadTrays.get(jobId);
  if (!entry) return;
  downloadTrays.delete(jobId);
  console.info('[mobdi tray] download badge removed', jobId);
  try {
    entry.tray.destroy();
  } catch {
    /* already destroyed */
  }
  if (downloadTrays.size === 0) stopDownloadBadgeAnimation();
}

/**
 * A badge belongs only to the progress window itself: it appears when that
 * window is hidden (queue/background run, "minimize to tray") whether the file
 * is downloading or paused, and disappears while the window is on screen.
 */
function needsTrayBadge(jobId: string): boolean {
  const window = progressWindows.get(jobId);
  if (!window || window.isDestroyed() || window.isVisible()) return false;
  // A window that has never appeared is still loading its first frame.
  return shownProgress.has(jobId) || backgroundProgress.has(jobId);
}

/**
 * One notification-area icon per hidden download window — independent of the
 * transfer state. While the transfer runs the icon plays its travelling light,
 * the tooltip carries the percentage, and clicking it raises exactly that
 * window; the icon goes away as soon as the window is visible again or
 * destroyed.
 */
function syncDownloadTrays(): void {
  if (!tray) return;
  const seen = new Set<string>();

  for (const jobId of progressWindows.keys()) {
    if (!needsTrayBadge(jobId)) continue;
    const job = engine?.getJob(jobId);
    if (!job) continue;
    seen.add(jobId);
    const percent = percentOf(job);
    const running = job.status === 'downloading' || job.status === 'connecting';
    const existing = downloadTrays.get(jobId);

    if (!existing) {
      const image = downloadBadge(0);
      if (!image) continue;
      let badge: Tray;
      try {
        badge = new Tray(image);
      } catch {
        continue;
      }
      badge.setToolTip(`مبدع | Mobdi — ${job.filename} — ${percent.toFixed(0)}%`);
      // One-shot bring-to-front for this specific download, background or not.
      badge.on('click', () => revealProgressWindow(jobId));
      badge.on('double-click', () => revealProgressWindow(jobId));
      downloadTrays.set(jobId, { tray: badge, running });
      if (running) startDownloadBadgeAnimation();
      console.info('[mobdi tray] download badge added', job.filename, `${percent.toFixed(0)}%`);
      continue;
    }

    if (existing.running !== running) {
      existing.running = running;
      // A paused download keeps the still frame instead of a moving one.
      const image = downloadBadge(running ? downloadBadgeFrame : 0);
      if (image) existing.tray.setImage(image);
      if (running) startDownloadBadgeAnimation();
    }
    existing.tray.setToolTip(`مبدع | Mobdi — ${job.filename} — ${percent.toFixed(0)}%`);
  }

  for (const jobId of [...downloadTrays.keys()]) {
    if (!seen.has(jobId)) disposeDownloadTray(jobId);
  }
}

/** Creates the system tray with distinct icons for active downloads. */
function createTray(): void {
  try {
    // The notification-area icon is deliberately different from the app icon.
    // The ICO carries every tray size (16 … 48), so Windows draws it at the
    // taskbar's own scale instead of stretching one bitmap.
    const image = nativeImage.createFromPath(path.join(iconsDir, 'tray.ico'));
    if (image.isEmpty()) return;
    tray = new Tray(image);
    tray.setToolTip('مبدع | Mobdi');

    const showOrRestore = () => {
      if (!mainWindow || mainWindow.isDestroyed()) createWindow();
      showMainWindow();
    };

    const rebuildTrayMenu = () => {
      if (!tray) return;
      const live = liveDownloadJobs();
      const template: Electron.MenuItemConstructorOptions[] = [
        { label: 'Show / Restore مبدع', click: showOrRestore },
      ];
      if (live.length > 0) {
        template.push({ type: 'separator' });
        template.push({ label: 'التحميلات النشطة', enabled: false });
        for (const job of live) {
          const percent = percentOf(job).toFixed(0);
          template.push({
            label: `  ${job.filename} — ${percent}%`,
            click: () => revealProgressWindow(job.id),
          });
        }
      }
      template.push(
        { type: 'separator' },
        { label: 'بدء القائمة / Start queue', click: () => engine?.setQueueRunning(true) },
        { label: 'إيقاف القائمة / Stop queue', click: () => engine?.setQueueRunning(false) },
        { type: 'separator' },
        { label: 'Exit / إنهاء البرنامج', click: () => app.quit() },
      );
      tray.setContextMenu(Menu.buildFromTemplate(template));
    };

    rebuildTrayMenu();
    tray.on('click', showOrRestore);

    let lastSync = 0;
    let pending = false;
    engine?.onUpdate(() => {
      // Rebuilding icons/menus on every tick is wasteful; coalesce to 400ms.
      const now = Date.now();
      if (now - lastSync < 400) {
        if (pending) return;
        pending = true;
        setTimeout(() => {
          pending = false;
          lastSync = Date.now();
          syncDownloadTrays();
          rebuildTrayMenu();
        }, 400);
        return;
      }
      lastSync = now;
      syncDownloadTrays();
      rebuildTrayMenu();
    });
  } catch {
    tray = null;
  }
}

/**
 * Reads the configured `latest.json`, offers a newer build and — only after the
 * user agrees — downloads it and starts the installer in silent mode.
 */
/** SHA-256 of a local file, as a hex string. */
function fileSha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/** The cached installer path for a published version. */
function updateInstallerPath(version: string): string {
  return path.join(app.getPath('temp'), `Mobdi-Setup-${version}.exe`);
}

/** Returns the cached installer when it exists and still matches its SHA-256. */
async function cachedUpdateInstaller(manifest: UpdateManifest): Promise<string | null> {
  const target = updateInstallerPath(manifest.version);
  if (!fs.existsSync(target)) return null;
  try {
    if (!manifest.sha256 || (await fileSha256(target)) === manifest.sha256) return target;
  } catch {
    /* damaged cache: remove and download again */
  }
  await fs.promises.rm(target, { force: true }).catch(() => undefined);
  return null;
}

/** A small, visible download window (like a download manager's progress box). */
function createUpdateDownloadWindow(arabic: boolean): BrowserWindow {
  const window = new BrowserWindow({
    width: 560,
    height: 248,
    frame: true,
    resizable: false,
    minimizable: true,
    maximizable: false,
    show: false,
    title: arabic ? 'تحديث مبدع' : 'Mobdi update',
    backgroundColor: '#0b1020',
    autoHideMenuBar: true,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.setMenuBarVisibility(false);
  const heading = arabic ? 'تنزيل تحديث مبدع' : 'Downloading a Mobdi update';
  const hint = arabic
    ? 'سيبدأ المثبّت تلقائيًا بعد اكتمال التنزيل، وستُغلق نافذة التنزيل.'
    : 'The installer will start automatically when the download finishes.';
  const html = `<!doctype html><html dir="${arabic ? 'rtl' : 'ltr'}" lang="${arabic ? 'ar' : 'en'}"><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%;background:#0b1020;color:#eaf6ff;font-family:"Segoe UI",Tahoma,Arial,sans-serif}
    .wrap{padding:18px 22px;display:flex;flex-direction:column;gap:10px}
    .title{font-size:15px;font-weight:700;color:#8ce9ff}
    .file{font-size:11px;color:#9fb6d9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .bar{height:14px;border-radius:8px;background:rgba(56,189,248,.16);overflow:hidden;border:1px solid rgba(120,200,255,.25)}
    #fill{height:100%;width:0;background:linear-gradient(90deg,#22d3ee,#a855f7);box-shadow:0 0 14px rgba(34,211,238,.7);transition:width .15s linear}
    .meta{display:flex;justify-content:space-between;font-size:11px;color:#c9dcff;direction:ltr}
    .hint{font-size:10.5px;color:#93a9c9;line-height:1.5;margin-top:2px}
  </style></head><body><div class="wrap">
    <div class="title">${heading}</div>
    <div class="file" id="file"></div>
    <div class="bar"><div id="fill"></div></div>
    <div class="meta"><span id="pct">0%</span><span id="speed"></span></div>
    <div class="hint">${hint}</div>
  </div><script>
    window.setFile=function(name){document.getElementById('file').textContent=name};
    window.update=function(p,r,t,s){
      document.getElementById('fill').style.width=Math.max(0,Math.min(100,p))+'%';
      document.getElementById('pct').textContent=p.toFixed(1)+'%';
      var size=t>0?((r/1048576).toFixed(1)+' / '+(t/1048576).toFixed(1)+' MB'):((r/1048576).toFixed(1)+' MB');
      document.getElementById('speed').textContent=size+(s>0?'   ·   '+(s/1048576).toFixed(1)+' MB/s':'');
    };
  </script></body></html>`;
  void window.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`);
  window.once('ready-to-show', () => {
    if (window.isDestroyed()) return;
    window.show();
    window.focus();
  });
  return window;
}

/**
 * Downloads the installer with a visible progress window. The user can close the
 * window to cancel. Returns 'done', 'cancelled' or 'failed'.
 */
async function downloadUpdateVisibly(
  manifest: UpdateManifest,
  target: string,
  arabic: boolean,
): Promise<'done' | 'cancelled' | 'failed'> {
  const window = createUpdateDownloadWindow(arabic);
  const partial = `${target}.part`;
  const controller = new AbortController();
  let cancelled = false;
  let finishing = false;
  window.on('closed', () => {
    if (finishing) return;
    cancelled = true;
    controller.abort();
  });
  const fileName = path.basename(target);
  try {
    const response = await proxiedFetch(manifest.url, { signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    if (!window.isDestroyed()) {
      await window.webContents.executeJavaScript(`window.setFile(${JSON.stringify(fileName)})`).catch(() => undefined);
    }
    const total = Number(response.headers.get('content-length') ?? 0);
    let received = 0;
    let lastPush = 0;
    const started = Date.now();
    const source = Readable.fromWeb(response.body as never);
    source.on('data', (chunk: Buffer) => {
      received += chunk.length;
      const now = Date.now();
      if (now - lastPush < 120) return;
      lastPush = now;
      if (window.isDestroyed()) return;
      const percent = total > 0 ? Math.min(100, (received / total) * 100) : 0;
      const speed = received / Math.max(0.2, (now - started) / 1000);
      void window.webContents
        .executeJavaScript(`window.update(${percent.toFixed(2)},${received},${total},${Math.round(speed)})`)
        .catch(() => undefined);
    });
    await pipeline(source, fs.createWriteStream(partial));
    if (cancelled) {
      await fs.promises.rm(partial, { force: true }).catch(() => undefined);
      return 'cancelled';
    }
    if (manifest.sha256) {
      const actual = await fileSha256(partial);
      if (actual !== manifest.sha256) throw new Error('checksum mismatch');
    }
    await fs.promises.rename(partial, target);
    finishing = true;
    if (!window.isDestroyed()) {
      void window.webContents
        .executeJavaScript(`window.update(100,${received},${Math.max(total, received)},0)`)
        .catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 350));
      window.destroy();
    }
    appendLog(`update: downloaded ${manifest.version} (${Math.round(received / 1024 / 1024)} MB)`);
    return 'done';
  } catch (error) {
    finishing = true;
    if (!window.isDestroyed()) window.destroy();
    await fs.promises.rm(partial, { force: true }).catch(() => undefined);
    if (cancelled) {
      appendLog('update: download cancelled by the user');
      return 'cancelled';
    }
    appendLog(`update download failed: ${error instanceof Error ? error.message : String(error)}`);
    await dialog.showMessageBox({
      type: 'error',
      title: 'مبدع | Mobdi',
      message: arabic ? 'تعذّر تنزيل التحديث.' : 'The update could not be downloaded.',
      detail: error instanceof Error ? error.message : String(error),
      buttons: [arabic ? 'موافق' : 'OK'],
      noLink: true,
    });
    return 'failed';
  }
}

/**
 * Starts the downloaded installer **visibly** (no /S); it installs and, because
 * `runAfterFinish` is on, launches Mobdi again when it finishes.
 */
function launchUpdateInstaller(installer: string): void {
  appendLog(`update: starting installer ${installer}`);
  try {
    const child = spawn(installer, [], { detached: true, stdio: 'ignore' });
    child.once('spawn', () => {
      setTimeout(() => app.quit(), 400);
    });
    child.once('error', (error) => {
      appendLog(`update installer failed to start: ${error.message}`);
    });
    child.unref();
  } catch (error) {
    appendLog(`update installer failed to start: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function checkForUpdates(silent: boolean): Promise<void> {
  if (!engine) return;
  const arabic = engine.getSettings().language === 'ar';
  const say = async (message: string, detail = ''): Promise<void> => {
    await dialog.showMessageBox({
      type: 'info',
      title: 'مبدع | Mobdi',
      message,
      detail,
      buttons: [arabic ? 'موافق' : 'OK'],
      noLink: true,
    });
  };
  const feed = engine.getOptions().general.updateUrl;
  if (!feed) {
    if (!silent) {
      await say(
        arabic ? 'لم يتم ضبط رابط التحديث.' : 'No update feed is configured.',
        arabic ? 'أضفه في: الخيارات ← عام.' : 'Set it in Options → General.',
      );
    }
    return;
  }
  let text = '';
  try {
    // GitHub's release feed needs its API media type; a hand-hosted latest.json
    // does not care about the extra header.
    const github = /api\.github\.com/i.test(feed);
    const response = await proxiedFetch(feed, {
      headers: {
        'cache-control': 'no-cache',
        ...(github ? { accept: 'application/vnd.github+json' } : {}),
      },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
  } catch (error) {
    if (!silent) {
      await say(
        arabic ? 'تعذّر التحقق من التحديثات.' : 'Could not check for updates.',
        error instanceof Error ? error.message : String(error),
      );
    }
    return;
  }
  const manifest = parseUpdateManifest(text);
  if (!manifest) {
    if (!silent) await say(arabic ? 'ملف التحديث غير صالح.' : 'The update manifest is invalid.');
    return;
  }
  if (!isNewerVersion(app.getVersion(), manifest.version)) {
    if (!silent) {
      await say(
        arabic ? 'أنت تستخدم أحدث إصدار.' : 'You are on the latest version.',
        `${app.getVersion()} → ${manifest.version}`,
      );
    }
    return;
  }
  // If a previous download already finished, offer to install it; otherwise
  // ask first and then show the download progress in a visible window.
  const cached = await cachedUpdateInstaller(manifest);
  if (cached) {
    const ready = await dialog.showMessageBox({
      type: 'info',
      title: 'مبدع | Mobdi',
      message: arabic
        ? `تحديث جاهز للتثبيت: الإصدار ${manifest.version}`
        : `Update ready to install: version ${manifest.version}`,
      detail: `${manifest.notes ?? ''}${manifest.notes ? '\n\n' : ''}${
        arabic
          ? `الإصدار الحالي: ${app.getVersion()}\nسيُفتح المثبّت الآن، ويُغلق مبدع، ويعمل تلقائيًا بعد التثبيت.`
          : `Current version: ${app.getVersion()}\nThe installer opens now, Mobdi closes, and it starts automatically when the update finishes.`
      }`,
      buttons: arabic ? ['تثبيت الآن', 'لاحقًا'] : ['Install now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (ready.response === 0) launchUpdateInstaller(cached);
    return;
  }

  const answer = await dialog.showMessageBox({
    type: 'info',
    title: 'مبدع | Mobdi',
    message: arabic
      ? `يوجد تحديث جديد: الإصدار ${manifest.version}`
      : `A new update is available: version ${manifest.version}`,
    detail: `${manifest.notes ?? ''}${manifest.notes ? '\n\n' : ''}${
      arabic
        ? `الإصدار الحالي: ${app.getVersion()}\nهل تريد تنزيله؟ سيبدأ التثبيت تلقائيًا بعد اكتمال التنزيل.`
        : `Current version: ${app.getVersion()}\nDownload it now? The installer starts automatically when the download finishes.`
    }`,
    buttons: arabic ? ['تنزيل', 'لاحقًا'] : ['Download', 'Later'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (answer.response !== 0) return;

  const target = updateInstallerPath(manifest.version);
  const result = await downloadUpdateVisibly(manifest, target, arabic);
  if (result === 'done') launchUpdateInstaller(target);
}

async function boot(): Promise<void> {
  app.setAppUserModelId('com.mobdi.downloadmanager');

  const stateDir = path.join(app.getPath('userData'), 'engine');
  engine = new DownloadEngine({
    stateDir,
    ffmpegPath: resolveFfmpeg(),
    // Site videos (YouTube, Facebook, TikTok, …) go through yt-dlp, which is
    // shipped next to FFmpeg in release builds.
    ytDlpPath: resolveYtDlp(),
    log: appendLog,
  });
  await engine.init();
  // One folder per file category under the download root, created on boot when
  // the root exists (Downloads, or whatever Save To currently points at).
  void engine.ensureCategoryDirs();
  // The saved proxy (or the OS proxy for "system") applies to engine traffic;
  // the update listener re-reads it whenever Options changes.
  await applyProxySettings();
  engine.onUpdate(() => void applyProxySettings());
  // The playlist queue keeps its own file, workers and retries.
  // The torrent client is its own daemon: aria2 handles the protocol and disk,
  // the window only ever talks to this control plane.
  torrent = new TorrentEngine({
    binaryPath: resolveAria2(),
    stateDir: path.join(stateDir, 'torrent'),
    defaultDir: app.getPath('downloads'),
  });
  // The torrent daemon loads its saved aria2 session in the background: a large
  // session can take minutes to restore, and awaiting it here held the bridge
  // (and therefore the window) back — the UI then sat on "Connecting to the
  // local bridge…" until it gave up with "bridge offline".
  void torrent.init().catch((error: unknown) => {
    appendLog(`torrent init failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  playlist = new PlaylistRunner({
    storePath: path.join(stateDir, 'playlists.json'),
    environment: () =>
      engine?.playlistEnvironment() ?? {
        ytDlpPath: '',
        ffmpegPath: 'ffmpeg',
        tempRoot: path.join(stateDir, 'parts'),
        defaultDir: app.getPath('downloads'),
      },
  });
  if (!engine.getOptions().general.extensionToken) {
    try {
      engine.setOptions({ general: { extensionToken: crypto.randomBytes(24).toString('hex') } } as unknown as Partial<import('../core/types').Options>);
    } catch {
      /* token generation is best-effort */
    }
  }
  engine.onCompleted((job) => {
    void applyCompletion(job).catch(() => undefined);
    runAntivirus(job);
    // "تم التحميل" is its own window: nothing is raised behind it, the main
    // window is left exactly as the user left it. A queue download finishes
    // silently — the tables mark it completed and no popup interrupts.
    if (!isSilentCompletion(job) && engine?.getSettings().showCompleteDialog !== false) openCompleteWindow(job);
  });
  // A queue with an "after the queue" action finishes into a countdown the
  // user can cancel before anything happens to the machine.
  engine.onQueueDone(({ queue, action }) => {
    void runQueueFinish(queue, action).catch(() => undefined);
  });
  engine.onPostActions((post) => {
    void applyPostActions(post).catch(() => undefined);
  });
  applyStartupSettings();
  engine.onUpdate(() => applyStartupSettings());

  // Show the download window as soon as a download starts. Jobs that were already
  // running when the app booted are left alone, and a running job is opened once
  // per run so pause/resume does not spam windows.
  const liveStates = new Set(['downloading', 'connecting']);
  const openedForRun = new Set<string>();
  let primed = false;
  engine.onUpdate((snapshot) => {
    try {
      const seen = new Set<string>();
    for (const job of snapshot.jobs) {
      seen.add(job.id);
      const live = liveStates.has(job.status);
      if (!live) {
        openedForRun.delete(job.id);
        // A finished download closes its own progress window; the completion
        // dialog then takes over in the main window.
        if (planCompletion(job, engine?.getSettings()).closeProgress) {
          const finished = progressWindows.get(job.id);
          if (finished && !finished.isDestroyed()) finished.close();
        }
        continue;
      }
      if (!primed || openedForRun.has(job.id) || !bridge?.origin) continue;
      openedForRun.add(job.id);
      // Queue runs open hidden behind their own tray icon; a click opens in front.
      // Without a notification area there would be no way back, so the window
      // is shown normally instead.
      openProgressWindow(job.id, { background: job.queueStarted === true && Boolean(tray) });
    }
    // A cancelled/removed job takes its progress window down with it; the
    // matching per-download tray badge disappears on the same update.
    for (const [id, window] of [...progressWindows]) {
      if (!seen.has(id) && window && !window.isDestroyed()) window.close();
    }
    for (const id of [...openedForRun]) if (!seen.has(id)) openedForRun.delete(id);
    primed = true;
    } catch (error) {
      console.error('[mobdi] progress-window sync failed:', error);
    }
  });

  // ---------------------------------------------------------- taskbar progress
  // Every active download window, and the main window when no separate progress
  // window is open, mirrors its transfer on the Windows taskbar.
  const taskbarPushed = new Map<string, number>();
  const taskbarIconKey = new Map<string, string>();
  const baseTaskbarIcon = nativeImage.createFromPath(path.join(iconsDir, 'mobdi-256.png'));
  const baseTrayIcon = nativeImage.createFromPath(path.join(iconsDir, 'tray.ico'));
  const tintedIcons = new Map<string, Electron.NativeImage>();

  /**
   * The base icon with a bottom-to-top translucent fill clipped to its own
   * silhouette. The fill level rises with the ratio; a bright line marks the
   * rising edge so the direction is obvious even at small taskbar sizes.
   */
  const tintedTaskbarIcon = (ratio: number, mode: 'normal' | 'paused' | 'error'): Electron.NativeImage => {
    const safeRatio = Math.min(1, Math.max(0, ratio));
    const bucket = Math.round(safeRatio * 50);
    const key = `${mode}:${bucket}`;
    const cached = tintedIcons.get(key);
    if (cached) return cached;
    const colour = mode === 'error' ? [244, 63, 94] : mode === 'paused' ? [234, 179, 8] : [34, 211, 238];
    const size = baseTaskbarIcon.getSize();
    const bitmap = Buffer.from(baseTaskbarIcon.toBitmap());
    const fillHeight = Math.round(size.height * safeRatio);
    const fillY = size.height - fillHeight;
    for (let y = 0; y < size.height; y += 1) {
      if (y < fillY) continue;
      const depth = y - fillY;
      const topEdge = depth < 2;
      // Clearer at the rising edge, lighter near the bottom.
      const fillAlpha = topEdge ? 0.8 : 0.55 + 0.18 * (1 - depth / Math.max(1, fillHeight));
      const bright = topEdge ? [255, 255, 255] : colour;
      for (let x = 0; x < size.width; x += 1) {
        const index = (y * size.width + x) * 4;
        if (bitmap[index + 3] === 0) continue;
        bitmap[index] = Math.round(bitmap[index] * (1 - fillAlpha) + bright[2] * fillAlpha);
        bitmap[index + 1] = Math.round(bitmap[index + 1] * (1 - fillAlpha) + bright[1] * fillAlpha);
        bitmap[index + 2] = Math.round(bitmap[index + 2] * (1 - fillAlpha) + bright[0] * fillAlpha);
      }
    }
    if (tintedIcons.size > 120) tintedIcons.clear();
    const image = nativeImage.createFromBitmap(bitmap, { width: size.width, height: size.height });
    tintedIcons.set(key, image);
    return image;
  };

  const pushTaskbar = (
    key: string,
    win: BrowserWindow | null | undefined,
    progress: number,
    mode: 'normal' | 'indeterminate' | 'paused' | 'error' | 'none',
  ): void => {
    if (!win || win.isDestroyed()) return;
    const now = Date.now();
    if (mode !== 'none' && now - (taskbarPushed.get(key) ?? 0) < 150) return;
    taskbarPushed.set(key, now);
    try {
      // No Windows bar: the fill is drawn into the icons themselves.
      win.setProgressBar(-1);
      if (mode === 'none') {
        if (!baseTaskbarIcon.isEmpty()) {
          win.setIcon(baseTaskbarIcon);
          win.setOverlayIcon(null, '');
        }
        if (key === 'main' && tray && !tray.isDestroyed() && !baseTrayIcon.isEmpty()) tray.setImage(baseTrayIcon);
        taskbarIconKey.delete(key);
        return;
      }
      const ratio = mode === 'indeterminate' ? 0.5 : Math.min(1, Math.max(0, progress));
      const bucket = Math.round(ratio * 50);
      const iconKey = `${mode}:${bucket}`;
      if (taskbarIconKey.get(key) === iconKey) return;
      taskbarIconKey.set(key, iconKey);
      const image = tintedTaskbarIcon(ratio, mode === 'indeterminate' ? 'normal' : mode);
      const description = `Mobdi — ${Math.round(ratio * 100)}%${mode === 'paused' ? ' (paused)' : mode === 'error' ? ' (error)' : ''}`;
      // The full wash is for an unpinned live button; the overlay covers pinned
      // buttons, where Windows keeps the shortcut artwork. The main tray shows
      // the same fill at full size.
      win.setIcon(image);
      win.setOverlayIcon(image, description);
      if (key === 'main' && tray && !tray.isDestroyed()) tray.setImage(image);
    } catch {
      /* the window went away between the check and the call */
    }
  };
  const ratioOf = (jobs: DownloadJob[]): { ratio: number; known: boolean; done: number; total: number } => {
    const total = jobs.reduce((sum, job) => sum + Math.max(0, job.size), 0);
    const done = jobs.reduce((sum, job) => sum + Math.max(0, job.downloaded), 0);
    return { ratio: total > 0 ? Math.min(1, Math.max(0, done / total)) : 0, known: total > 0, done, total };
  };

  engine.onUpdate((snapshot) => {
    try {
      for (const job of snapshot.jobs) {
        const win = progressWindows.get(job.id);
        if (!win || win.isDestroyed()) continue;
        const ratio = job.size > 0 ? Math.min(1, Math.max(0, job.downloaded / job.size)) : 0;
        if (job.status === 'downloading' || job.status === 'connecting') {
          pushTaskbar(`job:${job.id}`, win, job.size > 0 ? ratio : 2, job.size > 0 ? 'normal' : 'indeterminate');
        } else if (job.status === 'paused' || job.status === 'queued') {
          pushTaskbar(`job:${job.id}`, win, ratio, 'paused');
        } else if (job.status === 'failed') {
          pushTaskbar(`job:${job.id}`, win, ratio > 0 ? ratio : 1, 'error');
        } else if (job.status === 'completed' || job.status === 'canceled') {
          pushTaskbar(`job:${job.id}`, win, 0, 'none');
        }
      }

      // The main taskbar button always carries the overall transfer, even while
      // a separate progress window is open (possibly hidden in the tray).
      const active = snapshot.jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting');
      const paused = snapshot.jobs.filter((job) => job.status === 'paused' || job.status === 'queued');
      const failed = snapshot.jobs.filter((job) => job.status === 'failed');
      if (active.length > 0) {
        const sum = ratioOf(active);
        pushTaskbar('main', mainWindow, sum.known ? sum.ratio : 2, sum.known ? 'normal' : 'indeterminate');
      } else if (paused.length > 0) {
        pushTaskbar('main', mainWindow, ratioOf(paused).ratio, 'paused');
      } else if (failed.length > 0) {
        const sum = ratioOf(failed);
        pushTaskbar('main', mainWindow, sum.done > 0 ? sum.ratio : 1, 'error');
      } else {
        pushTaskbar('main', mainWindow, 0, 'none');
      }
    } catch (error) {
      console.error('[mobdi] taskbar progress sync failed:', error);
    }
  });

  // Keep the tray tooltip reporting live progress while the window is hidden.
  let lastTray = 0;
  engine.onUpdate((snapshot) => {
    if (!tray) return;
    const now = Date.now();
    if (now - lastTray < 900) return;
    lastTray = now;
    const active = snapshot.jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting');
    if (active.length === 0) {
      tray.setToolTip('مبدع | Mobdi');
      return;
    }
    const first = active[0];
    const percent = first.size > 0 ? ((first.downloaded / first.size) * 100).toFixed(1) : '0.0';
    tray.setToolTip(`مبدع | Mobdi — ${percent}% · ${active.length} active`);
  });

  bridge = await startBridge({
    engine,
    playlist: playlist ?? undefined,
    torrent: torrent ?? undefined,
    staticDir: distDir,
    log: appendLog,
    host: {
      openPath: (target) => shell.openPath(target),
      openWith: (target) => {
        spawn('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', target], { detached: true, stdio: 'ignore' }).unref();
      },
      showItemInFolder: (target) => shell.showItemInFolder(target),
      pickSavePath: async (initialPath) => {
        const result = await dialog.showSaveDialog({
          defaultPath: initialPath || app.getPath('downloads'),
          title: 'Save download as',
        });
        return result.canceled || !result.filePath ? null : result.filePath;
      },
      onDuplicate: (conflict) => {
        showMainWindow();
        mainWindow?.webContents.send('mobdi:duplicate', conflict);
      },
      onActive: (jobId) => openProgressWindow(jobId),
      onIntercept: ({ url, filename, headers, audioUrl, format }) => {
        // Keep the browser's Cookie/Referer/UA so the confirmation dialog can
        // hand them back when it creates the job. Bounded, short-lived.
        if (headers && Object.keys(headers).length > 0) {
          pendingHandoffHeaders.set(url, headers);
          if (pendingHandoffHeaders.size > 32) {
            const oldest = pendingHandoffHeaders.keys().next().value;
            if (oldest) pendingHandoffHeaders.delete(oldest);
          }
        }
        // A download that is waiting for a refreshed address takes this link as
        // its new address; no second download is started for it.
        if (deliverRefreshCapture(url, headers ?? {})) return;
        // The user always confirms in its own "معلومات ملف التحميل" window;
        // the main window is neither shown nor raised for an intercepted link.
        openFileInfoWindow({ url, filename, audioUrl, format });
      },
      // The extension's "Download this video" button: open the video dialog on
      // that page, where every quality, the audio and the subtitles are listed.
      onVideoPage: ({ url, formatId }) => openFileInfoWindow({ url, formatId }),
      headersForUrl: (url) => pendingHandoffHeaders.get(url),
      pickDirectory: async (initialPath) => {
        const result = await dialog.showOpenDialog({
          defaultPath: initialPath || app.getPath('downloads'),
          title: 'Choose download folder',
          properties: ['openDirectory', 'createDirectory'],
        });
        return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
      },
    },
  });

  const bridgeInfo = path.join(stateDir, 'bridge.json');
  try {
    fs.writeFileSync(bridgeInfo, JSON.stringify({ port: bridge.port, token: engine.getOptions().general.extensionToken, pid: process.pid }));
  } catch {
    /* the native host falls back to the default port */
  }
  // The tray and the window come first: registering the browser's native host
  // spawns a handful of `reg` processes, and that work used to sit between the
  // bridge and the first painted window.
  createTray();
  createWindow({ hidden: startupLaunch || engine.getOptions().general.startMinimized });
  // A quiet check on every launch: no UI unless a newer release exists, and no
  // daily cache — restarting the app later the same day checks again.
  if (engine.getOptions().general.updateUrl) {
    setTimeout(() => void checkForUpdates(true), 6000).unref?.();
  }
  registerNativeHost();
  appendLog(`boot complete; bridge=${bridge?.origin ?? 'none'}${startupLaunch ? ' (startup)' : ''}`);

  startClipboardWatch();
  void openFromArguments(process.argv);
  booted = true;
}

/*
 * "معلومات ملف التحميل" and "تم التحميل" are real top-level windows of their own:
 * no parent, no modal host, so neither the main window nor the browser can pull
 * them behind anything, and each one owns a taskbar button.
 */
const fileInfoWindows = new Map<string, BrowserWindow>();
const completeWindows = new Map<string, BrowserWindow>();
/** Standalone "تحديث عنوان التحميل" windows, one per download. */
const refreshWindows = new Map<string, BrowserWindow>();

/** Identity of a link for window reuse (fragment ignored, like the duplicate guard). */
function linkKey(value: string): string {
  const clean = value.trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return clean;
  }
}

/**
 * Dialog windows are created hidden and only revealed once the renderer has
 * reported the fitted content height, so they never flash at a padded size.
 */
const dialogReveals = new WeakMap<BrowserWindow, () => void>();
/** Dialog windows hug their form, so their fitted height may go below the
 *  progress window's 260px floor. */
const dialogWindows = new WeakSet<BrowserWindow>();

function armDialogReveal(window: BrowserWindow): void {
  dialogWindows.add(window);
  let done = false;
  const reveal = () => {
    if (done) return;
    done = true;
    dialogReveals.delete(window);
    if (!window.isDestroyed()) surfaceWindow(window);
  };
  dialogReveals.set(window, reveal);
  const timer = setTimeout(reveal, 700);
  if (typeof timer.unref === 'function') timer.unref();
  window.once('closed', () => {
    done = true;
    clearTimeout(timer);
    dialogReveals.delete(window);
  });
}

/** Opens (or raises) the standalone Download File Info window for one link. */
function openFileInfoWindow(request: {
  url: string;
  filename?: string;
  /** Audio URL of a video-only rendition; the dialog muxes it with FFmpeg. */
  audioUrl?: string;
  format?: 'mp4' | 'mkv';
  /** Quality picked from the extension's menu; the dialog starts on it. */
  formatId?: string;
}): BrowserWindow {
  const key = linkKey(request.url);
  const existing = key ? fileInfoWindows.get(key) : undefined;
  if (existing && !existing.isDestroyed()) {
    surfaceWindow(existing);
    return existing;
  }

  // Phase 1 of the new global theme: a transparent frameless window whose
  // rounded glass card carries a cyan→purple gradient border and glow.
  const window = new BrowserWindow({
    width: 740,
    height: 700,
    minWidth: 564,
    minHeight: 180,
    frame: false,
    resizable: false,
    maximizable: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    show: false,
    skipTaskbar: false,
    title: 'معلومات ملف التحميل — مبدع | Mobdi',
    icon: path.join(iconsDir, 'mobdi-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: windowArguments(),
    },
  });

  const query: Record<string, string> = { view: 'fileinfo', url: request.url };
  if (request.filename) query.filename = request.filename;
  if (request.formatId) query.quality = request.formatId;
  if (request.audioUrl) query.audioUrl = request.audioUrl;
  if (request.format) query.format = request.format;
  void window.loadFile(path.join(distDir, 'index.html'), { query });
  armDialogReveal(window);
  console.info('[mobdi dialog] file info opened', request.url);
  window.on('closed', () => {
    console.info('[mobdi dialog] file info closed', request.url);
    if (key && fileInfoWindows.get(key) === window) fileInfoWindows.delete(key);
  });
  if (key) fileInfoWindows.set(key, window);
  return window;
}

/** Opens (or raises) the standalone "تم التحميل" window for one finished job. */
function openCompleteWindow(job: DownloadJob): BrowserWindow {
  const existing = completeWindows.get(job.id);
  if (existing && !existing.isDestroyed()) {
    surfaceWindow(existing);
    return existing;
  }

  const window = new BrowserWindow({
    width: 480,
    height: 420,
    minWidth: 440,
    minHeight: 260,
    frame: false,
    resizable: true,
    maximizable: false,
    backgroundColor: '#00000000',
    transparent: true,
    hasShadow: false,
    show: false,
    skipTaskbar: false,
    title: `تم التحميل — ${job.filename}`,
    icon: path.join(iconsDir, 'mobdi-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: windowArguments(),
    },
  });

  void window.loadFile(path.join(distDir, 'index.html'), { query: { view: 'complete', job: job.id } });
  armDialogReveal(window);
  console.info('[mobdi dialog] complete opened', job.filename);
  window.on('closed', () => {
    console.info('[mobdi dialog] complete closed', job.filename);
    if (completeWindows.get(job.id) === window) completeWindows.delete(job.id);
  });
  completeWindows.set(job.id, window);
  return window;
}

/**
 * Opens (or raises) the standalone "تحديث عنوان التحميل" window. It has its own
 * taskbar button, minimizes and closes like a normal window, and is fitted to
 * its form by the renderer (`mobdi:fit`), so no empty strip sits under the
 * action row.
 */
function openRefreshWindow(jobId: string): BrowserWindow {
  const existing = refreshWindows.get(jobId);
  if (existing && !existing.isDestroyed()) {
    surfaceWindow(existing);
    return existing;
  }

  const job = engine?.getJob(jobId);
  // Phase 1: the refresh dialog floats as the same transparent glass card.
  const window = new BrowserWindow({
    width: 740,
    height: 600,
    minWidth: 544,
    minHeight: 200,
    frame: false,
    resizable: false,
    maximizable: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    show: false,
    skipTaskbar: false,
    title: job ? `تحديث عنوان التحميل — ${job.filename}` : 'تحديث عنوان التحميل — مبدع | Mobdi',
    icon: path.join(iconsDir, 'mobdi-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: windowArguments(),
    },
  });

  void window.loadFile(path.join(distDir, 'index.html'), { query: { view: 'refresh', job: jobId } });
  armDialogReveal(window);
  console.info('[mobdi dialog] refresh address opened', jobId);
  window.on('closed', () => {
    console.info('[mobdi dialog] refresh address closed', jobId);
    endRefreshWait(window);
    if (refreshWindows.get(jobId) === window) refreshWindows.delete(jobId);
  });
  refreshWindows.set(jobId, window);
  return window;
}

ipcMain.on('mobdi:refresh', (_event, jobId: string) => {
  if (typeof jobId === 'string' && jobId) openRefreshWindow(jobId);
});

/**
 * The refresh dialog's "التقاط من المتصفح" action: the newest hand-off the
 * browser made for that host (exact link first), so an expired address can be
 * replaced with the one the site served this time.
 */
ipcMain.handle('mobdi:refresh-headers', (_event, url: string) => {
  const target = typeof url === 'string' ? url : '';
  const exact = pendingHandoffHeaders.get(target);
  if (exact) return { url: target, headers: exact };
  let host = '';
  try {
    host = new URL(target).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (!host) return null;
  let newest: { url: string; headers: Record<string, string> } | null = null;
  for (const [entryUrl, headers] of pendingHandoffHeaders) {
    try {
      if (new URL(entryUrl).hostname.toLowerCase() === host) newest = { url: entryUrl, headers };
    } catch {
      /* an unparsable entry is simply skipped */
    }
  }
  return newest;
});

/**
 * «موافق» in the refresh dialog: open the page the download came from, then
 * wait for the browser to hand back the file's new address.
 */
ipcMain.handle('mobdi:refresh-wait', async (event, jobId: string): Promise<{ ok: boolean }> => {
  const job = typeof jobId === 'string' ? engine?.getJob(jobId) : undefined;
  if (!job) return { ok: false };
  const page = refreshPageUrl(job);
  try {
    await shell.openExternal(page);
  } catch {
    return { ok: false };
  }
  refreshWait = {
    jobId: job.id,
    filename: job.filename,
    hosts: [hostOf(job.url), hostOf(page)].filter((value, index, all) => Boolean(value) && all.indexOf(value) === index),
    window: BrowserWindow.fromWebContents(event.sender) ?? null,
  };
  // Only a link copied *after* this point is the new address; a stale clipboard
  // value must never be mistaken for it (the user may copy the fresh one now).
  lastClipboard = clipboard.readText().trim();
  console.info('[mobdi refresh] waiting for a new address', job.filename, page);
  return { ok: true };
});

/** «إيقاف الإنتظار»: the browser link is no longer expected. */
ipcMain.on('mobdi:refresh-cancel-wait', (event) => {
  endRefreshWait(BrowserWindow.fromWebContents(event.sender) ?? undefined);
});

/* Browser extension wizard: what to offer and the three actions behind it. */
ipcMain.handle('mobdi:extension-info', () => ({
  folder: extensionFolder(),
  browsers: browserCandidates().map(({ id, name }) => ({ id, name })),
}));

ipcMain.handle('mobdi:extension-open-folder', async () => {
  const folder = extensionFolder();
  if (!folder) return { ok: false, folder: null };
  try {
    const error = await shell.openPath(folder);
    return { ok: !error, folder };
  } catch {
    return { ok: false, folder };
  }
});

ipcMain.handle('mobdi:extension-copy-path', () => {
  const folder = extensionFolder();
  if (folder) clipboard.writeText(folder);
  return { ok: Boolean(folder), folder };
});

ipcMain.handle('mobdi:extension-open-page', (_event, id: string) => {
  const candidate = browserCandidates().find((entry) => entry.id === id);
  if (!candidate) return { ok: false };
  const target = candidate.id === 'firefox' ? 'about:debugging#/runtime/this-firefox' : 'chrome://extensions/';
  try {
    spawn(candidate.exe, [target], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

ipcMain.on('mobdi:copy-text', (_event, text: string) => {
  if (typeof text === 'string' && text) clipboard.writeText(text);
});

/**
 * Starts a real Windows file drag from the "تم التحميل" dialog, so the finished
 * file can be dropped on the desktop or any folder — Explorer performs the move.
 */
ipcMain.on('mobdi:start-drag', (event, file: string) => {
  if (typeof file !== 'string' || !file || !fs.existsSync(file)) return;
  try {
    const icon = nativeImage.createFromPath(path.join(iconsDir, 'mobdi-128.png'));
    event.sender.startDrag({ file, icon: icon.isEmpty() ? undefined : icon } as Electron.Item);
  } catch (error) {
    appendLog(`drag failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

ipcMain.handle('mobdi:app-version', () => app.getVersion());

ipcMain.handle('mobdi:check-updates', async () => {
  await checkForUpdates(false);
  return { ok: true };
});

ipcMain.on('mobdi:progress', (_event, jobId: string) => {
  if (typeof jobId === 'string' && jobId) openProgressWindow(jobId);
});

ipcMain.on('mobdi:aux', (_event, view: string) => {
  if (view === 'options' || view === 'queues') openAuxWindow(view);
});

/** The BitTorrent client window (toolbar's Torrents button). */
function openTorrentWindow(): BrowserWindow {
  const existing = auxWindows.get('torrent');
  if (existing && !existing.isDestroyed()) {
    surfaceWindow(existing);
    return existing;
  }

  const window = new BrowserWindow({
    width: 960,
    height: 680,
    minWidth: 860,
    minHeight: 560,
    frame: false,
    resizable: true,
    backgroundColor: '#00000000',
    transparent: true,
    hasShadow: false,
    show: false,
    title: 'Torrents — Mobdi',
    icon: path.join(iconsDir, 'mobdi-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: windowArguments(),
    },
  });

  void window.loadFile(path.join(distDir, 'index.html'), { query: { view: 'torrent' } });
  window.once('ready-to-show', () => {
    centerOverMain(window);
    surfaceWindow(window);
  });
  window.on('closed', () => auxWindows.delete('torrent'));
  auxWindows.set('torrent', window);
  return window;
}

ipcMain.on('mobdi:torrent', () => openTorrentWindow());

// A .torrent dropped from Explorer onto any Mobdi window.
ipcMain.on('mobdi:torrent-file', (_event, payload: { name?: string; data?: string }) => {
  if (!payload || typeof payload.data !== 'string' || !payload.data) return;
  const data = Buffer.from(payload.data, 'base64');
  if (data.length === 0) return;
  queueTorrentFile(typeof payload.name === 'string' && payload.name ? payload.name : 'dropped.torrent', data);
});

// The torrent window asks for the file that opened it (or was just dropped).
ipcMain.handle('mobdi:torrent-take', () => {
  const payload = pendingTorrent;
  pendingTorrent = null;
  return payload;
});

/**
 * Adds a .torrent with the choices made in the add dialog.
 *
 * aria2 refuses a second download with the same InfoHash (“InfoHash … is
 * already registered”), so a numbered copy only becomes downloadable once the
 * old entry is dropped from the list; its files stay untouched on disk.
 */
ipcMain.handle(
  'mobdi:torrent-add',
  async (
    _event,
    request?: { name?: string; data?: string; dir?: string; start?: boolean; sequential?: boolean; files?: number[]; replace?: boolean },
  ): Promise<{ status: 'added' | 'duplicate' | 'error'; name?: string; dir?: string | null; error?: string }> => {
    if (!torrent) return { status: 'error', error: 'the torrent engine is only available in the desktop app' };
    if (!request || typeof request.data !== 'string' || !request.data) return { status: 'error', error: 'ملف التورنت غير صالح' };
    if (!(await waitForTorrent())) {
      return { status: 'error', error: 'محرك التورنت لم يبدأ بعد. حاول مرة أخرى بعد لحظات. / The torrent engine is still starting.' };
    }
    const data = Buffer.from(request.data, 'base64');
    let parsed: ReturnType<typeof parseTorrentFile>;
    try {
      parsed = parseTorrentFile(data);
    } catch (error) {
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
    const infoHash = parsed.meta.infoHash.toLowerCase();
    const duplicate = torrent.state().items.find((item) => item.infoHash.toLowerCase() === infoHash) ?? null;
    let dir = typeof request.dir === 'string' && request.dir.trim() ? request.dir.trim() : undefined;
    if (duplicate) {
      if (!request.replace) return { status: 'duplicate', name: parsed.meta.name, dir: duplicate.dir };
      dir = numberedTorrentDir(dir || duplicate.dir || torrent.getSettings().defaultDir, parsed.meta.name);
      await torrent.remove(duplicate.id);
    }
    try {
      await torrent.addTorrentFile(data, request.name || 'file.torrent', {
        dir,
        start: request.start,
        sequential: request.sequential,
        selectedFiles: request.files,
      });
    } catch (error) {
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
    return { status: 'added', dir: dir ?? null };
  },
);

// The toolbar's "YouTube playlists" button (and a browser hand-off) opens it.
ipcMain.on('mobdi:playlist', (_event, url: string) => {
  openPlaylistWindow(typeof url === 'string' ? url : '');
});

// Toolbar / Ctrl+N / drop-orb "add link" also opens the standalone dialog.
ipcMain.on('mobdi:fileinfo', (_event, request: { url?: string; filename?: string } | string) => {
  const url = typeof request === 'string' ? request : request?.url ?? '';
  const filename = typeof request === 'string' ? undefined : request?.filename;
  openFileInfoWindow({ url, filename });
});

// The progress window resizes itself to fit its content when details are toggled.
ipcMain.on('mobdi:fit', (event, height: number) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || window.isMaximized() || window.isFullScreen()) return;
  if (typeof height !== 'number' || !Number.isFinite(height)) return;
  const [width] = window.getContentSize();
  const area = screen.getDisplayMatching(window.getBounds()).workArea;
  // The progress window keeps a 260px floor; a dialog window shrinks to its form.
  const floor = dialogWindows.has(window) ? 120 : 260;
  const target = Math.round(Math.min(Math.max(height, floor), area.height - 20));
  window.setContentSize(width, target);
  // First fit of a standalone dialog: now it can be shown at its real size.
  dialogReveals.get(window)?.();
});

// The renderer asks for a one-shot raise when a duplicate link is ignored.
ipcMain.on('mobdi:surface', (event) => {
  surfaceWindow(BrowserWindow.fromWebContents(event.sender));
});

// The countdown card's "إلغاء" / "تنفيذ الآن".
ipcMain.on('mobdi:countdown', (_event, choice: string) => {
  countdownAnswer?.(choice === 'run' ? 'run' : 'cancel');
});

ipcMain.on('mobdi:window', (event, action: string) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) return;
  if (action === 'minimize') window.minimize();
  if (action === 'tray') window.hide();
  if (action === 'close') {
    // The main window's close button hides to the tray so downloads and the
    // bridge keep running; progress/aux windows still close normally.
    if (window === mainWindow) window.hide();
    else window.close();
  }
});

// The tray menu "Exit" / File -> Exit item asks for a real shutdown.
ipcMain.on('mobdi:quit', () => app.quit());

if (nativeOrigin) {
  app.disableHardwareAcceleration();
  const bridgeInfoPath = path.join(app.getPath('userData'), 'engine', 'bridge.json');
  app
    .whenReady()
    .then(() => runNativeHost({
      exePath: process.execPath,
      bridgeInfoPath,
      appPath: app.isPackaged ? '' : app.getAppPath(),
    }))
    .catch(() => undefined)
    .finally(() => app.exit(0));
} else if (singleInstance) {
  app.whenReady().then(boot).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    dialog.showErrorBox('Mobdi failed to start', message);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  // The app keeps running in the notification area; only Exit really quits.
  if (!tray) app.quit();
});

app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  void (async () => {
    await playlist?.shutdown().catch(() => undefined);
    await torrent?.dispose().catch(() => undefined);
    await bridge?.close().catch(() => undefined);
    await engine?.dispose().catch(() => undefined);
    app.quit();
  })();
});

app.on('activate', () => {
  if (!booted) return;
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});