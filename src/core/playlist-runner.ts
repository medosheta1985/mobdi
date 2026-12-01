/**
 * The playlist worker engine.
 *
 * It is deliberately independent of the main download engine: a playlist is its
 * own queue with its own concurrency, retries and persistence, so a playlist of
 * hundreds of videos never blocks the app's normal downloads and survives a
 * restart in the exact state the user left it in.
 *
 * Everything the network needs is injected (`fetchPlaylist`, `downloadItem`), so
 * the concurrency and retry rules are unit-tested without touching YouTube.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  HISTORY_LIMIT,
  buildFormatPlan,
  clampRetries,
  clampWorkers,
  defaultPrefs,
  normalizePrefs,
  retryDelayMs,
  safeName,
  uniqueFilename,
  watchUrlOf,
  type PlaylistEntry,
  type PlaylistFormat,
  type PlaylistHistoryItem,
  type PlaylistItemState,
  type PlaylistItemStatus,
  type PlaylistPrefs,
  type PlaylistPreview,
  type PlaylistQuality,
  type PlaylistSession,
  type PlaylistSkip,
  type PlaylistState,
} from './playlist';
import { downloadVideoPage, type VideoDownloadOptions } from './video-sites';

export interface PlaylistEnvironment {
  /** Bundled yt-dlp executable. */
  ytDlpPath: string;
  ffmpegPath: string;
  /** Scratch root for partial files. */
  tempRoot: string;
  /** Folder used when the user has chosen none. */
  defaultDir: string;
}

export interface PlaylistRunnerDeps {
  /** JSON file that keeps the queue, history and preferences. */
  storePath?: string;
  environment: () => PlaylistEnvironment;
  fetchPlaylist?: (url: string, binary: string | undefined, signal?: AbortSignal) => Promise<PlaylistPreview>;
  downloadItem?: (options: VideoDownloadOptions) => Promise<{ savePath: string; size: number }>;
}

export interface PlaylistStartRequest {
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
}

const UNAVAILABLE = new Set([
  'private',
  'premium_only',
  'subscriber_only',
  'needs_auth',
  'unavailable',
  'deleted',
]);

interface RawEntry {
  id?: string;
  title?: string;
  duration?: number;
  availability?: string;
  thumbnails?: { url?: string; width?: number }[];
  thumbnail?: string;
  url?: string;
  _type?: string;
}

function pickThumb(entry: RawEntry): string {
  const list = entry.thumbnails ?? [];
  const best = [...list].reverse().find((thumb) => typeof thumb.url === 'string' && thumb.url);
  return best?.url ?? entry.thumbnail ?? '';
}

function reasonOfSkip(entry: RawEntry): string | null {
  const title = String(entry.title ?? '');
  const availability = String(entry.availability ?? '').toLowerCase();
  if (entry.id && /^[A-Za-z0-9_-]{10,}$/.test(entry.id) && !UNAVAILABLE.has(availability)) {
    if (!/^\[(private|deleted|unavailable) video\]$/i.test(title.trim())) return null;
  }
  if (availability) return availability.replace(/_/g, ' ');
  return 'not available';
}

function runYtDlp(
  args: string[],
  binary: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary || 'yt-dlp', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error: Error | null, code = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve({ code, stdout, stderr });
    };
    const onAbort = () => {
      child.kill();
      finish(new Error('The playlist request was cancelled'));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('Reading the playlist took too long'));
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 60_000) stderr = stderr.slice(-30_000);
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      finish(
        error.code === 'ENOENT'
          ? new Error('The YouTube resolver (yt-dlp) is missing from this build — reinstall Mobdi')
          : error,
      );
    });
    child.once('close', (code) => {
      if (code === 0) finish(null, 0);
      else finish(new Error(/ERROR:\s*(.+)/.exec(stderr)?.[1]?.trim() || `yt-dlp exited with code ${code}`), code ?? 1);
    });
    if (signal?.aborted) onAbort();
  });
}

