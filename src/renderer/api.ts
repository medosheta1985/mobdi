import type {
  DownloadJob,
  DuplicateCheck,
  EngineSnapshot,
  GlobalStats,
  GrabberItem,
  GrabberOptions,
  GrabberPreset,
  GrabberResult,
  JobInit,
  Options,
  ProbeResult,
  QueueConfig,
  RefreshCheck,
  SchedulerTask,
  Settings,
  StreamInit,
  VideoInit,
} from '../core/types';
import type { StreamProbe } from '../core/streams';
import type { VideoProbe } from '../core/video-page';
import type {
  PlaylistEntry,
  PlaylistFormat,
  PlaylistHistoryItem,
  PlaylistPrefs,
  PlaylistPreview,
  PlaylistQuality,
  PlaylistSession,
  PlaylistState,
} from '../core/playlist';

export type {
  PlaylistEntry,
  PlaylistFormat,
  PlaylistHistoryItem,
  PlaylistPrefs,
  PlaylistPreview,
  PlaylistQuality,
  PlaylistSession,
  PlaylistState,
};
export type { StreamProbe, StreamInit, VideoProbe, VideoInit };
export type { TorrentItem, TorrentSettings, TorrentStats, TorrentFile, TorrentPeer, TorrentTracker } from '../core/torrent';

export interface TorrentState {
  settings: import('../core/torrent').TorrentSettings;
  items: import('../core/torrent').TorrentItem[];
  stats: import('../core/torrent').TorrentStats;
  ready: boolean;
  error: string | null;
}

export type TorrentAction =
  | { action: 'pause' | 'resume' | 'recheck' | 'moveUp' | 'moveDown'; id: string }
  | { action: 'remove'; id: string; deleteData?: boolean }
  | { action: 'sequential'; id: string; sequential: boolean }
  | { action: 'files'; id: string; files: number[] }
  | { action: 'priority'; id: string; index: number; priority: 'low' | 'normal' | 'high' }
  | { action: 'priorityAll'; id: string; priority: 'low' | 'normal' | 'high' }
  | { action: 'addTracker' | 'removeTracker'; id: string; url: string }
  | { action: 'limit'; id: string; download: number; upload: number }
  | { action: 'settings'; patch: Partial<import('../core/torrent').TorrentSettings> }
  | { action: 'pauseAll' | 'resumeAll' };

export const torrentApi = {
  state: () => request<TorrentState>('/api/torrent/state'),
  add: (payload: { magnet?: string; data?: string; name?: string; dir?: string; start?: boolean; sequential?: boolean; files?: number[] }) =>
    request<import('../core/torrent').TorrentItem>('/api/torrent/add', { method: 'POST', body: JSON.stringify(payload) }),
  action: (payload: TorrentAction) => request<TorrentState>('/api/torrent/action', { method: 'POST', body: JSON.stringify(payload) }),
  details: (id: string) =>
    request<{ peers: import('../core/torrent').TorrentPeer[]; trackers: import('../core/torrent').TorrentTracker[] }>(
      `/api/torrent/details?id=${encodeURIComponent(id)}`,
    ),
  magnet: (id: string) => request<{ magnet: string }>(`/api/torrent/magnet?id=${encodeURIComponent(id)}`),
  inspect: (payload: { magnet?: string; data?: string }) =>
    request<{
      source: 'file' | 'magnet';
      name: string;
      infoHash: string;
      totalLength: number;
      files: import('../core/torrent').TorrentFile[];
      trackers: string[];
      meta: import('../core/torrent').TorrentMeta | null;
    }>('/api/torrent/inspect', { method: 'POST', body: JSON.stringify(payload) }),
  pickDirectory: (initial: string) =>
    request<{ path: string | null; unsupported?: boolean }>('/api/pick', { method: 'POST', body: JSON.stringify({ mode: 'dir', initial }) }),
};

export type {
  DownloadJob,
  DuplicateCheck,
  EngineSnapshot,
  GlobalStats,
  GrabberItem,
  GrabberOptions,
  GrabberPreset,
  GrabberResult,
  JobInit,
  Options,
  ProbeResult,
  QueueConfig,
  RefreshCheck,
  SchedulerTask,
  Settings,
};

export type AddUrlRequest = string | { url: string; filename?: string };

