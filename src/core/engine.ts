import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { detectCategory } from './categories';
import { findDuplicateJob, isLiveStatus, normalizePathKey, sameTargetPath, type DuplicateAction } from './duplicates';
import { decodeFilenameFromUrl, parseContentDisposition, sanitizeFilename, uniquePath, withQualityTag } from './filename';
import { DEFAULT_HEADERS, HttpStatusError, MediaStallError, RangeUnsupportedError, describeError, isRetryableStatus } from './http';
import { mediaFetch } from './media-fetch';
import { PARALLEL_CONNECTIONS, downloadVideoPage, downloadVideoSubtitles, probeVideoPage } from './video-sites';
import type { VideoProbe } from './video-page';
import { MIN_SPLIT_SIZE, biggestRemaining, nextIndex, orderedSegments, planSegments, splitSegment, sumDownloaded } from './segments';
import { defaultCompletion, dueSchedulerStops, dueSchedulerTasks, minuteKey, normalizeCompletion, normalizeSchedulerTask, normalizePost } from './scheduler';
import { MAIN_QUEUE, SYNC_QUEUE, normalizeQueueName, normalizeQueues, queueFinished, queueLimit, queueRunning } from './queues';
import { categoryForExtension, normalizeOptions } from './options';
import { discardFile, publishFile, stagedPathFor } from './output';
import { downloadDirect, downloadStream } from './stream-job';
import { streamKindOf } from './streams';
import { defaultSettings, normalizeSettings } from './settings';
import { STATE_VERSION, StateStore, type PersistedState } from './storage';
import type {
  CompletionOptions,
  DownloadJob,
  DuplicateCheck,
  EngineSnapshot,
  GlobalStats,
  JobInit,
  Options,
  ProbeResult,
  QueueConfig,
  RefreshCheck,
  QueueFinishAction,
  StreamInit,
  VideoInit,
  SchedulerPostActions,
  SchedulerTask,
  SegmentState,
  Settings,
} from './types';

const MAX_RETRIES = 4;
const MAX_JOBS = 500;
/** How long a connection may stay silent before it is aborted and retried. */
const STALL_TIMEOUT = 30_000;
/** How long to wait for response headers before retrying the request. */
const CONNECT_TIMEOUT = 30_000;

/** The host answers 403 to a second parallel range request on the same file. */
class HostConcurrencyError extends Error {
  constructor() {
    super('Host refuses concurrent range requests');
    this.name = 'HostConcurrencyError';
  }
}

/** Range width used when a host refuses parallel ranges (~2 MiB per request). */
const SERIAL_CHUNK = 2 * 1024 * 1024;

/**
 * An in-order plan of bounded ranges for a host that serves one request at a
 * time: the connection is opened again for every chunk, so no single request
 * has to carry the whole file.
 */
function serialPlan(size: number): SegmentState[] {
  if (!Number.isFinite(size) || size <= 0) return planSegments(size, 1);
  return planSegments(size, Math.max(1, Math.ceil(size / SERIAL_CHUNK)));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));


function mergeDeep(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = result[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && current && typeof current === 'object' && !Array.isArray(current)) {
      result[key] = mergeDeep(current as Record<string, unknown>, value as Record<string, unknown>);
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function isSegmentComplete(seg: SegmentState): boolean {
  if (seg.end < 0) return seg.status === 'done';
  return seg.start + seg.downloaded > seg.end;
}

function writeChunk(stream: fs.WriteStream, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      stream.off('error', onError);
      reject(error);
    };
    stream.once('error', onError);
    stream.write(chunk, () => {
      stream.off('error', onError);
      resolve();
    });
  });
}

function closeStream(stream: fs.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (stream.closed) {
      resolve();
      return;
    }
    stream.once('close', () => resolve());
    stream.once('error', () => resolve());
    stream.end();
  });
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* body already consumed */
  }
}

/**
 * `reader.read()` bounded by an idle timer. A server can hold a range response
 * open forever after a partial chunk; without this the whole job would sit at a
 * fixed byte count with no error and no retry.
 */