/** Reads the playlist listing (ordered entries, unavailable items reported). */
export async function fetchPlaylistPreview(
  url: string,
  binary: string | undefined,
  signal?: AbortSignal,
): Promise<PlaylistPreview> {
  const result = await runYtDlp(
    ['-J', '--flat-playlist', '--no-warnings', '--ignore-config', '--no-call-home', '--retries', '3', url],
    binary,
    180_000,
    signal,
  );
  let data: { id?: string; title?: string; uploader?: string; channel?: string; entries?: RawEntry[] };
  try {
    data = JSON.parse(result.stdout) as typeof data;
  } catch {
    throw new Error('YouTube did not return this playlist — check the link and try again');
  }
  const items: PlaylistEntry[] = [];
  const skipped: PlaylistSkip[] = [];
  (data.entries ?? []).forEach((entry, position) => {
    const index = position + 1;
    const reason = reasonOfSkip(entry);
    const title = String(entry.title ?? '').trim() || `Video ${index}`;
    if (reason || !entry.id) {
      skipped.push({ index, title, reason: reason ?? 'not available' });
      return;
    }
    items.push({
      index,
      videoId: entry.id,
      url: watchUrlOf(entry.id),
      title,
      duration: Number(entry.duration) || 0,
      thumbnail: pickThumb(entry),
    });
  });
  if (items.length === 0 && skipped.length === 0) {
    throw new Error('This playlist is empty');
  }
  return {
    id: data.id ?? '',
    url,
    title: String(data.title ?? '').trim() || 'YouTube playlist',
    uploader: String(data.uploader ?? data.channel ?? '').trim(),
    items,
    skipped,
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Playlist queue + workers + persistence. */
export class PlaylistRunner {
  private state: PlaylistState;
  private readonly listeners = new Set<(state: PlaylistState) => void>();
  private readonly active = new Map<string, AbortController>();
  private readonly paused = new Set<string>();
  private saveTimer: NodeJS.Timeout | null = null;
  private notifyTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly deps: PlaylistRunnerDeps) {
    this.state = this.load();
  }

  /* --------------------------------------------------------------- state */

  getState(): PlaylistState {
    return this.state;
  }

  onUpdate(listener: (state: PlaylistState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch {
        /* a closed window must not stop the queue */
      }
    }
  }

  /** Live progress is pushed at most a few times a second; the UI never floods. */
  private changed(immediate = false): void {
    if (immediate) {
      this.emit();
      this.save();
      return;
    }
    if (!this.notifyTimer) {
      this.notifyTimer = setTimeout(() => {
        this.notifyTimer = null;
        this.emit();
      }, 250);
      this.notifyTimer.unref?.();
    }
    this.save();
  }

  private load(): PlaylistState {
    const dir = this.deps.environment().defaultDir;
    const fallback: PlaylistState = { session: null, history: [], prefs: defaultPrefs(dir) };
    if (!this.deps.storePath) return fallback;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.deps.storePath, 'utf8')) as Partial<PlaylistState>;
      const prefs = normalizePrefs(parsed.prefs, dir);
      const session = parsed.session && Array.isArray(parsed.session.items)
        ? this.restoreSession(parsed.session as PlaylistSession, prefs)
        : null;
      return {
        session,
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, HISTORY_LIMIT) : [],
        prefs,
      };
    } catch {
      return fallback;
    }
  }

  /**
   * A download that was running when the app closed is not "downloading"
   * any more: it is queued again, so the user's Resume continues it cleanly.
   */
  private restoreSession(session: PlaylistSession, prefs: PlaylistPrefs): PlaylistSession {
    const items = session.items.map((item) => {
      const status: PlaylistItemStatus =
        item.status === 'downloading' || item.status === 'processing' ? 'queued' : item.status;
      return {
        ...item,
        status,
        speed: 0,
        eta: 0,
        downloaded: status === 'queued' ? 0 : item.downloaded,
      };
    });
    return {
      ...session,
      format: prefs.format ?? session.format,
      workers: clampWorkers(session.workers),
      retries: clampRetries(session.retries),
      items,
    };
  }

  private save(): void {
    if (!this.deps.storePath || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 800);
    this.saveTimer.unref?.();
  }

  flush(): void {
    if (!this.deps.storePath) return;
    try {
      const file = this.deps.storePath;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      /* a busy disk must not break the queue */
    }
  }

  /* --------------------------------------------------------------- prefs */

  updatePrefs(patch: Partial<PlaylistPrefs>): PlaylistPrefs {
    const dir = this.deps.environment().defaultDir;
    this.state.prefs = normalizePrefs({ ...this.state.prefs, ...patch }, dir);
    this.changed(true);
    return this.state.prefs;
  }

  clearHistory(): PlaylistHistoryItem[] {
    this.state.history = [];
    this.changed(true);
    return this.state.history;
  }

  /* --------------------------------------------------------------- fetch */

  async fetch(url: string, signal?: AbortSignal): Promise<PlaylistPreview> {
    const env = this.deps.environment();
    const reader = this.deps.fetchPlaylist ?? fetchPlaylistPreview;
    const preview = await reader(url, env.ytDlpPath, signal);
    if (preview.items.length === 0) throw new Error('This playlist has no downloadable videos');
    return preview;
  }

  /* --------------------------------------------------------------- start */

  start(request: PlaylistStartRequest): PlaylistSession {
    const entries = [...request.items].sort((a, b) => a.index - b.index);
    if (entries.length === 0) throw new Error('Choose at least one video');
    const plan = buildFormatPlan(request.format, request.quality);
    const env = this.deps.environment();
    const baseDir = (request.dir || env.defaultDir).trim();
    const dir = request.subfolder ? path.join(baseDir, safeName(request.title, 'Playlist')) : baseDir;

    const taken = new Set<string>();
    const items: PlaylistItemState[] = entries.map((entry) => ({
      ...entry,
      status: 'queued' as PlaylistItemStatus,
      filename: uniqueFilename(entry.title, plan.ext, taken),
      downloaded: 0,
      size: 0,
      speed: 0,
      eta: 0,
      attempts: 0,
    }));

    this.state.session = {
      url: request.url,
      title: request.title,
      uploader: request.uploader ?? '',
      dir,
      format: request.format,
      quality: request.quality,
      subtitles: Boolean(request.subtitles),
      subfolder: Boolean(request.subfolder),
      workers: clampWorkers(request.workers),
      retries: clampRetries(request.retries),
      createdAt: Date.now(),
      items,
    };
    this.state.prefs = normalizePrefs(
      {
        ...this.state.prefs,
        dir: baseDir,
        format: request.format,
        quality: request.quality,
        subtitles: request.subtitles,
        subfolder: request.subfolder,
        workers: request.workers,
        retries: request.retries,
      },
      env.defaultDir,
    );
    this.paused.clear();
    this.changed(true);
    this.pump();
    return this.state.session;
  }

  /* ------------------------------------------------------------- actions */

  pause(id: string): void {
    const item = this.findItem(id);
    if (!item) return;
    this.paused.add(id);
    this.active.get(id)?.abort();
    if (item.status === 'queued') {
      item.status = 'paused';
      this.changed(true);
    }
  }

  resume(id: string): void {
    const item = this.findItem(id);
    if (!item) return;
    this.paused.delete(id);
    if (item.status === 'paused' || item.status === 'error' || item.status === 'canceled') {
      item.status = 'queued';
      item.error = undefined;
      item.attempts = 0;
      this.changed(true);
      this.pump();
    }
  }

  retry(id: string): void {
    this.resume(id);
  }

  remove(id: string): void {
    const session = this.state.session;
    if (!session) return;
    this.paused.add(id);
    this.active.get(id)?.abort();
    session.items = session.items.filter((item) => item.videoId !== id);
    if (session.items.length === 0) this.state.session = null;
    this.changed(true);
  }

  pauseAll(): void {
    const session = this.state.session;
    if (!session) return;
    for (const item of session.items) this.pause(item.videoId);
    this.changed(true);
  }

  resumeAll(): void {
    const session = this.state.session;
    if (!session) return;
    for (const item of session.items) {
      if (item.status === 'paused' || item.status === 'error' || item.status === 'canceled') {
        this.paused.delete(item.videoId);
        item.status = 'queued';
        item.error = undefined;
        item.attempts = 0;
      }
    }
    this.changed(true);
    this.pump();
  }

  /** Removes the whole session; running items are aborted first. */
  cancelSession(): void {
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
    this.paused.clear();
    this.state.session = null;
    this.changed(true);
  }

  itemAction(id: string, action: string): PlaylistState {
    switch (action) {
      case 'pause':
        this.pause(id);
        break;
      case 'resume':
        this.resume(id);
        break;
      case 'retry':
        this.retry(id);
        break;
      case 'remove':
        this.remove(id);
        break;
      default:
        throw new Error('unknown action');
    }
    return this.state;
  }

  private findItem(id: string): PlaylistItemState | undefined {
    return this.state.session?.items.find((item) => item.videoId === id);
  }

  /* ------------------------------------------------------------- workers */

  /** Keeps the configured number of items running until the queue is empty. */
  private pump(): void {
    const session = this.state.session;
    if (!session || this.closed) return;
    const limit = clampWorkers(session.workers);
    while (this.active.size < limit) {
      const next = session.items.find((item) => item.status === 'queued');
      if (!next) break;
      void this.runItem(next);
    }
  }

  private async runItem(item: PlaylistItemState): Promise<void> {
    const session = this.state.session;
    if (!session) return;
    const controller = new AbortController();
    this.active.set(item.videoId, controller);
    const plan = buildFormatPlan(session.format, session.quality);
    item.status = 'downloading';
    item.error = undefined;
    item.downloaded = 0;
    item.speed = 0;
    item.eta = 0;
    item.startedAt = Date.now();
    this.changed(true);

    let sampleAt = Date.now();
    let sampleBytes = 0;
    const onProgress = (bytes: number, total?: number) => {
      const now = Date.now();
      item.downloaded = Math.max(0, bytes);
      if (total && total > 0) item.size = total;
      const elapsed = (now - sampleAt) / 1000;
      if (elapsed >= 0.5) {
        const delta = item.downloaded - sampleBytes;
        const instant = delta / elapsed;
        item.speed = item.speed > 0 ? item.speed * 0.6 + instant * 0.4 : instant;
        item.eta = item.speed > 0 && item.size > item.downloaded ? Math.round((item.size - item.downloaded) / item.speed) : 0;
        sampleAt = now;
        sampleBytes = item.downloaded;
      }
      // yt-dlp has the bytes; what remains is muxing and embedding.
      if (item.size > 0 && item.downloaded >= item.size * 0.999 && item.status === 'downloading') {
        item.status = 'processing';
      }
      this.changed();
    };

    try {
      for (;;) {
        item.attempts += 1;
        try {
          const env = this.deps.environment();
          const runner = this.deps.downloadItem ?? downloadVideoPage;
          const result = await runner({
            url: item.url,
            formatId: plan.selector,
            kind: plan.kind,
            ext: plan.ext,
            audioFormat: plan.kind === 'audio' ? (plan.ext as 'mp3' | 'm4a' | 'opus') : undefined,
            subtitles: session.subtitles ? ['ar.*', 'en.*'] : [],
            dir: session.dir,
            filename: item.filename,
            tempDir: path.join(env.tempRoot, `playlist-${crypto.randomUUID()}`),
            ffmpegPath: env.ffmpegPath,
            ytDlpPath: env.ytDlpPath,
            signal: controller.signal,
            onProgress,
          });
          item.savePath = result.savePath;
          item.size = result.size;
          item.downloaded = result.size;
          item.speed = 0;
          item.eta = 0;
          item.status = 'completed';
          item.completedAt = Date.now();
          this.pushHistory(session, item);
          break;
        } catch (error) {
          if (controller.signal.aborted || this.paused.has(item.videoId)) {
            item.status = this.paused.has(item.videoId) ? 'paused' : 'canceled';
            item.speed = 0;
            item.eta = 0;
            break;
          }
          const message = error instanceof Error ? error.message : String(error);
          item.error = message;
          item.speed = 0;
          item.eta = 0;
          if (item.attempts > session.retries) {
            item.status = 'error';
            break;
          }
          item.status = 'queued';
          item.downloaded = 0;
          this.changed(true);
          try {
            await sleep(retryDelayMs(item.attempts));
          } catch {
            /* ignore */
          }
          if (this.closed) break;
          if (this.paused.has(item.videoId)) {
            item.status = 'paused';
            break;
          }
          item.status = 'downloading';
          this.changed(true);
        }
      }
    } finally {
      this.active.delete(item.videoId);
      this.paused.delete(item.videoId);
      this.changed(true);
      this.pump();
    }
  }

  private pushHistory(session: PlaylistSession, item: PlaylistItemState): void {
    if (!item.savePath) return;
    const entry: PlaylistHistoryItem = {
      key: `${item.videoId}-${item.completedAt ?? Date.now()}`,
      title: item.title,
      url: item.url,
      savePath: item.savePath,
      size: item.size,
      format: session.format,
      quality: session.quality,
      playlistTitle: session.title,
      completedAt: item.completedAt ?? Date.now(),
    };
    this.state.history = [entry, ...this.state.history].slice(0, HISTORY_LIMIT);
  }

  /** Stops every worker (app shutdown) after persisting the queue. */
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
    this.flush();
  }
}