export interface ExtensionInfo {
  folder: string | null;
  browsers: { id: string; name: string }[];
}

export interface MobdiHost {
  isElectron?: boolean;
  platform?: string;
  bridgeOrigin?: string | null;
  bridgeToken?: string | null;
  windowControl?: (action: 'minimize' | 'close' | 'tray') => void;
  openProgress?: (jobId: string) => void;
  openAux?: (view: 'options' | 'queues') => void;
  openPlaylist?: (url?: string) => void;
  onPlaylistUrl?: (callback: (url: string) => void) => () => void;
  openTorrent?: () => void;
  addTorrentFile?: (payload: { name: string; data: string }) => void;
  /** The .torrent that opened the torrent window, if one is waiting. */
  takeTorrentFile?: () => Promise<{ name: string; data: string } | null>;
  /** Fires when a .torrent is dropped on an already open torrent window. */
  onTorrentIncoming?: (callback: () => void) => () => void;
  /** Adds a torrent with the add dialog's choices (duplicate check included). */
  addTorrentRequest?: (request: {
    name?: string;
    data: string;
    dir?: string;
    start?: boolean;
    sequential?: boolean;
    files?: number[];
    replace?: boolean;
  }) => Promise<{ status: 'added' | 'duplicate' | 'error'; name?: string; dir?: string | null; error?: string }>;
  openFileInfo?: (request: { url: string; filename?: string }) => void;
  /** Opens the standalone "تحديث عنوان التحميل" window for one download. */
  openRefresh?: (jobId: string) => void;
  /** The newest browser-captured link/headers for a host, when there is one. */
  refreshHeaders?: (url: string) => Promise<{ url: string; headers: Record<string, string> } | null>;
  /** Opens the download's page in the browser and waits for a new address. */
  beginRefreshWait?: (jobId: string) => Promise<{ ok: boolean }>;
  /** Stops waiting for the browser's new address. */
  cancelRefreshWait?: () => void;
  /** Fires when the browser hands back the waiting download's new link. */
  onRefreshCaptured?: (callback: (payload: { url: string; headers: Record<string, string> }) => void) => () => void;
  fitHeight?: (height: number) => void;
  /** Browser-extension wizard: the folder, the browsers and its actions. */
  extensionInfo?: () => Promise<ExtensionInfo>;
  extensionOpenFolder?: () => Promise<{ ok: boolean; folder: string | null }>;
  extensionCopyPath?: () => Promise<{ ok: boolean; folder: string | null }>;
  extensionOpenPage?: (browser: string) => Promise<{ ok: boolean }>;
  /** Copies any text through the main-process clipboard. */
  copyText?: (text: string) => void;
  /** Starts a native drag for a finished file (drop it on the desktop/folder). */
  startDrag?: (file: string) => void;
  /** Checks the configured update feed for a newer build. */
  checkUpdates?: () => Promise<{ ok: boolean }>;
  /** The running application's version. */
  appVersion?: () => Promise<string>;
  surface?: () => void;
  countdown?: (choice: 'run' | 'cancel') => void;
  quit?: () => void;
  onAddUrl?: (callback: (request: AddUrlRequest) => void) => () => void;
  onDuplicate?: (callback: (conflict: DuplicateCheck) => void) => () => void;
}

declare global {
  interface Window {
    mobdi?: MobdiHost;
  }
}

function resolveOrigin(): string {
  if (typeof window === 'undefined') return 'http://127.0.0.1:6390';
  const injected = window.mobdi?.bridgeOrigin;
  if (injected) return injected.replace(/\/$/, '');
  const fromQuery = new URLSearchParams(window.location.search).get('bridge');
  if (fromQuery) return fromQuery.replace(/\/$/, '');
  const fromEnv = import.meta.env.VITE_BRIDGE_ORIGIN as string | undefined;
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  if (window.location.protocol.startsWith('http')) return window.location.origin;
  return 'http://127.0.0.1:6390';
}

export const bridgeOrigin = resolveOrigin();

const bridgeToken =
  typeof window !== 'undefined'
    ? (window.mobdi?.bridgeToken ?? new URLSearchParams(window.location.search).get('token') ?? '')
    : '';
export const isDesktop = Boolean(typeof window !== 'undefined' && window.mobdi?.isElectron);

