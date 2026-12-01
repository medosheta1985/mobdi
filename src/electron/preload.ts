import { contextBridge, ipcRenderer } from 'electron';

const PREFIX = '--mobdi-bridge=';
const argument = process.argv.find((value) => value.startsWith(PREFIX));
const bridgeOrigin = argument ? argument.slice(PREFIX.length) : null;
// The token the app generated for this run: the video and stream routes of the
// bridge refuse a request without it, including this app's own windows.
const TOKEN_PREFIX = '--mobdi-token=';
const tokenArgument = process.argv.find((value) => value.startsWith(TOKEN_PREFIX));
const bridgeToken = tokenArgument ? tokenArgument.slice(TOKEN_PREFIX.length) : '';

contextBridge.exposeInMainWorld('mobdi', {
  isElectron: true,
  platform: process.platform,
  bridgeOrigin,
  bridgeToken,
  windowControl: (action: 'minimize' | 'close' | 'tray') => ipcRenderer.send('mobdi:window', action),
  openProgress: (jobId: string) => ipcRenderer.send('mobdi:progress', String(jobId)),
  openAux: (view: 'options' | 'queues') => ipcRenderer.send('mobdi:aux', String(view)),
  /** Opens the YouTube playlist downloader, optionally on a given playlist. */
  openPlaylist: (url?: string) => ipcRenderer.send('mobdi:playlist', url ?? ''),
  /** Opens the BitTorrent client window. */
  openTorrent: () => ipcRenderer.send('mobdi:torrent'),
  /** Hands a dropped .torrent to the main process, which opens the add dialog. */
  addTorrentFile: (payload: { name: string; data: string }) => ipcRenderer.send('mobdi:torrent-file', payload),
  /** The .torrent that opened (or was dropped on) this window, once. */
  takeTorrentFile: () => ipcRenderer.invoke('mobdi:torrent-take'),
  /** Tells an open torrent window that a new .torrent arrived. */
  onTorrentIncoming: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('mobdi:torrent-incoming', listener);
    return () => ipcRenderer.removeListener('mobdi:torrent-incoming', listener);
  },
  /** Adds (or re-adds as a numbered copy) a torrent with the dialog's choices. */
  addTorrentRequest: (request: {
    name?: string;
    data: string;
    dir?: string;
    start?: boolean;
    sequential?: boolean;
    files?: number[];
    replace?: boolean;
  }) => ipcRenderer.invoke('mobdi:torrent-add', request),
  onPlaylistUrl: (callback: (url: string) => void) => {
    const listener = (_event: unknown, url: unknown) => {
      if (typeof url === 'string' && url) callback(url);
    };
    ipcRenderer.on('mobdi:playlist-url', listener);
    return () => ipcRenderer.removeListener('mobdi:playlist-url', listener);
  },
  openFileInfo: (request: { url: string; filename?: string }) => ipcRenderer.send('mobdi:fileinfo', request),
  /** Opens the standalone "تحديث عنوان التحميل" window for one download. */
  openRefresh: (jobId: string) => ipcRenderer.send('mobdi:refresh', String(jobId)),
  /** Newest browser-captured link and headers for the job's host, if any. */
  refreshHeaders: (url: string) => ipcRenderer.invoke('mobdi:refresh-headers', String(url)),
  /** Opens the download's page in the browser and waits for a new address. */
  beginRefreshWait: (jobId: string) => ipcRenderer.invoke('mobdi:refresh-wait', String(jobId)),
  /** Stops waiting for the browser's new address. */
  cancelRefreshWait: () => ipcRenderer.send('mobdi:refresh-cancel-wait'),
  /** The link the browser handed back for the waiting download. */
  onRefreshCaptured: (callback: (payload: { url: string; headers: Record<string, string> }) => void) => {
    const listener = (_event: unknown, payload: unknown) => {
      if (!payload || typeof payload !== 'object') return;
      const link = payload as { url?: unknown; headers?: unknown };
      if (typeof link.url !== 'string' || !link.url) return;
      const headers = link.headers && typeof link.headers === 'object' ? (link.headers as Record<string, string>) : {};
      callback({ url: link.url, headers });
    };
    ipcRenderer.on('mobdi:refresh-captured', listener);
    return () => ipcRenderer.removeListener('mobdi:refresh-captured', listener);
  },
  /** Browser-extension wizard: the folder, the browsers and its actions. */
  extensionInfo: () => ipcRenderer.invoke('mobdi:extension-info'),
  extensionOpenFolder: () => ipcRenderer.invoke('mobdi:extension-open-folder'),
  extensionCopyPath: () => ipcRenderer.invoke('mobdi:extension-copy-path'),
  extensionOpenPage: (browser: string) => ipcRenderer.invoke('mobdi:extension-open-page', String(browser)),
  /** The running application's version (shown in About). */
  appVersion: () => ipcRenderer.invoke('mobdi:app-version'),
  /** Asks the configured feed for a newer build. */
  checkUpdates: () => ipcRenderer.invoke('mobdi:check-updates'),
  /** Copies a link (or any text) using the main-process clipboard. */
  copyText: (text: string) => ipcRenderer.send('mobdi:copy-text', String(text)),
  /** Starts a native file drag so the user can drop it on the desktop/folder. */
  startDrag: (file: string) => ipcRenderer.send('mobdi:start-drag', String(file)),
  fitHeight: (height: number) => ipcRenderer.send('mobdi:fit', Number(height)),  surface: () => ipcRenderer.send('mobdi:surface'),
  /** Answers the queue-finish countdown card. */
  countdown: (choice: 'run' | 'cancel') => ipcRenderer.send('mobdi:countdown', choice),
  quit: () => ipcRenderer.send('mobdi:quit'),
  onDuplicate: (callback: (conflict: unknown) => void) => {
    const listener = (_event: unknown, conflict: unknown) => callback(conflict);
    ipcRenderer.on('mobdi:duplicate', listener);
    return () => ipcRenderer.removeListener('mobdi:duplicate', listener);
  },
  onAddUrl: (callback: (request: string | { url: string; filename?: string }) => void) => {
    const listener = (_event: unknown, payload: unknown) => {
      // Clipboard and OS launches pass a bare URL; the browser bridge passes
      // { url, filename } so the dialog can preselect the suggested name.
      if (typeof payload === 'string') {
        if (payload) callback(payload);
        return;
      }
      if (payload && typeof payload === 'object') {
        const request = payload as { url?: unknown; filename?: unknown };
        if (typeof request.url === 'string' && request.url) {
          callback({
            url: request.url,
            filename: typeof request.filename === 'string' ? request.filename : undefined,
          });
        }
      }
    };
    ipcRenderer.on('mobdi:add-url', listener);
    return () => ipcRenderer.removeListener('mobdi:add-url', listener);
  },
});