function readWithTimeout<T>(reader: ReadableStreamDefaultReader<T>, ms: number): Promise<ReadableStreamReadResult<T>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new MediaStallError());
    }, ms);
    timer.unref?.();
    reader.read().then(
      (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

interface Runtime {
  job: DownloadJob;
  abort: AbortController;
  /** One controller per running range connection, used for pause and re-splitting. */
  segCtrls: Map<number, AbortController>;
  paused: boolean;
  /** Set when the whole run must stop (fatal error or a fallback retry). */
  halt: boolean;
}

export interface EngineOptions {
  stateDir: string;
  settings?: Partial<Settings>;
  /** Where per-download chunk files live. Defaults to <stateDir>/parts. */
  tempRoot?: string;
  /** Absolute path to the bundled FFmpeg binary used by the stream engine. */
  ffmpegPath?: string;
  /** Absolute path to the bundled yt-dlp binary used by the site video engine. */
  ytDlpPath?: string;
  /** Optional diagnostic logger (main process file log). */
  log?: (message: string) => void;
}

/**
 * The Mobdi download engine.
 *
 * Each download is split into `maxConnections` byte ranges that stream in
 * parallel into per-segment chunk files; the chunks are stitched together
 * byte-for-byte when every range is complete. Progress, ranges and headers are
 * persisted so a resumed app continues at the exact byte offset.
 */
export class DownloadEngine extends EventEmitter {
  private readonly store: StateStore;
  private readonly tempRoot: string;
  private readonly ffmpegPath: string;
  private readonly ytDlpPath: string;
  private readonly log?: (message: string) => void;
  private jobs: DownloadJob[] = [];
  private settings: Settings;
  private scheduler: SchedulerTask[] = [];
  private options: Options;
  private queues: QueueConfig[] = [];
  private runtimes = new Map<string, Runtime>();
  /** Items the user started by hand while the queue was full (or stopped). */
  private manualQueued = new Set<string>();
  /** Jobs between the slot check and their first status update. */
  private starting = new Set<string>();
  /** Guards `schedule()` against synchronous re-entry from `start()`. */
  private scheduling = false;
  private completion = new Map<string, Promise<void>>();
  private resolveCompletion = new Map<string, () => void>();
  private samples = new Map<string, { bytes: number; at: number }>();
  private buckets = new Map<string, { available: number; last: number }>();
  private globalSpeed = 0;
  private ticker: NodeJS.Timeout | null = null;

  constructor(options: EngineOptions) {
    super();
    this.store = new StateStore(path.join(options.stateDir, 'state.json'));
    this.tempRoot = options.tempRoot ?? path.join(options.stateDir, 'parts');
    this.ffmpegPath = options.ffmpegPath ?? process.env.MOBDI_FFMPEG ?? 'ffmpeg';
    this.ytDlpPath = options.ytDlpPath ?? '';
    this.log = options.log;
    this.settings = normalizeSettings({ ...defaultSettings(), ...options.settings });
    this.options = normalizeOptions(null, this.settings.lastDir);
  }

  /* ------------------------------------------------------------------ state */

  async init(): Promise<void> {
    const stored = await this.store.load();
    if (stored) {
      this.settings = normalizeSettings({ ...this.settings, ...stored.settings });
      this.jobs = (stored.jobs ?? []).slice(0, MAX_JOBS).map((job) => this.rehydrate(job));
      this.scheduler = (stored.scheduler ?? [])
        .map((task) => normalizeSchedulerTask(task))
        .filter((task): task is SchedulerTask => task !== null);
      this.options = normalizeOptions(stored.options, this.settings.lastDir);
      const names = [
        ...this.jobs.map((job) => job.queue),
        ...this.scheduler.map((task) => task.queue).filter((name): name is string => Boolean(name)),
      ];
      this.queues = normalizeQueues(stored.queues, names);
    }
    if (this.queues.length === 0) {
      this.queues = normalizeQueues(null, [
        ...this.jobs.map((job) => job.queue),
        ...this.scheduler.map((task) => task.queue).filter((name): name is string => Boolean(name)),
      ]);
    }
    // The master queue switch is authoritative on startup: a queue the user
    // stopped stays stopped instead of resuming from a stale per-queue flag.
    // Also, never auto-start the queue from a persisted "running" state —
    // if the program was closed while the queue was running, the queue must
    // stay stopped until the user explicitly starts it again.
    this.settings.queueRunning = false;
    this.queues = this.queues.map((queue) => ({ ...queue, running: false }));
    this.startTicker();
    this.notify(false);
  }

  private rehydrate(job: DownloadJob): DownloadJob {
    const restored: DownloadJob = { ...job, speed: 0, eta: 0, connections: 0 };
    if (restored.status === 'downloading' || restored.status === 'connecting') restored.status = 'paused';
    restored.segments = (restored.segments ?? []).map((seg) => ({
      ...seg,
      status: seg.status === 'active' ? 'pending' : seg.status,
    }));
    if (!restored.headers) restored.headers = {};
    restored.completion = normalizeCompletion(restored.completion);
    return restored;
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  getOptions(): Options {
    return structuredClone(this.options);
  }

  /** Deep-merges an options patch, normalizes it and keeps settings in sync. */
  setOptions(patch: Partial<Options>): Options {
    this.options = normalizeOptions(mergeDeep(this.options as unknown as Record<string, unknown>, patch as unknown as Record<string, unknown>) as Partial<Options>, this.settings.lastDir);
    if (this.options.connection.maxConnections !== this.settings.maxConnections) {
      this.settings = normalizeSettings({ ...this.settings, maxConnections: this.options.connection.maxConnections });
    }
    this.notify();
    return this.getOptions();
  }

  /**
   * Creates the configured per-category folders, but only when their parent
   * folder already exists: a missing download root is never created silently.
   * Safe to call on startup and after the Save To options change.
   */
  async ensureCategoryDirs(): Promise<void> {
    const dirs = new Set<string>();
    const rootDir = this.options.saveTo.categoryDirs.general?.trim();
    const rootKey = rootDir ? path.resolve(rootDir).toLowerCase() : '';
    for (const dir of Object.values(this.options.saveTo.categoryDirs)) {
      if (typeof dir === 'string' && dir.trim()) dirs.add(path.resolve(dir.trim()));
    }
    for (const category of this.options.saveTo.categories) {
      if (category.dir?.trim()) dirs.add(path.resolve(category.dir.trim()));
    }
    for (const dir of dirs) {
      try {
        // The download root itself is never created: only its category folders.
        if (rootKey && dir.toLowerCase() === rootKey) continue;
        if (fs.existsSync(dir)) continue;
        if (!fs.existsSync(path.dirname(dir))) continue;
        await fsp.mkdir(dir);
      } catch {
        /* an unusable folder is reported when the download starts */
      }
    }
  }

  getQueues(): QueueConfig[] {
    return this.queues.map((queue) => ({ ...queue }));
  }

  setQueueConfig(name: string, patch: Partial<QueueConfig>): QueueConfig[] {
    const clean = normalizeQueueName(name);
    if (!clean) throw new Error('Queue name is required');
    const existing = this.queues.find((queue) => queue.name === clean);
    const merged = normalizeQueues(
      [...this.queues.filter((queue) => queue.name !== clean), { ...(existing ?? { name: clean }), ...patch, name: clean }],
      [],
    );
    this.queues = normalizeQueues(merged, this.queues.map((queue) => queue.name));
    // A lowered limit must stop the extra downloads that are already running.
    this.enforceQueueLimits();
    this.notify();
    if (this.settings.queueRunning) this.schedule();
    return this.getQueues();
  }

  /**
   * Deletes a user-created queue. Its unfinished downloads move to the main
   * queue (paused, so nothing starts behind the user's back); built-in queues
   * cannot be removed.
   */
  removeQueue(name: string): QueueConfig[] {
    const clean = normalizeQueueName(name);
    if (!clean) throw new Error('Queue name is required');
    if (clean === MAIN_QUEUE || clean === SYNC_QUEUE) throw new Error('Built-in queues cannot be removed');
    for (const job of this.jobs) {
      if (job.queue !== clean) continue;
      if (job.status === 'downloading' || job.status === 'connecting') this.pause(job.id);
      job.queue = MAIN_QUEUE;
      if (job.status === 'queued') job.status = 'paused';
    }
    this.queues = this.queues.filter((queue) => queue.name !== clean);
    this.notify();
    if (this.settings.queueRunning) this.schedule();
    return this.getQueues();
  }

  /** Moves a download up/down inside its queue to change its priority. */
  moveJob(id: string, direction: 'up' | 'down'): boolean {
    const job = this.getJob(id);
    if (!job) return false;
    // Completed downloads are history and no longer take part in queue order.
    const siblings = this.jobs.filter((item) => item.queue === job.queue && item.status !== 'completed');
    const index = siblings.findIndex((item) => item.id === id);
    const target = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= siblings.length) return false;
    const other = siblings[target];
    const a = this.jobs.indexOf(job);
    const b = this.jobs.indexOf(other);
    this.jobs[a] = other;
    this.jobs[b] = job;
    this.notify();
    return true;
  }

  /**
   * Appends a new download to the end of the list (and therefore to the end of
   * its queue) instead of the top: a freshly added file waits behind the ones
   * that were already there. The oldest entries fall off once the list is full.
   */
  private appendJob(job: DownloadJob): void {
    this.jobs.push(job);
    while (this.jobs.length > MAX_JOBS) this.jobs.shift();
  }

  /** Adds a job to a queue config when the user assigns a new custom queue. */
  private ensureQueue(name: string): void {    if (!this.queues.some((queue) => queue.name === name)) {
      this.queues = normalizeQueues(this.queues, [name]);
    }
  }

  onPostActions(listener: (actions: SchedulerPostActions, task: SchedulerTask) => void): () => void {
    this.on('post', listener);
    return () => this.off('post', listener);
  }

  /** Fires when every task of a queue has finished and the queue has an action. */
  onQueueDone(listener: (info: { queue: string; action: QueueFinishAction }) => void): () => void {
    this.on('queueDone', listener);
    return () => this.off('queueDone', listener);
  }

  getSnapshot(): EngineSnapshot {
    return {
      jobs: this.jobs.map((job) => ({ ...job, segments: job.segments.map((seg) => ({ ...seg })) })),
      stats: this.getStats(),
      settings: this.getSettings(),
      scheduler: this.getScheduler(),
      options: this.getOptions(),
      queues: this.getQueues(),
    };
  }

  getStats(): GlobalStats {
    const jobs = this.jobs;
    return {
      active: jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting').length,
      queued: jobs.filter((job) => job.status === 'queued').length,
      paused: jobs.filter((job) => job.status === 'paused' || job.status === 'failed').length,
      done: jobs.filter((job) => job.status === 'completed').length,
      total: jobs.length,
      speed: this.globalSpeed,
      limitEnabled: this.settings.limitEnabled,
      limitKbps: this.settings.limitKbps,
      queueRunning: this.settings.queueRunning,
    };
  }

  getJob(id: string): DownloadJob | undefined {
    return this.jobs.find((job) => job.id === id);
  }

  onUpdate(listener: (snapshot: EngineSnapshot) => void): () => void {
    this.on('update', listener);
    return () => this.off('update', listener);
  }

  onCompleted(listener: (job: DownloadJob) => void): () => void {
    this.on('completed', listener);
    return () => this.off('completed', listener);
  }

  private notify(persist = true): void {
    // A failing listener (a bridge client that vanished, a tray icon, a window
    // that is closing) must never abort the engine: `notify()` runs inside
    // `start()` and `pause()`, so a throw here would leak a runtime and wedge
    // every future download behind a slot that is never released.
    try {
      this.emit('update', this.getSnapshot());
    } catch (error) {
      console.error('[mobdi engine] an update listener failed:', error);
      this.log?.(`[engine] update listener failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    }
    if (persist) this.persistSoon();
  }

  private persistSoon(): void {
    const state: PersistedState = {
      version: STATE_VERSION,
      settings: this.settings,
      jobs: this.jobs,
      scheduler: this.scheduler,
      options: this.options,
      queues: this.queues,
    };
    this.store.schedule(state);
  }

  private startTicker(): void {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      this.runScheduler();
      if (this.runtimes.size === 0) {
        if (this.globalSpeed !== 0) {
          this.globalSpeed = 0;
          this.notify(false);
        }
        return;
      }
      const now = Date.now();
      let total = 0;
      for (const rt of this.runtimes.values()) {
        const job = rt.job;
        const previous = this.samples.get(job.id);
        this.samples.set(job.id, { bytes: job.downloaded, at: now });
        const seconds = previous ? Math.max(0.05, (now - previous.at) / 1000) : 0;
        const instant = previous ? Math.max(0, (job.downloaded - previous.bytes) / seconds) : 0;
        job.speed = Math.round(previous ? job.speed * 0.35 + instant * 0.65 : instant);
        job.connections = job.segments.filter((seg) => seg.status === 'active').length;
        const remaining = job.size > 0 ? job.size - job.downloaded : 0;
        job.eta = job.speed > 0 && remaining > 0 ? Math.round(remaining / job.speed) : 0;
        total += job.speed;
      }
      this.globalSpeed = total;
      this.notify(false);
    }, 500);
    this.ticker.unref?.();
  }

  /* ---------------------------------------------------------------- actions */

  /**
   * Reports whether an incoming link already has a live download, a completed
   * one or an existing file at the target path, so the UI can ask the user
   * instead of silently creating a duplicate.
   */
  async checkDuplicate(input: { url: string; dir?: string; filename?: string }): Promise<DuplicateCheck> {
    const url = String(input.url ?? '').trim();
    if (!url) throw new Error('URL is required');
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links are supported');
    const filename = sanitizeFilename(input.filename?.trim() || decodeFilenameFromUrl(url));
    const category = detectCategory(filename);
    const dir = (input.dir ?? '').trim() || this.options.saveTo.categoryDirs[category] || this.settings.lastDir;
    const savePath = path.join(dir, filename);
    let existing = false;
    try {
      existing = (await fsp.stat(savePath)).isFile();
    } catch {
      existing = false;
    }
    // A mirror link that produces the same file name in the same folder is a
    // duplicate too, so both the link and the target path are compared.
    const found = findDuplicateJob(this.jobs, { url, dir, filename });
    // "الكتابة على الملف الحالي": the same file is already partly downloaded by
    // a paused/failed job, so that job is resumed instead of adding another one.
    const resumeJobId =
      found?.recorded && sameTargetPath(found.recorded.savePath, savePath) ? found.recorded.id : undefined;
    // "فتح الملف الحالي" opens the file that already exists, which for a link
    // match may sit in another folder than the one being edited now.
    const openPath = existing ? savePath : await this.findExistingFile(dir, filename, found);
    return {
      url: parsed.toString(),
      filename,
      dir,
      savePath,
      openPath,
      existing,
      resumeJobId,
      match: found?.match ?? 'url',
      active: found?.active ? { ...found.active } : undefined,
      completed: found?.completed ? { ...found.completed } : undefined,
      recorded: found?.recorded ? { ...found.recorded } : undefined,
    };
  }

  /**
   * The file "فتح الملف الحالي" opens: the target path, the file a matching job
   * wrote into another folder, a numbered copy of it (`name (1).ext`) sitting in
   * the save folder, and finally the folder itself so the click never fails on a
   * path that no longer exists.
   */
  private async findExistingFile(
    dir: string,
    filename: string,
    found: { completed?: DownloadJob; recorded?: DownloadJob } | null,
  ): Promise<string | undefined> {
    const direct = await this.firstExistingFile([
      found?.completed?.savePath,
      found?.recorded?.savePath,
      path.join(dir, filename),
    ]);
    if (direct) return direct;

    const ext = path.extname(filename);
    const stem = ext ? filename.slice(0, -ext.length) : filename;
    const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exact = new RegExp(`^${escape(stem)}${escape(ext)}$`, 'i');
    const numbered = new RegExp(`^${escape(stem)} \\((\\d+)\\)${escape(ext)}$`, 'i');
    let entries: string[] = [];
    try {
      entries = await fsp.readdir(dir);
    } catch {
      entries = [];
    }
    const copies: { file: string; n: number }[] = [];
    for (const entry of entries) {
      if (exact.test(entry)) return path.join(dir, entry);
      const hit = numbered.exec(entry);
      if (hit) copies.push({ file: path.join(dir, entry), n: Number(hit[1]) });
    }
    // `name (1)`, `name (2)`, … hold the same file; the newest copy is the one
    // the last download wrote, so it is the one to open.
    copies.sort((a, b) => b.n - a.n);
    if (copies.length > 0) return copies[0].file;
    try {
      if ((await fsp.stat(dir)).isDirectory()) return dir;
    } catch {
      /* no folder either */
    }
    return undefined;
  }

  /** The first of these paths that is a file on disk, if any. */
  private async firstExistingFile(paths: (string | undefined)[]): Promise<string | undefined> {
    for (const candidate of paths) {
      if (!candidate) continue;
      try {
        if ((await fsp.stat(candidate)).isFile()) return candidate;
      } catch {
        /* not there */
      }
    }
    return undefined;
  }

  /** An in-flight job for the same link or target file, reused instead of duplicated. */
  private liveJobFor(url: string): DownloadJob | undefined {
    return findDuplicateJob(this.jobs, { url, dir: '', filename: '' })?.active;
  }

  /**
   * Target paths that queued/running downloads already reserved. A numbered
   * name must skip them, otherwise two adds pick `file (1).bin` and the second
   * write clobbers the first one's file before it is finished.
   * `includeStopped` also counts paused/failed/canceled jobs: their bytes sit in
   * the temp folder, so their path is taken even though no finished file exists.
   */
  private reservedPaths(except?: DownloadJob, includeStopped = false): Set<string> {
    const reserved = new Set<string>();
    for (const job of this.jobs) {
      if (job === except) continue;
      if (!includeStopped && !isLiveStatus(job.status)) continue;
      reserved.add(normalizePathKey(job.savePath));
    }
    return reserved;
  }

  /**
   * Destination of a new/re-added download: the exact existing path for
   * "overwrite", a free numbered path for "rename" (default). The job's file
   * name follows the resolved path so the list, the completion dialog and the
   * file on disk never disagree.
   */
  private async duplicateTarget(
    dir: string,
    filename: string,
    action: DuplicateAction | undefined,
    overrideFromDialog?: DuplicateAction,
    except?: DownloadJob,
  ): Promise<{ filename: string; savePath: string }> {
    // Honor the dialog-chosen action first, then remembered rule, then global setting
    const userAction = overrideFromDialog ?? action;
    const rule = userAction ?? (this.options.downloads.duplicate === 'overwrite' ? 'overwrite' : 'rename');
    if (rule === 'overwrite') return { filename, savePath: path.join(dir, filename) };
    // A plain download writes into its temp folder until it finishes, so an
    // unfinished job of the same file has no file on disk to make the name
    // collide. Its recorded path must be skipped too, otherwise "rename" would
    // silently pick the very name that is already taken.
    const reserved = this.reservedPaths(except, true);
    const savePath = await uniquePath(dir, filename, (candidate) => reserved.has(normalizePathKey(candidate)));
    return { filename: path.basename(savePath) || filename, savePath };
  }

  async add(input: JobInit): Promise<DownloadJob> {
    const url = String(input.url ?? '').trim();
    if (!url) throw new Error('URL is required');
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links are supported');

    // Multi-click guard: a link that is already queued or running is reused.
    if (!input.allowDuplicate) {
      const live = this.liveJobFor(url);
      if (live) {
        if (input.startNow !== false) void this.start(live.id);
        return live;
      }
    }

    const filename = sanitizeFilename(input.filename?.trim() || decodeFilenameFromUrl(url));
    const extension = /\.([a-z0-9]{1,12})$/i.exec(filename)?.[1] ?? '';
    const category =
      (input.category && input.category.trim()) ||
      categoryForExtension(extension, this.options.saveTo.categories) ||
      detectCategory(filename);
    const dir =
      (input.dir ?? '').trim() || this.options.saveTo.categoryDirs[category] || this.settings.lastDir;
    const target = await this.duplicateTarget(dir, filename, input.duplicateAction);
    const savePath = target.savePath;
    const queue = normalizeQueueName(input.queue) ?? MAIN_QUEUE;
    this.ensureQueue(queue);

    let maxConnections = input.maxConnections ?? this.settings.maxConnections;
    try {
      const host = new URL(url).hostname.toLowerCase();
      const override = this.options.connection.perHost.find(
        (entry) => host === entry.host || host.endsWith(`.${entry.host}`),
      );
      if (override) maxConnections = Math.min(maxConnections, override.max);
    } catch {
      /* host parsing is best-effort */
    }

    const job: DownloadJob = {
      id: crypto.randomUUID(),
      url: parsed.toString(),
      filename: target.filename,
      dir,
      savePath,
      category,
      description: input.description ?? '',
      headers: input.headers ?? {},
      queue,
      status: 'queued',
      size: 0,
      downloaded: 0,
      resumable: false,
      contentType: '',
      segments: [],
      maxConnections: clamp(Math.round(maxConnections), 1, 32),
      speedLimit: 0,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: Date.now(),
      // An overwrite keeps the decided target: re-probing the link would rename
      // the job through uniquePath and silently create a numbered copy.
      autoName: !input.filename && input.duplicateAction !== 'overwrite',
      autoCategory: !input.category,
      needsProbe: true,
      completion: defaultCompletion(),
    };

    this.appendJob(job);
    this.notify();

    if (input.startNow === false) {
      job.status = input.defer ? 'paused' : 'queued';
      this.notify();
      if (!input.defer) this.schedule();
    } else {
      void this.start(job.id);
    }
    return job;
  }

  /** Adds an HLS/DASH stream; the run loop downloads segments and muxes them. */
  async addStream(input: StreamInit): Promise<DownloadJob> {
    const url = String(input.url ?? '').trim();
    if (!url) throw new Error('URL is required');
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links are supported');
    const kind = input.kind ?? streamKindOf(url);
    if (!kind) throw new Error('Only .m3u8 and .mpd stream manifests are supported');

    if (!input.allowDuplicate) {
      const live = this.liveJobFor(url);
      if (live) {
        if (input.startNow !== false) void this.start(live.id);
        return live;
      }
    }
    const format = input.format ?? this.options.downloads.streamFormat;

    let baseName = decodeFilenameFromUrl(url).replace(/\.(m3u8|mpd)$/i, '') || 'video';
    baseName = sanitizeFilename(baseName.replace(/\.[a-z0-9]{1,5}$/i, ''));
    const filename = sanitizeFilename(input.filename?.trim() || `${baseName}.${format}`);
    const category = 'video';
    const dir = (input.dir ?? '').trim() || this.options.saveTo.categoryDirs[category] || this.settings.lastDir;
    const target = await this.duplicateTarget(dir, filename, input.duplicateAction);
    const savePath = target.savePath;
    const queue = normalizeQueueName(input.queue) ?? MAIN_QUEUE;
    this.ensureQueue(queue);

    const job: DownloadJob = {
      id: crypto.randomUUID(),
      url: parsed.toString(),
      filename: target.filename,
      dir,
      savePath,
      category,
      description: '',
      headers: input.headers ?? {},
      queue,
      status: 'queued',
      size: 0,
      downloaded: 0,
      resumable: false,
      contentType: 'video/*',
      segments: [],
      maxConnections: this.settings.maxConnections,
      speedLimit: 0,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: Date.now(),
      autoName: false,
      autoCategory: false,
      needsProbe: false,
      completion: defaultCompletion(),
      stream: { kind, format, variantUrl: input.variantUrl, audioUrl: input.audioUrl, label: input.label },
    };

    this.appendJob(job);
    this.notify();
    if (input.startNow === false) {
      if (input.defer) {
        job.status = 'paused';
        this.notify();
      } else {
        this.schedule();
      }
    } else {
      void this.start(job.id);
    }
    return job;
  }

  /**
   * Adds a video page (YouTube, Facebook, TikTok, …): yt-dlp resolves the
   * rendition, downloads it with its audio track and embeds the subtitles the
   * user asked for.
   */
  async addVideo(input: VideoInit): Promise<DownloadJob> {
    const url = String(input.url ?? '').trim();
    if (!url) throw new Error('URL is required');
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links are supported');
    if (!input.formatId) throw new Error('Choose a quality first');

    if (!input.allowDuplicate) {
      const live = this.liveJobFor(url);
      if (live) {
        if (input.startNow !== false) void this.start(live.id);
        return live;
      }
    }

    const container = input.kind === 'audio' ? 'mp3' : input.ext === 'mkv' ? 'mkv' : 'mp4';
    let baseName = String(input.filename ?? '').trim();
    if (!baseName) {
      baseName = sanitizeFilename(`${input.title || 'video'}`).replace(/\.[a-z0-9]{1,5}$/i, '') || 'video';
      baseName = `${baseName}.${container}`;
    }
    const rawFilename = sanitizeFilename(baseName);
    const filename = input.kind === 'audio' ? rawFilename : withQualityTag(rawFilename, input.label);
    const category = 'video';
    const dir = (input.dir ?? '').trim() || this.options.saveTo.categoryDirs[category] || this.settings.lastDir;
    const target = await this.duplicateTarget(dir, filename, input.duplicateAction);
    const queue = normalizeQueueName(input.queue) ?? MAIN_QUEUE;
    this.ensureQueue(queue);

    const job: DownloadJob = {
      id: crypto.randomUUID(),
      url: parsed.toString(),
      filename: target.filename,
      dir,
      savePath: target.savePath,
      category,
      description: '',
      headers: {},
      queue,
      status: 'queued',
      size: Math.max(0, Math.round(Number(input.size ?? 0) || 0)),
      downloaded: 0,
      resumable: false,
      contentType: input.kind === 'audio' ? 'audio/*' : 'video/*',
      segments: [],
      maxConnections: PARALLEL_CONNECTIONS,
      speedLimit: 0,
      speed: 0,
      eta: 0,
      connections: 0,
      createdAt: Date.now(),
      autoName: false,
      autoCategory: false,
      needsProbe: false,
      completion: defaultCompletion(),
      video: {
        formatId: input.formatId,
        kind: input.kind ?? 'video',
        ext: container,
        label: input.label,
        subtitles: input.subtitles ?? [],
      },
    };

    this.appendJob(job);
    this.notify();
    if (input.startNow === false) {
      if (input.defer) {
        job.status = 'paused';
        this.notify();
      } else {
        this.schedule();
      }
    } else {
      void this.start(job.id);
    }
    return job;
  }

  /**
   * Binaries and folders the playlist workers need. The playlist queue is its
   * own engine, but it downloads through the very same yt-dlp/FFmpeg pair.
   */
  playlistEnvironment(): { ytDlpPath: string; ffmpegPath: string; tempRoot: string; defaultDir: string } {
    return {
      ytDlpPath: this.ytDlpPath,
      ffmpegPath: this.ffmpegPath,
      tempRoot: this.tempRoot,
      defaultDir: this.options.saveTo.categoryDirs.video || this.settings.lastDir,
    };
  }

  /** Every quality, the audio and the subtitles a video page offers. */
  async probeVideo(url: string): Promise<VideoProbe> {
    return probeVideoPage(url, { timeoutMs: 45_000, binary: this.ytDlpPath });
  }

  /**
   * Saves one subtitle track of a video page as `.srt` next to the video
   * downloads — the subtitle rows the browser button offers.
   */
  async downloadSubtitles(input: {
    url: string;
    lang: string;
    title?: string;
  }): Promise<{ savePath: string; size: number }> {
    const url = String(input.url ?? '').trim();
    const lang = String(input.lang ?? '').trim();
    if (!url) throw new Error('URL is required');
    if (!lang) throw new Error('Choose a subtitle language first');
    const dir = this.options.saveTo.categoryDirs.video || this.settings.lastDir;
    const base = sanitizeFilename(`${input.title || 'video'}`).replace(/\.[a-z0-9]{1,5}$/i, '') || 'video';
    const code = sanitizeFilename(lang.replace(/\.\*/g, '')) || 'sub';
    return downloadVideoSubtitles({
      url,
      lang,
      dir,
      filename: `${base}.${code}.srt`,
      tempDir: path.join(this.tempRoot, `subs-${crypto.randomUUID()}`),
      ytDlpPath: this.ytDlpPath,
      ffmpegPath: this.ffmpegPath,
    });
  }

  /** Adds several URLs at once (batch dialog / grabber selection). */
  async addMany(inputs: JobInit[]): Promise<DownloadJob[]> {
    const created: DownloadJob[] = [];
    for (const input of inputs.slice(0, 5000)) created.push(await this.add(input));
    return created;
  }

  /**
   * Starts one download. `origin` says who asked: a click ("manual") opens the
   * progress window in front, while its queue ("queue") runs it in the
   * background behind its tray icon. Queue membership never blocks either.
   */
  async start(id: string, origin: 'manual' | 'queue' = 'manual'): Promise<void> {
    const job = this.getJob(id);
    if (!job) return;

    if (job.status === 'completed') return;
    // A job that is still aborting its previous run must settle first.
    const stopping = this.completion.get(id);
    if (stopping) await stopping;
    if (this.runtimes.has(id) || this.starting.has(id)) return;
    // Manual downloads never wait behind a queue or a concurrency limit: the
    // user asked for this file now. Only the queue runner honours the global
    // and per-queue slot limits.
    if (origin === 'queue' && !this.hasFreeSlot(job)) {
      this.manualQueued.add(id);
      job.status = 'queued';
      job.error = undefined;
      this.notify();
      this.schedule();
      return;
    }
    this.starting.add(id);
    this.manualQueued.delete(id);
    job.queueStarted = origin === 'queue';

    let resolveCompletion: () => void = () => {};
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    this.completion.set(id, completion);
    this.resolveCompletion.set(id, resolveCompletion);

    const rt: Runtime = { job, abort: new AbortController(), segCtrls: new Map(), paused: false, halt: false };
    this.starting.delete(id);
    this.runtimes.set(id, rt);
    job.status = 'connecting';
    job.error = undefined;
    job.startedAt ??= Date.now();
    this.samples.set(id, { bytes: job.downloaded, at: Date.now() });
    this.notify();

    try {
      if (job.stream) await this.runStream(job, rt);
      else if (job.video) await this.runVideo(job, rt);
      else await this.run(job, rt);
    } catch (error) {
      if (!rt.paused && !rt.abort.signal.aborted) {
        job.status = 'failed';
        job.error = describeError(error);
      }
    } finally {
      rt.segCtrls.forEach((ctrl) => ctrl.abort());
      this.runtimes.delete(id);
      this.starting.delete(id);
      this.samples.delete(id);
      job.connections = 0;
      job.speed = 0;
      job.eta = 0;
      this.finalizeJob(job, rt.paused);
      this.completion.delete(id);
      this.resolveCompletion.delete(id);
      resolveCompletion();
      this.notify();
      this.schedule();
    }
  }

  /** Settle status and counters once a run loop has stopped. */
  private finalizeJob(job: DownloadJob, paused: boolean): void {
    if (paused && job.status !== 'completed') job.status = 'paused';
    // Stream and site-video jobs count real bytes as they arrive; there are no
    // segments to sum.
    if (job.status !== 'completed' && !job.stream && !job.video) job.downloaded = sumDownloaded(job.segments);
    if (job.status === 'completed') this.queueDone(job.queue);
  }

  pause(id: string): void {
    const job = this.getJob(id);
    if (!job) return;
    this.manualQueued.delete(id);
    const rt = this.runtimes.get(id);
    if (rt) {
      rt.paused = true;
      rt.abort.abort();
      rt.segCtrls.forEach((ctrl) => ctrl.abort());
    }
    job.segments.forEach((seg) => {
      if (seg.status === 'active') seg.status = 'pending';
    });
    if (!job.video && !job.stream) job.downloaded = sumDownloaded(job.segments);
    job.speed = 0;
    job.eta = 0;
    job.connections = 0;
    if (job.status !== 'completed' && job.status !== 'canceled') job.status = 'paused';
    // A freed slot lets the next queued item start straight away.
    this.notify();
    this.schedule();
  }

  async pauseAndWait(id: string): Promise<void> {
    this.pause(id);
    const pending = this.completion.get(id);
    if (pending) await pending;
  }

  /**
   * Takes a waiting download out of its queue without deleting it: a live
   * transfer is paused, a queued one simply becomes paused, and the row stays
   * in the list. This is the "remove from queue" action of the context menu.
   */
  unqueue(id: string): void {
    const job = this.getJob(id);
    if (!job) return;
    this.manualQueued.delete(id);
    if (job.status === 'downloading' || job.status === 'connecting') {
      this.pause(id);
      return;
    }
    if (job.status === 'queued') {
      job.segments.forEach((seg) => {
        if (seg.status === 'active') seg.status = 'pending';
      });
      job.speed = 0;
      job.eta = 0;
      job.connections = 0;
      job.status = 'paused';
      this.notify();
    }
  }

  async resume(id: string): Promise<void> {    const job = this.getJob(id);
    if (!job || job.status === 'completed') return;
    // Manual intent, so it may run even in a stopped queue; `start()` still
    // applies the slot limit and leaves the item waiting when nothing is free.
    this.manualQueued.add(id);
    await this.start(id);
  }

  async restart(id: string): Promise<void> {
    const job = this.getJob(id);
    if (!job) return;
    await this.pauseAndWait(id);
    await fsp.rm(this.jobTempDir(job), { recursive: true, force: true });
    job.segments = [];
    job.downloaded = 0;
    job.size = 0;
    job.error = undefined;
    job.needsProbe = true;
    job.status = 'paused';
    await this.start(id);
  }

  async remove(id: string, options: { deleteFile?: boolean } = {}): Promise<void> {
    const job = this.getJob(id);
    if (!job) return;
    await this.pauseAndWait(id);
    this.manualQueued.delete(id);
    this.starting.delete(id);
    this.jobs = this.jobs.filter((item) => item.id !== id);
    await fsp.rm(this.jobTempDir(job), { recursive: true, force: true }).catch(() => {});
    // Only the job's own unfinished staging file; the target file is never
    // touched unless the caller explicitly asked to delete it.
    await discardFile(stagedPathFor(job.savePath));
    if (options.deleteFile) await fsp.rm(job.savePath, { force: true }).catch(() => {});
    this.notify();
  }

  /**
   * Only the browser context a server may need is carried over: a hand-off
   * header set never becomes arbitrary request headers.
   */
  private pickHeaders(input: Record<string, string> | undefined): Record<string, string> {
    const allowed = new Set(['user-agent', 'referer', 'origin', 'cookie', 'accept', 'accept-language']);
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(input ?? {})) {
      const key = name.toLowerCase();
      if (!allowed.has(key) || typeof value !== 'string' || !value) continue;
      const canonical = key
        .split('-')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join('-');
      out[canonical] = value;
    }
    return out;
  }

  /**
   * Probes a replacement URL and compares it with the job as it is: same size
   * and file name mean the already-downloaded bytes can be resumed.
   */
  async checkRefreshAddress(
    id: string,
    url: string,
    headers: Record<string, string> = {},
  ): Promise<RefreshCheck> {
    const job = this.getJob(id);
    if (!job) throw new Error('Download not found');
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links are supported');
    const info = await this.probe(parsed.toString(), { ...job.headers, ...this.pickHeaders(headers) });
    const bothSizes = job.size > 0 && info.size > 0;
    const sizeMatches = !bothSizes || job.size === info.size;
    const nameMatches = info.filename.toLowerCase() === job.filename.toLowerCase();
    return {
      url: parsed.toString(),
      resolvedUrl: info.resolvedUrl,
      filename: info.filename,
      size: info.size,
      contentType: info.contentType,
      resumable: info.resumable,
      currentFilename: job.filename,
      currentSize: job.size,
      downloaded: job.downloaded,
      sizeMatches,
      nameMatches,
      mismatch: !sizeMatches ? 'size' : !nameMatches ? 'name' : null,
    };
  }

  /**
   * Replaces the job's address and resumes it. Segments and their part files are
   * kept, so the transfer continues from the exact saved offset; if the probe
   * shows the new link is a different size, `prepare` drops the stale bytes and
   * starts from zero rather than mixing two files. With `start = false` only the
   * address is repaired: the download stays paused until the user resumes it.
   */
  async refreshAddress(
    id: string,
    url: string,
    headers: Record<string, string> = {},
    start = true,
  ): Promise<DownloadJob> {
    const job = this.getJob(id);
    if (!job) throw new Error('Download not found');
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links are supported');
    await this.pauseAndWait(id);
    job.url = parsed.toString();
    job.resolvedUrl = undefined;
    job.headers = { ...job.headers, ...this.pickHeaders(headers) };
    job.needsProbe = true;
    job.error = undefined;
    this.notify();
    if (start) await this.start(id);
    return job;
  }

  /** Starts everything unfinished — through the queue, never past its limit. */
  async startAll(origin: 'manual' | 'queue' = 'manual'): Promise<void> {
    void origin;
    for (const job of this.jobs) {
      if (job.status !== 'paused' && job.status !== 'failed' && job.status !== 'queued') continue;
      this.manualQueued.add(job.id);
      job.status = 'queued';
      job.error = undefined;
    }
    this.notify();
    this.schedule();
  }

  pauseAll(): void {
    const active = this.jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting');
    for (const job of active) this.abortRuntime(job.id);
    for (const job of this.jobs) {
      if (job.status !== 'downloading' && job.status !== 'connecting' && job.status !== 'queued') continue;
      this.manualQueued.delete(job.id);
      job.segments.forEach((seg) => {
        if (seg.status === 'active') seg.status = 'pending';
      });
      if (!job.video && !job.stream) job.downloaded = sumDownloaded(job.segments);
      job.speed = 0;
      job.eta = 0;
      job.connections = 0;
      job.status = 'paused';
    }
    this.notify();
  }

  async removeCompleted(): Promise<void> {
    const done = this.jobs.filter((job) => job.status === 'completed');
    for (const job of done) await this.remove(job.id);
  }

  /** The master switch: starts or stops every queue at once. */
  setQueueRunning(running: boolean): void {
    this.settings.queueRunning = running;
    this.queues = this.queues.map((queue) => ({ ...queue, running }));
    if (running) {
      // Resume everything that was waiting or paused, like "Start all",
      // so pressing "Start queue" actually begins downloading.
      for (const job of this.jobs) {
        if (job.status !== 'paused' && job.status !== 'failed' && job.status !== 'queued') continue;
        this.manualQueued.add(job.id);
        job.status = 'queued';
        job.error = undefined;
      }
      this.notify();
      this.schedule();
      return;
    }

    // Stop: close the switch *first*, then halt the live downloads without
    // re-entering the scheduler for every item. Calling `pause()` per job would
    // run `schedule()` in the middle of the loop, which could start a waiting
    // item again while the queue is being stopped and flood the bridge.
    const active = this.jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting');
    for (const job of active) this.abortRuntime(job.id);
    for (const job of this.jobs) {
      this.manualQueued.delete(job.id);
      if (job.status !== 'downloading' && job.status !== 'connecting' && job.status !== 'queued') continue;
      job.segments.forEach((seg) => {
        if (seg.status === 'active') seg.status = 'pending';
      });
      if (!job.video && !job.stream) job.downloaded = sumDownloaded(job.segments);
      job.speed = 0;
      job.eta = 0;
      job.connections = 0;
      job.status = 'paused';
    }
    this.notify();
  }

  /** Aborts a running job without touching the scheduler or emitting an update. */
  private abortRuntime(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    rt.paused = true;
    rt.abort.abort();
    rt.segCtrls.forEach((ctrl) => ctrl.abort());
  }

  /**
   * Starts one queue on its own: unlocks it, resumes what it left unfinished
   * (when auto-resume is on) and lets the runner fill it up to its limit.
   */
  startQueue(name: string, origin: 'manual' | 'queue' = 'queue'): void {
    const clean = normalizeQueueName(name) ?? MAIN_QUEUE;
    this.ensureQueue(clean);
    const config = this.queues.find((queue) => queue.name === clean);
    if (config) config.running = true;
    this.settings.queueRunning = true;
    if (config?.autoResume !== false) {
      for (const job of this.jobs) {
        if (job.queue === clean && job.status === 'paused') {
          this.manualQueued.add(job.id);
          job.status = 'queued';
          job.error = undefined;
        }
      }
    }
    void origin;
    this.notify();
    this.schedule();
  }

  /** Stops one queue: pauses its live and waiting items, leaves other queues be. */
  stopQueue(name: string): void {
    const clean = normalizeQueueName(name) ?? MAIN_QUEUE;
    const config = this.queues.find((queue) => queue.name === clean);
    if (config) config.running = false;
    const affected = this.jobs.filter((job) => job.queue === clean);
    const active = affected.filter((job) => job.status === 'downloading' || job.status === 'connecting');
    for (const job of active) this.abortRuntime(job.id);
    for (const job of affected) {
      this.manualQueued.delete(job.id);
      if (job.status !== 'downloading' && job.status !== 'connecting' && job.status !== 'queued') continue;
      job.segments.forEach((seg) => {
        if (seg.status === 'active') seg.status = 'pending';
      });
      if (!job.video && !job.stream) job.downloaded = sumDownloaded(job.segments);
      job.speed = 0;
      job.eta = 0;
      job.connections = 0;
      job.status = 'paused';
    }
    if (this.queues.every((queue) => !queue.running)) this.settings.queueRunning = false;
    this.notify();
    this.schedule();
  }

  /**
   * Moves and/or renames a finished file and keeps the job pointing at it.
   * Only completed downloads are movable: an unfinished job's part files belong
   * to its temporary segments.
   */
  async relocateJobFile(id: string, target: { dir?: string; filename?: string; path?: string }): Promise<DownloadJob> {
    const job = this.getJob(id);
    if (!job) throw new Error('Download not found');
    if (job.status !== 'completed') throw new Error('Only a finished download can be moved');
    const source = job.savePath;
    if (!fs.existsSync(source)) throw new Error('The file is missing on disk');
    const pathInput = (target.path ?? '').trim();
    const dirInput = (target.dir ?? '').trim();
    const nameInput = (target.filename ?? '').trim();
    if (!pathInput && !dirInput && !nameInput) return job;
    let resolvedDir: string;
    let filename: string;
    if (pathInput) {
      const wanted = path.resolve(pathInput);
      resolvedDir = path.dirname(wanted);
      filename = sanitizeFilename(path.basename(wanted));
    } else {
      resolvedDir = dirInput ? path.resolve(dirInput) : path.dirname(source);
      filename = nameInput ? sanitizeFilename(nameInput) : path.basename(source);
    }
    if (!filename) throw new Error('File name is required');
    const wanted = path.join(resolvedDir, filename);
    if (path.resolve(wanted) === path.resolve(source)) return job;
    // A drive root ("D:\") already exists: mkdir on it fails with EPERM on Windows.
    if (!fs.existsSync(resolvedDir)) await fsp.mkdir(resolvedDir, { recursive: true });
    let finalPath = wanted;
    if (fs.existsSync(finalPath)) {
      const extension = path.extname(finalPath);
      const stem = path.basename(finalPath, extension);
      let copy = 1;
      do {
        finalPath = path.join(resolvedDir, `${stem} (${copy})${extension}`);
        copy += 1;
      } while (fs.existsSync(finalPath));
    }
    try {
      await fsp.rename(source, finalPath);
    } catch {
      // Another volume cannot be renamed into place: copy, then drop the source.
      await fsp.copyFile(source, finalPath);
      await fsp.rm(source, { force: true });
    }
    job.savePath = finalPath;
    job.dir = resolvedDir;
    job.filename = path.basename(finalPath);
    this.notify();
    return job;
  }

  /** Move only (keep the current name); used by the "Change location" action. */
  async moveJobFile(id: string, dir: string): Promise<DownloadJob> {
    return this.relocateJobFile(id, { dir });
  }

  /**
   * The single "Browse/Move" action of the properties dialog. A finished file is
   * moved to the chosen path; an unfinished one simply remembers the new target,
   * so the assembled file lands there. Stream/video jobs that are running are
   * paused first because their encoder already holds an output path.
   */
  async changeSavePath(id: string, targetPath: string): Promise<DownloadJob> {
    const job = this.getJob(id);
    if (!job) throw new Error('Download not found');
    const raw = String(targetPath ?? '').trim();
    if (!raw) throw new Error('Path is required');
    const wanted = path.resolve(raw);
    const filename = sanitizeFilename(path.basename(wanted));
    if (!filename) throw new Error('File name is required');
    const dir = path.dirname(wanted);
    const finalPath = path.join(dir, filename);
    if (job.status === 'completed') {
      return this.relocateJobFile(id, { path: finalPath });
    }
    if ((job.stream || job.video) && (job.status === 'downloading' || job.status === 'connecting')) {
      await this.pauseAndWait(id);
    }
    job.dir = dir;
    job.filename = filename;
    job.savePath = finalPath;
    job.error = undefined;
    this.notify();
    return job;
  }

  setJobOptions(
    id: string,
    options: { maxConnections?: number; speedLimit?: number; queue?: string; completion?: Partial<CompletionOptions> },
  ): void {
    const job = this.getJob(id);
    if (!job) return;
    if (options.maxConnections !== undefined) job.maxConnections = clamp(Math.round(options.maxConnections), 1, 32);
    if (options.speedLimit !== undefined) job.speedLimit = Math.max(0, Math.round(options.speedLimit));
    if (options.queue !== undefined) {
      const next = normalizeQueueName(options.queue);
      if (next && next !== job.queue) {
        job.queue = next;
        this.ensureQueue(next);
        // A download moved to another queue takes the last place there.
        const index = this.jobs.indexOf(job);
        if (index >= 0) {
          this.jobs.splice(index, 1);
          this.jobs.push(job);
        }
      } else if (next) {
        job.queue = next;
        this.ensureQueue(next);
      }
    }
    if (options.completion) job.completion = normalizeCompletion({ ...job.completion, ...options.completion });
    this.notify();
  }

  /* ---------------------------------------------------------------- scheduler */

  getScheduler(): SchedulerTask[] {
    return this.scheduler.map((task) => ({ ...task, days: [...task.days] }));
  }

  addSchedulerTask(input: Partial<SchedulerTask>): SchedulerTask {
    const task = normalizeSchedulerTask(input);
    if (!task) throw new Error('Invalid time — use HH:MM (24h)');
    this.scheduler.push(task);
    this.scheduler.sort((a, b) => a.time.localeCompare(b.time));
    this.notify();
    return task;
  }

  updateSchedulerTask(id: string, patch: Partial<SchedulerTask>): SchedulerTask | null {
    const index = this.scheduler.findIndex((task) => task.id === id);
    if (index < 0) return null;
    const merged = normalizeSchedulerTask({ ...this.scheduler[index], ...patch, id });
    if (!merged) throw new Error('Invalid time — use HH:MM (24h)');
    this.scheduler[index] = merged;
    this.scheduler.sort((a, b) => a.time.localeCompare(b.time));
    this.notify();
    return merged;
  }

  removeSchedulerTask(id: string): boolean {
    const next = this.scheduler.filter((task) => task.id !== id);
    if (next.length === this.scheduler.length) return false;
    this.scheduler = next;
    this.notify();
    return true;
  }

  /** Fires every task that is due in the current minute (never twice per minute). */
  runScheduler(now = new Date()): void {
    if (this.scheduler.length === 0) return;
    const key = minuteKey(now);
    const due = dueSchedulerTasks(this.scheduler, now);
    for (const task of due) {
      task.lastRun = key;
      this.applySchedulerAction(task);
    }
    const stops = dueSchedulerStops(this.scheduler, now);
    for (const task of stops) {
      task.lastStop = key;
      this.stopQueueFor(task);
      this.applyPostActions(task);
    }
    if (due.length > 0 || stops.length > 0) this.notify();
  }

  private applySchedulerAction(task: SchedulerTask): void {
    switch (task.action) {
      case 'startAll':
        void this.startAll('queue');
        break;
      case 'stopAll':
        this.pauseAll();
        break;
      case 'startQueue':
        this.startQueue(task.queue ?? MAIN_QUEUE);
        break;
      case 'stopQueue':
        this.stopQueue(task.queue ?? MAIN_QUEUE);
        break;
    }
  }

  private stopQueueFor(task: SchedulerTask): void {
    if (task.queue) this.stopQueue(task.queue);
    else this.pauseAll();
  }

  /**
   * Reports a finished queue once nothing is left in it. The host turns the
   * queue's `onFinish` action into a cancelable countdown.
   */
  private queueDone(name: string): void {
    if (!queueFinished(this.jobs, name)) return;
    const config = this.queues.find((queue) => queue.name === name);
    const action = config?.onFinish ?? 'none';
    if (action === 'none') return;
    this.emit('queueDone', { queue: name, action });
  }

  private applyPostActions(task: SchedulerTask): void {
    const post = normalizePost(task.post);
    if (post.retryFailed) {
      for (const job of this.jobs) if (job.status === 'failed') void this.start(job.id);
    }
    if (post.disconnect || post.exit || post.shutdown || post.sleep || post.hibernate) {
      this.emit('post', post, { ...task });
    }
  }

  updateSettings(patch: Partial<Settings>): Settings {
    this.settings = normalizeSettings({ ...this.settings, ...patch });
    this.buckets.clear();
    this.enforceQueueLimits();
    this.notify();
    if (this.settings.queueRunning) this.schedule();
    return this.getSettings();
  }

  async setLanguage(language: 'en' | 'ar'): Promise<Settings> {
    return this.updateSettings({ language });
  }

  /** True when one more download may run now, for this queue and globally. */
  private hasFreeSlot(job: DownloadJob): boolean {
    const active = this.jobs.filter((item) => item.status === 'downloading' || item.status === 'connecting');
    if (active.length + this.starting.size >= this.settings.maxConcurrent) return false;
    const inQueue = active.filter((item) => item.queue === job.queue).length;
    return inQueue < queueLimit(this.queues, job.queue);
  }

  /**
   * Queue runner: starts queued jobs while the queue is running, honouring the
   * global limit and each queue's own concurrency limit (1–10). Each start goes
   * through `start()` alone, so a limit of 1 keeps exactly one download busy.
   */
  private schedule(): void {
    if (this.scheduling) return;
    if (!this.settings.queueRunning && this.manualQueued.size === 0) return;
    this.scheduling = true;
    try {
      const active = this.jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting');
      let running = active.length;
      for (const job of this.jobs) {
        if (job.status !== 'queued') continue;
        if (running >= this.settings.maxConcurrent) break;
        // A stopped queue waits until it is started again; other queues go on.
        // Items the user started by hand may run even then.
        const manual = this.manualQueued.has(job.id);
        if (!manual && (!this.settings.queueRunning || !queueRunning(this.queues, job.queue))) continue;
        const perQueue = active.filter((item) => item.queue === job.queue).length;
        const limit = queueLimit(this.queues, job.queue);
        if (perQueue >= limit) continue;
        running += 1;
        active.push(job);
        void this.start(job.id, 'queue');
      }
    } finally {
      this.scheduling = false;
    }
  }

  /**
   * Stops downloads that exceed the current global or per-queue limit, keeping
   * the earliest items of the list running. Used when a limit is lowered.
   */
  private enforceQueueLimits(): void {
    const active = this.jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting');
    if (active.length === 0) return;
    const perQueue = new Map<string, number>();
    let running = 0;
    for (const job of active) {
      const used = perQueue.get(job.queue) ?? 0;
      if (running >= this.settings.maxConcurrent || used >= queueLimit(this.queues, job.queue)) {
        this.pause(job.id);
        continue;
      }
      perQueue.set(job.queue, used + 1);
      running += 1;
    }
  }

  /* -------------------------------------------------------------- internals */

  private jobTempDir(job: DownloadJob): string {
    return path.join(this.tempRoot, job.id);
  }

  private segFile(job: DownloadJob, seg: SegmentState): string {
    return path.join(this.jobTempDir(job), `seg-${seg.index}.part`);
  }

  async probe(url: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<ProbeResult> {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links are supported');
    const merged = { ...DEFAULT_HEADERS, ...headers };
    let response = await mediaFetch(parsed.toString(), {
      headers: { ...merged, Range: 'bytes=0-0' },
      redirect: 'follow',
      signal,
    });

    let size = 0;
    let resumable = false;
    if (response.status === 206) {
      const range = response.headers.get('content-range') ?? '';
      const match = /\/(\d+)\s*$/.exec(range);
      if (match) size = Number(match[1]);
      resumable = size > 0;
      await cancelBody(response);
    } else if (response.ok) {
      const length = Number(response.headers.get('content-length') ?? '0');
      size = Number.isFinite(length) && length > 0 ? length : 0;
      resumable = size > 0 && /bytes/i.test(response.headers.get('accept-ranges') ?? '');
      await cancelBody(response);
    } else {
      const status = response.status;
      const statusText = response.statusText;
      await cancelBody(response);
      throw new HttpStatusError(status, statusText);
    }

    if (size === 0) {
      // Some servers answer 206 without a usable total; ask again without Range.
      try {
        response = await mediaFetch(parsed.toString(), { headers: merged, redirect: 'follow', signal });
        if (response.ok) {
          const length = Number(response.headers.get('content-length') ?? '0');
          if (Number.isFinite(length) && length > 0) size = length;
          const disposition = response.headers.get('content-disposition');
          if (disposition && !resumable) {
            resumable = /bytes/i.test(response.headers.get('accept-ranges') ?? '');
          }
        }
      } catch {
        /* keep the zero size, the download will stream open-ended */
      }
      await cancelBody(response);
    }

    const disposition = parseContentDisposition(response.headers.get('content-disposition'));
    const filename = sanitizeFilename(disposition ?? decodeFilenameFromUrl(response.url || parsed.toString()));
    const contentType = response.headers.get('content-type') ?? '';
    return {
      url: parsed.toString(),
      resolvedUrl: response.url || parsed.toString(),
      filename,
      size,
      contentType,
      resumable,
      category: detectCategory(filename, contentType),
    };
  }

  private async prepare(job: DownloadJob, rt: Runtime): Promise<void> {
    const mustProbe = job.needsProbe === true || job.size <= 0 || job.segments.length === 0;
    if (!mustProbe) return;

    const previousSize = job.size;
    let info: ProbeResult;
    info = await this.probe(job.url, job.headers, rt.abort.signal);
    job.size = info.size;
    job.resumable = info.resumable;
    job.contentType = info.contentType;
    job.resolvedUrl = info.resolvedUrl;

    if (job.autoName) {
      // The name is only known after the probe; keep a numbered name free of
      // both files on disk and paths reserved by other queued downloads.
      const reserved = this.reservedPaths(job);
      job.savePath = await uniquePath(job.dir, sanitizeFilename(info.filename), (candidate) =>
        reserved.has(normalizePathKey(candidate)),
      );
      job.filename = path.basename(job.savePath);
    }
    if (job.autoCategory) job.category = info.category;

    if (previousSize > 0 && info.size > 0 && previousSize !== info.size) {
      // The refreshed address points at a different file: start from scratch.
      await fsp.rm(this.jobTempDir(job), { recursive: true, force: true });
      job.segments = [];
      job.downloaded = 0;
    }

    if (!info.resumable) job.maxConnections = 1;
    if (job.segments.length === 0) job.segments = planSegments(job.size, job.maxConnections);
    job.needsProbe = false;
    this.notify();
  }

  /** Adaptive stream run: segments → FFmpeg → one finished file. */
  private async runStream(job: DownloadJob, rt: Runtime): Promise<void> {
    const stream = job.stream;
    if (!stream) return;
    job.status = 'downloading';
    job.downloaded = 0;
    this.notify();
    if (stream.kind === 'direct') {
      // Ready media URLs (video-only + audio): downloaded as-is, then muxed.
      const direct = await downloadDirect({
        videoUrl: job.url,
        audioUrl: stream.audioUrl,
        headers: job.headers,
        dir: job.dir,
        filename: job.filename,
        format: stream.format,
        tempDir: this.jobTempDir(job),
        ffmpegPath: this.ffmpegPath,
        signal: rt.abort.signal,
        onProgress: (bytes, total) => {
          job.downloaded = bytes;
          // The muxed file is not on disk yet; the two media sizes are the total.
          if (total && total > 0) job.size = total;
          // Video and audio download side by side; show both live streams.
          job.connections = stream.audioUrl ? 2 : 1;
        },
      });
      if (rt.paused || rt.abort.signal.aborted) return;
      job.savePath = direct.savePath;
      job.size = direct.size;
      job.downloaded = direct.size;
      job.contentType = 'video/*';
      job.status = 'completed';
      job.completedAt = Date.now();
      job.connections = 0;
      this.notify();
      this.emit('completed', { ...job });
      return;
    }
    const result = await downloadStream({
      url: job.url,
      headers: job.headers,
      dir: job.dir,
      filename: job.filename,
      format: stream.format,
      tempDir: this.jobTempDir(job),
      ffmpegPath: this.ffmpegPath,
      quality: stream.variantUrl,
      signal: rt.abort.signal,
      onProgress: (bytes) => {
        job.downloaded = bytes;
        job.connections = 1;
      },
    });
    if (rt.paused || rt.abort.signal.aborted) return;
    job.savePath = result.savePath;
    job.size = result.size;
    job.downloaded = result.size;
    job.contentType = 'video/*';
    job.status = 'completed';
    job.completedAt = Date.now();
    job.connections = 0;
    this.notify();
    this.emit('completed', { ...job });
  }

  /** Site video run: yt-dlp fetches the rendition; FFmpeg muxes and embeds. */
  private async runVideo(job: DownloadJob, rt: Runtime): Promise<void> {
    const video = job.video;
    if (!video) return;
    job.status = 'downloading';
    job.downloaded = 0;
    // The range downloader reports one row per connection; a stale list from a
    // previous run would show ranges that are no longer the ones downloading.
    job.segments = [];
    job.connections = 0;
    this.notify();
    const result = await downloadVideoPage({
      url: job.url,
      formatId: video.formatId,
      kind: video.kind,
      ext: video.ext,
      subtitles: video.subtitles,
      dir: job.dir,
      filename: job.filename,
      tempDir: this.jobTempDir(job),
      ffmpegPath: this.ffmpegPath,
      ytDlpPath: this.ytDlpPath,
      signal: rt.abort.signal,
      onProgress: (bytes, total) => {
        job.downloaded = bytes;
        if (total && total > 0) job.size = total;
      },
      onConnections: (rows) => {
        // One segment per live connection, so the progress window lists the
        // eight ranges that are fetching right now and the ticker counts them.
        job.segments = rows.map((row) => ({
          index: row.index,
          start: row.start,
          end: row.end,
          downloaded: row.downloaded,
          status: row.downloaded > row.end - row.start ? 'done' : 'active',
        }));
        job.connections = job.segments.filter((seg) => seg.status === 'active').length;
      },
    });
    if (rt.paused || rt.abort.signal.aborted) return;
    job.savePath = result.savePath;
    job.filename = path.basename(result.savePath);
    job.size = result.size;
    job.downloaded = result.size;
    job.contentType = video.kind === 'audio' ? 'audio/*' : 'video/*';
    job.status = 'completed';
    job.completedAt = Date.now();
    job.connections = 0;
    this.notify();
    this.emit('completed', { ...job });
  }

  private async run(job: DownloadJob, rt: Runtime): Promise<void> {
    await this.prepare(job, rt);
    if (rt.paused || rt.abort.signal.aborted) return;

    // A job restored from disk or resumed after a failure keeps the plan it was
    // given — often a handful of ranges as wide as the whole file, which a
    // chunked host refuses mid-way. Re-plan it into small chunks on every run
    // and put ranges left 'active' by the previous run back in the queue.
    // Ranges left 'active' — and ranges that failed — keep their bytes but go
    // back in the queue, otherwise a resumed job can never finish: the pump
    // only picks 'pending' ranges.
    for (const seg of job.segments) {
      if (seg.status === 'active' || seg.status === 'error') seg.status = 'pending';
    }

    const tmpDir = this.jobTempDir(job);
    for (let pass = 0; pass < 2; pass += 1) {
      rt.halt = false;
      await fsp.mkdir(tmpDir, { recursive: true });
      await this.syncTempFiles(job, tmpDir);
      job.status = 'downloading';
      job.downloaded = sumDownloaded(job.segments);
      this.notify();
      try {
        await this.pumpAll(job, rt);
      } catch (error) {
        if (error instanceof RangeUnsupportedError && pass === 0) {
          await this.resetToSingleConnection(job, tmpDir);
          continue;
        }
        if (error instanceof HostConcurrencyError && pass === 0) {
          await this.resetToSerial(job, tmpDir);
          continue;
        }
        throw error;
      }
      break;
    }

    if (rt.paused || rt.abort.signal.aborted) return;
    const unfinished = job.segments.filter((seg) => !isSegmentComplete(seg));
    if (unfinished.length > 0) throw new Error('Download finished with unfinished segments');

    await this.assemble(job, tmpDir);
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    job.status = 'completed';
    job.completedAt = Date.now();
    job.downloaded = job.size;
    job.connections = 0;
    this.notify();
    this.emit('completed', { ...job });
  }

  private async pumpAll(job: DownloadJob, rt: Runtime): Promise<void> {
    const concurrency = clamp(job.maxConnections || this.settings.maxConnections, 1, 32);
    const pumps: Promise<void>[] = [];
    for (let i = 0; i < concurrency; i += 1) pumps.push(this.pump(job, rt));
    try {
      await Promise.all(pumps);
    } catch (error) {
      rt.halt = true;
      rt.segCtrls.forEach((ctrl) => ctrl.abort());
      await Promise.allSettled(pumps);
      throw error;
    }
  }

  private async pump(job: DownloadJob, rt: Runtime): Promise<void> {
    while (!rt.halt && !rt.paused && !rt.abort.signal.aborted) {
      const seg = job.segments.find((item) => item.status === 'pending');
      if (!seg) {
        const active = job.segments.some((item) => item.status === 'active');
        if (active) {
          await sleep(120);
          continue;
        }
        return;
      }

      // Concurrency is read live: a chunked host that starts refusing asks the
      // run to shed connections, and the extra pumps wait here before opening
      // another request.
      const activeNow = job.segments.reduce((count, item) => count + (item.status === 'active' ? 1 : 0), 0);
      if (activeNow >= clamp(job.maxConnections || this.settings.maxConnections, 1, 32)) {
        await sleep(150);
        continue;
      }

      seg.status = 'active';
      const ctrl = new AbortController();
      rt.segCtrls.set(seg.index, ctrl);
      const onJobAbort = () => ctrl.abort();
      rt.abort.signal.addEventListener('abort', onJobAbort, { once: true });
      try {
        await this.downloadSegment(job, rt, seg, ctrl);
        seg.status = 'done';
        this.maybeResplit(job, rt);
      } catch (error) {
        if (rt.halt || rt.paused || rt.abort.signal.aborted || ctrl.signal.aborted) {
          seg.status = isSegmentComplete(seg) ? 'done' : 'pending';
          if (seg.status === 'done') this.maybeResplit(job, rt);
        } else {
          seg.status = 'error';
          throw error;
        }
      } finally {
        rt.segCtrls.delete(seg.index);
        rt.abort.signal.removeEventListener('abort', onJobAbort);
      }
    }
  }

  /**
   * Dynamic re-splitting: when a connection completes while others still have
   * work left, halve the largest remaining range and hand the tail to the idle
   * connection.
   */
  private maybeResplit(job: DownloadJob, rt: Runtime): void {
    const max = clamp(job.maxConnections, 1, 32);
    const active = job.segments.filter((seg) => seg.status === 'active').length;
    const pending = job.segments.filter((seg) => seg.status === 'pending').length;
    if (active + pending >= max) return;
    const target = biggestRemaining(job.segments);
    if (!target) return;
    const tail = splitSegment(target, MIN_SPLIT_SIZE);
    if (!tail) return;
    tail.index = nextIndex(job.segments);
    job.segments.push(tail);
    // The running request now overshoots target.end; restart it on the new range.
    rt.segCtrls.get(target.index)?.abort();
  }

  private async downloadSegment(
    job: DownloadJob,
    rt: Runtime,
    seg: SegmentState,
    ctrl: AbortController,
  ): Promise<void> {
    const tmp = this.segFile(job, seg);
    let attempt = 0;

    for (;;) {
      if (rt.abort.signal.aborted || ctrl.signal.aborted) throw abortError();

      const absDone = seg.start + seg.downloaded;
      const openEnded = seg.end < 0;
      if (!openEnded && absDone > seg.end) return;

      const headers: Record<string, string> = { ...DEFAULT_HEADERS, ...job.headers };
      if (absDone > 0 || !openEnded) {
        headers.Range = openEnded ? `bytes=${absDone}-` : `bytes=${absDone}-${seg.end}`;
      }

      let response: Response;
      const request = new AbortController();
      const onJobAbort = () => request.abort();
      ctrl.signal.addEventListener('abort', onJobAbort, { once: true });
      let timedOut = false;
      const connectTimer = setTimeout(() => {
        timedOut = true;
        request.abort();
      }, CONNECT_TIMEOUT);
      connectTimer.unref?.();
      try {
        response = await mediaFetch(job.url, { headers, redirect: 'follow', signal: request.signal });
      } catch (error) {
        if (ctrl.signal.aborted || rt.abort.signal.aborted) throw error;
        attempt += 1;
        if (attempt > MAX_RETRIES) throw timedOut ? new MediaStallError() : error;
        await this.sleepUnlessAborted(this.backoff(attempt), ctrl.signal);
        continue;
      } finally {
        clearTimeout(connectTimer);
        ctrl.signal.removeEventListener('abort', onJobAbort);
      }

      if (response.status === 416) {
        await cancelBody(response);
        return;
      }

      if (!response.ok) {
        const status = response.status;
        const statusText = response.statusText;
        await cancelBody(response);
        const error = new HttpStatusError(status, statusText);
        // Nothing was fetched yet, so a 403 here is the host refusing parallel
        // range requests rather than a per-file limit: fall back to one link.
        if (
          status === 403 &&
          job.maxConnections > 1 &&
          job.segments.every((seg) => seg.downloaded === 0)
        ) {
          throw new HostConcurrencyError();
        }
        if (!isRetryableStatus(status)) throw error;
        attempt += 1;
        if (attempt > MAX_RETRIES) throw error;
        await this.sleepUnlessAborted(this.backoff(attempt), ctrl.signal);
        continue;
      }

      if (response.status === 206) {
        job.resumable = true;
      } else if (response.status === 200) {
        if (job.segments.length > 1) {
          await cancelBody(response);
          throw new RangeUnsupportedError();
        }
        if (absDone > 0) {
          // Server ignored Range for a single connection: redo from byte zero.
          await cancelBody(response);
          await fsp.rm(tmp, { force: true });
          job.downloaded = Math.max(0, job.downloaded - seg.downloaded);
          seg.downloaded = 0;
          job.resumable = false;
          attempt = 0;
          continue;
        }
      }

      const beforeChunk = seg.downloaded;
      try {
        await this.consume(job, seg, response, ctrl, tmp);
      } catch (error) {
        if (error instanceof MediaStallError) {
          attempt += 1;
          if (attempt > MAX_RETRIES) throw error;
          await this.sleepUnlessAborted(this.backoff(attempt), ctrl.signal);
          continue;
        }
        throw error;
      }
      // A bounded chunk always ends before the range does; real progress must
      // not count towards the retry budget or a chunked run stops after a few.
      if (seg.downloaded > beforeChunk) attempt = 0;

      // An open-ended range ends when the response stream ends, even when the
      // server never advertised a Content-Length (size stays 0).
      if (seg.end < 0) {
        if (ctrl.signal.aborted || rt.abort.signal.aborted) throw abortError();
        seg.status = 'done';
        return;
      }
      if (isSegmentComplete(seg)) return;
      if (ctrl.signal.aborted || rt.abort.signal.aborted) throw abortError();
      attempt += 1;
      if (attempt > MAX_RETRIES) throw new Error('Connection closed before the range finished');
      await this.sleepUnlessAborted(this.backoff(attempt), ctrl.signal);
    }
  }

  private async consume(
    job: DownloadJob,
    seg: SegmentState,
    response: Response,
    ctrl: AbortController,
    tmp: string,
  ): Promise<void> {
    if (!response.body) throw new Error('Empty response body');
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const out = fs.createWriteStream(tmp, { flags: 'a' });
    try {
      for (;;) {
        if (ctrl.signal.aborted) break;
        const { done, value } = await readWithTimeout(reader, STALL_TIMEOUT);
        if (done) break;
        if (!value) continue;
        let chunk = Buffer.from(value);
        if (seg.end >= 0) {
          const room = seg.end - (seg.start + seg.downloaded) + 1;
          if (room <= 0) break;
          if (chunk.length > room) chunk = chunk.subarray(0, room);
        }
        await writeChunk(out, chunk);
        seg.downloaded += chunk.length;
        job.downloaded += chunk.length;
        await this.throttle(job, chunk.length);
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        /* already closed */
      }
      await closeStream(out);
    }
  }

  private backoff(attempt: number): number {
    return Math.min(8000, 400 * 2 ** Math.min(attempt, 5)) + Math.random() * 200;
  }

  private async sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  private async throttle(job: DownloadJob, bytes: number): Promise<void> {
    const kbps = job.speedLimit > 0 ? job.speedLimit : this.settings.limitEnabled ? this.settings.limitKbps : 0;
    if (kbps <= 0) return;
    const rate = kbps * 1024;
    const key = String(kbps);
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { available: rate, last: now };
      this.buckets.set(key, bucket);
    }
    const elapsed = (now - bucket.last) / 1000;
    bucket.last = now;
    bucket.available = Math.min(rate, bucket.available + elapsed * rate);
    bucket.available -= bytes;
    if (bucket.available < 0) {
      const wait = Math.min(750, Math.ceil((-bucket.available / rate) * 1000));
      bucket.available = 0;
      bucket.last = Date.now() + wait;
      await sleep(wait);
    }
  }

  private async syncTempFiles(job: DownloadJob, tmpDir: string): Promise<void> {
    // A part file left by an earlier plan (a different segment count) would be
    // appended to by a new segment that happens to reuse its index, which puts
    // foreign bytes in the middle of the file: drop every file the current plan
    // does not own before matching the rest to the bytes counted for them.
    const owned = new Set(job.segments.map((seg) => `seg-${seg.index}.part`));
    const entries = await fsp.readdir(tmpDir).catch(() => [] as string[]);
    for (const name of entries) {
      if (!name.endsWith('.part') || owned.has(name)) continue;
      await fsp.rm(path.join(tmpDir, name), { force: true }).catch(() => {});
    }
    for (const seg of job.segments) {
      const file = path.join(tmpDir, `seg-${seg.index}.part`);
      let size = -1;
      try {
        size = (await fsp.stat(file)).size;
      } catch {
        size = -1;
      }
      if (seg.downloaded === 0) {
        if (size >= 0) await fsp.rm(file, { force: true }).catch(() => {});
        continue;
      }
      if (size >= seg.downloaded) {
        if (size !== seg.downloaded) await fsp.truncate(file, seg.downloaded).catch(() => {});
      } else {
        job.downloaded = Math.max(0, job.downloaded - seg.downloaded);
        seg.downloaded = 0;
        await fsp.rm(file, { force: true }).catch(() => {});
      }
    }
  }

  /**
   * A host refused parallel range requests: drop to one connection and fetch the
   * file in bounded chunks. Nothing was written yet, so no bytes are lost.
   */
  private async resetToSerial(job: DownloadJob, tmpDir: string): Promise<void> {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    job.maxConnections = 1;
    job.downloaded = 0;
    job.segments = serialPlan(job.size);
  }

  private async resetToSingleConnection(job: DownloadJob, tmpDir: string): Promise<void> {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    job.maxConnections = 1;
    job.resumable = false;
    job.downloaded = 0;
    job.segments = planSegments(job.size, 1);
  }

  private async assemble(job: DownloadJob, tmpDir: string): Promise<void> {
    // The target folder may be a drive root that already exists (mkdir would be
    // denied there), so only create it when it is genuinely missing.
    if (!fs.existsSync(path.dirname(job.savePath))) {
      await fsp.mkdir(path.dirname(job.savePath), { recursive: true });
    }
    // Assemble into a staging file and publish it only once the size checks out:
    // a cancelled or failed download must leave an existing file untouched.
    const staged = stagedPathFor(job.savePath);
    await discardFile(staged);
    const out = fs.createWriteStream(staged);
    try {
      // Byte order, not index order: a split tail keeps a new index at the end
      // of the list while its bytes sit in the middle of the file.
      const ordered = orderedSegments(job.segments);
      for (const seg of ordered) {
        const file = path.join(tmpDir, `seg-${seg.index}.part`);
        if (!fs.existsSync(file)) continue;
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(file);
          rs.once('error', reject);
          rs.once('end', () => resolve());
          rs.pipe(out, { end: false });
        });
      }
    } finally {
      await new Promise<void>((resolve) => out.end(resolve));
    }
    const stat = await fsp.stat(staged);
    if (job.size > 0 && stat.size !== job.size) {
      await discardFile(staged);
      throw new Error(`Assembled file size ${stat.size} does not match expected ${job.size}`);
    }
    await publishFile(staged, job.savePath);
    job.size = stat.size;
  }

  async dispose(): Promise<void> {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
    for (const rt of this.runtimes.values()) {
      rt.paused = true;
      rt.abort.abort();
      rt.segCtrls.forEach((ctrl) => ctrl.abort());
    }
    this.runtimes.clear();
    await this.store.close();
  }
}