/** No bridge call may hang forever: a stuck request would freeze the toolbar. */
const REQUEST_TIMEOUT = 20000;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  const outer = init?.signal;
  const forwardAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener('abort', forwardAbort, { once: true });
  }
  try {
    let response: Response;
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...((init?.headers as Record<string, string> | undefined) ?? {}),
      };
      if (bridgeToken) headers['X-Mobdi-Token'] = bridgeToken;
      response = await fetch(`${bridgeOrigin}${path}`, { ...init, headers, signal: controller.signal });
    } catch {
      throw new Error('bridge-offline');
    }
    let text = '';
    try {
      text = await response.text();
    } catch {
      throw new Error('bridge-offline');
    }
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      const message = (data as { error?: string } | null)?.error ?? `HTTP ${response.status}`;
      throw new Error(message);
    }
    return data as T;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', forwardAbort);
  }
}

type JobAction =
  | 'start'
  | 'resume'
  | 'pause'
  | 'stop'
  | 'restart'
  | 'remove'
  | 'refresh'
  | 'options'
  | 'open'
  | 'openWith'
  | 'folder'
  | 'move'
  | 'location'
  | 'unqueue';

export const api = {
  state: () => request<EngineSnapshot>('/api/state'),
  add: (init: JobInit) => request<DownloadJob>('/api/downloads', { method: 'POST', body: JSON.stringify(init) }),
  probe: (url: string) => request<ProbeResult>('/api/probe', { method: 'POST', body: JSON.stringify({ url }) }),
  duplicateCheck: (payload: { url: string; dir?: string; filename?: string }) =>
    request<DuplicateCheck>('/api/duplicates/check', { method: 'POST', body: JSON.stringify(payload) }),
  reveal: (path: string, mode: 'open' | 'folder') =>
    request<{ ok: true }>('/api/reveal', { method: 'POST', body: JSON.stringify({ path, mode }) }),
  job: (id: string, action: JobAction, body?: unknown) =>
    request<unknown>(`/api/downloads/${id}/${action}`, { method: 'POST', body: JSON.stringify(body ?? {}) }),
  jobInfo: (id: string) => request<DownloadJob>(`/api/downloads/${id}`),
  /** Probes a replacement link and compares it with the file on disk. */
  refreshCheck: (id: string, payload: { url: string; headers?: Record<string, string> }) =>
    request<RefreshCheck>(`/api/downloads/${id}/refresh-check`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  bulk: (type: 'startAll' | 'stopAll' | 'removeCompleted') =>
    request<EngineSnapshot>('/api/actions', { method: 'POST', body: JSON.stringify({ type }) }),
  /** Starts/stops one queue, or every queue when no name is given. */
  setQueue: (running: boolean, name?: string) => {
    return request<GlobalStats>('/api/queue', { method: 'POST', body: JSON.stringify({ running, name }) });
  },
  updateSettings: (patch: Partial<Settings>) =>
    request<Settings>('/api/settings', { method: 'POST', body: JSON.stringify(patch) }),
  options: () => request<Options>('/api/options'),
  updateOptions: (patch: Partial<Options>) =>
    request<Options>('/api/options', { method: 'POST', body: JSON.stringify(patch) }),
  queues: () => request<QueueConfig[]>('/api/queues'),
  removeQueue: (name: string) =>
    request<QueueConfig[]>('/api/queues/remove', { method: 'POST', body: JSON.stringify({ name }) }),
  setQueueConfig: (name: string, patch: Partial<QueueConfig>) =>
    request<QueueConfig[]>('/api/queues', { method: 'POST', body: JSON.stringify({ ...patch, name }) }),
  batch: (payload: {
    pattern: string;
    from: string;
    to: string;
    queue?: string;
    startNow?: boolean;
    headers?: Record<string, string>;
  }) => request<{ jobs: DownloadJob[]; count: number; truncated: boolean }>('/api/batch', { method: 'POST', body: JSON.stringify(payload) }),
  crawl: (payload: Partial<GrabberOptions>) =>
    request<GrabberResult>('/api/grabber/crawl', { method: 'POST', body: JSON.stringify(payload) }),
  probeStream: (url: string, headers?: Record<string, string>) =>
    request<StreamProbe>('/api/streams/probe', { method: 'POST', body: JSON.stringify({ url, headers }) }),
  addStream: (init: StreamInit) =>
    request<DownloadJob>('/api/streams', { method: 'POST', body: JSON.stringify(init) }),
  probeVideo: (url: string) =>
    request<VideoProbe>('/api/video/probe', { method: 'POST', body: JSON.stringify({ url }) }),
  addVideo: (init: VideoInit) =>
    request<DownloadJob>('/api/video', { method: 'POST', body: JSON.stringify(init) }),
  moveJob: (id: string, direction: 'up' | 'down') =>
    request<EngineSnapshot>(`/api/downloads/${id}/move`, { method: 'POST', body: JSON.stringify({ direction }) }),
  scheduler: () => request<SchedulerTask[]>('/api/scheduler'),
  addScheduler: (task: Partial<SchedulerTask>) =>
    request<SchedulerTask>('/api/scheduler', { method: 'POST', body: JSON.stringify(task) }),
  updateScheduler: (id: string, patch: Partial<SchedulerTask>) =>
    request<SchedulerTask>(`/api/scheduler/${id}`, { method: 'POST', body: JSON.stringify(patch) }),
  removeScheduler: (id: string) =>
    request<SchedulerTask[]>(`/api/scheduler/${id}/remove`, { method: 'POST', body: '{}' }),
  playlistState: () => request<PlaylistState>('/api/playlist/state'),
  playlistFetch: (url: string) =>
    request<PlaylistPreview>('/api/playlist/fetch', { method: 'POST', body: JSON.stringify({ url }) }),
  playlistStart: (payload: {
    url: string;
    title: string;
    uploader?: string;
    items: PlaylistEntry[];
    format: PlaylistFormat;
    quality: PlaylistQuality;
    subtitles: boolean;
    subfolder: boolean;
    dir: string;
    workers: number;
    retries: number;
  }) => request<PlaylistSession>('/api/playlist/start', { method: 'POST', body: JSON.stringify(payload) }),
  playlistAction: (body: { type: 'pauseAll' | 'resumeAll' | 'cancel' | 'item'; id?: string; action?: string }) =>
    request<PlaylistState>('/api/playlist/action', { method: 'POST', body: JSON.stringify(body) }),
  playlistPrefs: (patch: Partial<PlaylistPrefs>) =>
    request<PlaylistPrefs>('/api/playlist/prefs', { method: 'POST', body: JSON.stringify(patch) }),
  playlistClearHistory: () =>
    request<{ history: PlaylistHistoryItem[] }>('/api/playlist/history/clear', { method: 'POST', body: '{}' }),
  pick: (mode: 'file' | 'dir', initial: string) =>
    request<{ path: string | null; unsupported?: boolean }>('/api/pick', {
      method: 'POST',
      body: JSON.stringify({ mode, initial }),
    }),
};

export interface BridgeEvents {
  onSnapshot: (snapshot: EngineSnapshot) => void;
  onCompleted: (job: DownloadJob) => void;
  onConnection: (online: boolean) => void;
  onPlaylist?: (state: PlaylistState) => void;
}

export function subscribe(events: BridgeEvents): () => void {
  const source = new EventSource(`${bridgeOrigin}/api/events`);
  source.addEventListener('update', (event) => {
    try {
      events.onSnapshot(JSON.parse((event as MessageEvent).data) as EngineSnapshot);
    } catch {
      /* ignore malformed frame */
    }
  });
  source.addEventListener('completed', (event) => {
    try {
      events.onCompleted(JSON.parse((event as MessageEvent).data) as DownloadJob);
    } catch {
      /* ignore malformed frame */
    }
  });
  source.addEventListener('playlist', (event) => {
    if (!events.onPlaylist) return;
    try {
      events.onPlaylist(JSON.parse((event as MessageEvent).data) as PlaylistState);
    } catch {
      /* ignore malformed frame */
    }
  });
  source.onopen = () => events.onConnection(true);
  source.onerror = () => events.onConnection(false);
  return () => source.close();
}

export function minimizeWindow(): void {
  window.mobdi?.windowControl?.('minimize');
}

export function openProgressWindow(jobId: string): boolean {
  if (!window.mobdi?.openProgress) return false;
  window.mobdi.openProgress(jobId);
  return true;
}

/** Opens the standalone "تحديث عنوان التحميل" window; false outside the desktop. */
export function openRefreshWindow(jobId: string): boolean {
  if (!window.mobdi?.openRefresh) return false;
  window.mobdi.openRefresh(jobId);
  return true;
}

export function openAuxWindow(view: 'options' | 'queues'): boolean {
  if (!window.mobdi?.openAux) return false;
  window.mobdi.openAux(view);
  return true;
}

export function openFileInfoWindow(request: { url: string; filename?: string }): boolean {
  if (!window.mobdi?.openFileInfo) return false;
  window.mobdi.openFileInfo(request);
  return true;
}

/** Browser-extension wizard: the folder and the browsers found on this machine. */
export async function extensionInfo(): Promise<ExtensionInfo> {
  if (!window.mobdi?.extensionInfo) return { folder: null, browsers: [] };
  try {
    return await window.mobdi.extensionInfo();
  } catch {
    return { folder: null, browsers: [] };
  }
}

export async function extensionOpenFolder(): Promise<{ ok: boolean; folder: string | null }> {
  try {
    return (await window.mobdi?.extensionOpenFolder?.()) ?? { ok: false, folder: null };
  } catch {
    return { ok: false, folder: null };
  }
}

export async function extensionCopyPath(): Promise<{ ok: boolean; folder: string | null }> {
  try {
    return (await window.mobdi?.extensionCopyPath?.()) ?? { ok: false, folder: null };
  } catch {
    return { ok: false, folder: null };
  }
}

export async function extensionOpenPage(browser: string): Promise<{ ok: boolean }> {
  try {
    return (await window.mobdi?.extensionOpenPage?.(browser)) ?? { ok: false };
  } catch {
    return { ok: false };
  }
}

/** The running application's version, as reported by the main process. */
export async function appVersion(): Promise<string> {
  try {
    return (await window.mobdi?.appVersion?.()) ?? '';
  } catch {
    return '';
  }
}

/** Copies any text through the main-process clipboard (works in every window). */
export function copyText(text: string): void {
  window.mobdi?.copyText?.(text);
}

/** Starts a native file drag; the shell moves the file where it is dropped. */
export function startDrag(file: string): void {
  window.mobdi?.startDrag?.(file);
}

export function openPlaylistWindow(url?: string): boolean {  if (!window.mobdi?.openPlaylist) return false;
  window.mobdi.openPlaylist(url);
  return true;
}

export function openTorrentWindow(): boolean {
  if (!window.mobdi?.openTorrent) return false;
  window.mobdi.openTorrent();
  return true;
}

export function onPlaylistUrl(callback: (url: string) => void): () => void {
  return window.mobdi?.onPlaylistUrl?.(callback) ?? (() => undefined);
}

export function minimizeToTray(): void {
  window.mobdi?.windowControl?.('tray');
}

export function fitWindowHeight(height: number): void {
  if (!Number.isFinite(height) || height <= 0) return;
  window.mobdi?.fitHeight?.(Math.round(height));
}

export async function rememberDuplicateRule(duplicate: Options['downloads']['duplicate']): Promise<void> {
  const options = await request<Options>('/api/options');
  await request<Options>('/api/options', {
    method: 'POST',
    body: JSON.stringify({ ...options, downloads: { ...options.downloads, duplicate, duplicateSet: true } }),
  });
}

/** Opens the download's page in the browser and starts waiting; false outside the desktop. */
export async function beginRefreshWait(jobId: string): Promise<{ ok: boolean }> {
  if (!window.mobdi?.beginRefreshWait) return { ok: false };
  try {
    return await window.mobdi.beginRefreshWait(jobId);
  } catch {
    return { ok: false };
  }
}

/** Stops waiting for the browser's new address. */
export function cancelRefreshWait(): void {
  window.mobdi?.cancelRefreshWait?.();
}

/** Subscribes to the link the browser handed back for a waiting download. */
export function onRefreshCaptured(
  callback: (payload: { url: string; headers: Record<string, string> }) => void,
): () => void {
  return window.mobdi?.onRefreshCaptured?.(callback) ?? (() => undefined);
}

export function surfaceWindow(): void {
  window.mobdi?.surface?.();
}

export function quitApp(): void {
  if (window.mobdi?.quit) window.mobdi.quit();
  else window.close();
}

export function closeWindow(): void {
  if (window.mobdi?.windowControl) window.mobdi.windowControl('close');
  else window.close();
}
