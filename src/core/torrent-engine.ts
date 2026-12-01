import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

import {
  activeLimits,
  buildMagnet,
  etaOf,
  fileSelection,
  normalizeTorrentSettings,
  parseMagnet,
  parseTorrentFile,
  planQueue,
  ratioOf,
  seedingReached,
  withPublicTrackers,
  type FilePriority,
  type TorrentFile,
  type TorrentItem,
  type TorrentMeta,
  type TorrentPeer,
  type TorrentSettings,
  type TorrentStats,
  type TorrentStatus,
  type TorrentTracker,
} from './torrent';

/**
 * BitTorrent engine: a bundled `aria2c` running as a local JSON-RPC service.
 *
 * The protocol work (trackers, DHT, PEX, LSD, encryption, pieces, disk) is done
 * by aria2 in its own process, so peer traffic and disk writes never touch the
 * UI thread. This class is the control plane: it starts/stops the daemon, polls
 * its state into `TorrentItem`s, enforces the queue and seeding goals, applies
 * speed limits, and persists the list atomically so a crash cannot lose it.
 */

const STATE_VERSION = 1;

interface StoredTorrent {
  id: string;
  name: string;
  infoHash: string;
  dir: string;
  source: 'file' | 'magnet';
  magnet: string;
  addedAt: number;
  completedAt?: number;
  sequential: boolean;
  trackers: string[];
  /** Per-torrent speed limits, 0 = the global limit applies. */
  downloadLimit?: number;
  uploadLimit?: number;
  meta?: TorrentMeta;
  files: { index: number; path: string; length: number; selected: boolean; priority: FilePriority }[];
}

interface PersistedTorrents {
  version: number;
  settings: TorrentSettings;
  items: StoredTorrent[];
}

interface AriaStatus {
  gid: string;
  status: string;
  totalLength: string;
  completedLength: string;
  uploadLength: string;
  downloadSpeed: string;
  uploadSpeed: string;
  connections: string;
  numSeeders?: string;
  seeder?: string;
  infoHash?: string;
  dir: string;
  errorMessage?: string;
  verifiedLength?: string;
  verifyIntegrityPending?: string;
  /** Set on a magnet's metadata download: the gid of the real torrent. */
  followedBy?: string[];
  files?: { index: string; path: string; length: string; completedLength: string; selected: string }[];
  bittorrent?: { info?: { name?: string }; announceList?: string[][] };
}

export interface TorrentAddOptions {
  dir?: string;
  start?: boolean;
  sequential?: boolean;
  /** 1-based file indexes to download; empty = every file. */
  selectedFiles?: number[];
  trackers?: string[];
}

export interface TorrentEngineOptions {
  /** Absolute path to aria2c.exe. */
  binaryPath: string;
  /** Where the queue, settings and cached .torrent files live. */
  stateDir: string;
  defaultDir: string;
}

export class TorrentEngine extends EventEmitter {
  private readonly binaryPath: string;
  private readonly stateDir: string;
  private readonly torrentDir: string;
  private readonly storePath: string;
  private child: ChildProcess | null = null;
  private port = 0;
  private secret = '';
  private settings: TorrentSettings;
  private stored = new Map<string, StoredTorrent>();
  private items = new Map<string, TorrentItem>();
  private history = new Map<string, { at: number; down: number; up: number }[]>();
  private pollTimer: NodeJS.Timeout | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private ready = false;
  private lastError: string | null = null;
  private stats: TorrentStats = { downloadSpeed: 0, uploadSpeed: 0, active: 0, waiting: 0, stopped: 0, dhtNodes: 0, freeSpace: 0 };
  private stage = new Map<string, string>();
  private removing = new Set<string>();
  /** Torrents stopped by the queue (not by the user) and waiting for a slot. */
  private queuePaused = new Set<string>();

  constructor(options: TorrentEngineOptions) {
    super();
    this.binaryPath = options.binaryPath;
    this.stateDir = options.stateDir;
    this.torrentDir = path.join(options.stateDir, 'torrents');
    this.storePath = path.join(options.stateDir, 'torrents.json');
    this.settings = normalizeTorrentSettings({ defaultDir: options.defaultDir }, options.defaultDir);
  }

  /* ------------------------------------------------------------ lifecycle */

  async init(): Promise<void> {
    await fsp.mkdir(this.torrentDir, { recursive: true });
    await this.load();
    try {
      await this.startDaemon();
      await this.restoreDownloads();
    } catch (error) {
      this.lastError = this.describe(error);
      this.emit('update', this.state());
    }
    this.pollTimer = setInterval(() => void this.poll(), 1000);
    this.pollTimer.unref?.();
  }

  async dispose(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.pollTimer = null;
    this.saveTimer = null;
    await this.save();
    await this.stopDaemon();
  }

  getSettings(): TorrentSettings {
    return { ...this.settings };
  }

  state(): { settings: TorrentSettings; items: TorrentItem[]; stats: TorrentStats; ready: boolean; error: string | null } {
    return {
      settings: this.getSettings(),
      items: [...this.items.values()].sort((a, b) => a.addedAt - b.addedAt),
      stats: { ...this.stats },
      ready: this.ready,
      error: this.lastError,
    };
  }

  /** Changes settings and applies what aria2 can change without a restart. */
  async setSettings(patch: Partial<TorrentSettings>): Promise<TorrentSettings> {
    const previous = this.settings;
    this.settings = normalizeTorrentSettings({ ...this.settings, ...patch }, this.settings.defaultDir);
    await this.applyRuntimeSettings();
    // Port, encryption, DHT/PEX/LSD, disk cache and preallocation are startup
    // options: the daemon is restarted when one of them really changed.
    const structural: (keyof TorrentSettings)[] = ['listenPort', 'encryption', 'dht', 'pex', 'lsd', 'diskCacheMb', 'preallocate'];
    if (this.ready && structural.some((key) => previous[key] !== this.settings[key])) {
      await this.restartDaemon();
    }
    this.emit('update', this.state());
    this.scheduleSave();
    return this.getSettings();
  }

  /* --------------------------------------------------------------- adding */

  async addTorrentFile(
    buffer: Buffer,
    filename: string,
    options: TorrentAddOptions = {},
  ): Promise<TorrentItem> {
    const parsed = parseTorrentFile(buffer);
    const dir = options.dir?.trim() || this.settings.defaultDir;
    const files: TorrentFile[] = parsed.files.map((file) => ({ ...file, selected: true, priority: 'normal' }));
    if (options.selectedFiles?.length) {
      for (const file of files) file.selected = options.selectedFiles.includes(file.index);
    }
    // Announce lists inside .torrent files are mostly stale; without the public
    // trackers this torrent would find almost no peers.
    const trackers = withPublicTrackers(parsed.trackers);
    const stored: StoredTorrent = {
      id: '',
      name: parsed.meta.name,
      infoHash: parsed.meta.infoHash,
      dir,
      source: 'file',
      magnet: buildMagnet(parsed.meta.infoHash, parsed.meta.name, trackers),
      addedAt: Date.now(),
      sequential: options.sequential ?? this.settings.sequential,
      trackers,
      meta: parsed.meta,
      files: files.map(({ index, path: filePath, length, selected, priority }) => ({
        index,
        path: filePath,
        length,
        selected,
        priority,
      })),
    };
    const gid = await this.addViaRpc({
      torrent: Buffer.from(buffer).toString('base64'),
      dir,
      name: filename,
      sequential: stored.sequential,
      files,
      trackers,
      start: options.start ?? this.settings.startOnAdd,
    });
    stored.id = gid;
    // A full disk makes this write fail *after* creating an empty file, and an
    // empty cache is not a torrent aria2 can add back: drop the leftover so the
    // next start falls back to the magnet instead of erroring on this row.
    const cachePath = this.cachePath(stored.infoHash);
    await fsp.writeFile(cachePath, buffer).catch(() => fsp.rm(cachePath, { force: true }).catch(() => undefined));
    this.stored.set(gid, stored);
    // The status arrives on the next poll; seed the row so the add is instant.
    const item = this.itemFromStored(stored);
    item.meta = parsed.meta;
    item.totalLength = files.reduce((sum, file) => sum + file.length, 0);
    item.files = files;
    this.items.set(gid, item);
    this.emit('update', this.state());
    this.scheduleSave();
    void this.poll();
    return item;
  }

  async addMagnet(uri: string, options: TorrentAddOptions = {}): Promise<TorrentItem> {
    const parsed = parseMagnet(uri);
    if (!parsed) throw new Error('رابط magnet غير صالح');
    const dir = options.dir?.trim() || this.settings.defaultDir;
    const trackers = withPublicTrackers([...(parsed.trackers ?? []), ...(options.trackers ?? [])]);
    const gid = await this.addViaRpc({
      magnet: uri,
      dir,
      sequential: options.sequential ?? this.settings.sequential,
      files: [],
      trackers,
      start: options.start ?? this.settings.startOnAdd,
    });
    const stored: StoredTorrent = {
      id: gid,
      name: parsed.name || parsed.infoHash.slice(0, 12),
      infoHash: parsed.infoHash,
      dir,
      source: 'magnet',
      magnet: uri,
      addedAt: Date.now(),
      sequential: options.sequential ?? this.settings.sequential,
      trackers,
      files: [],
    };
    this.stored.set(gid, stored);
    this.items.set(gid, this.itemFromStored(stored));
    this.emit('update', this.state());
    this.scheduleSave();
    void this.poll();
    return this.items.get(gid) as TorrentItem;
  }

  /* -------------------------------------------------------------- actions */

  async pause(id: string): Promise<void> {
    this.queuePaused.delete(id);
    await this.call('pause', [id]).catch(() => undefined);
    const item = this.items.get(id);
    if (item) item.status = 'paused';
    this.emit('update', this.state());
  }

  async resume(id: string): Promise<void> {
    this.queuePaused.delete(id);
    await this.call('unpause', [id]).catch(() => undefined);
    const item = this.items.get(id);
    if (item) item.status = 'downloading';
    this.emit('update', this.state());
    void this.poll();
  }

  async pauseAll(): Promise<void> {
    this.queuePaused.clear();
    await this.call('pauseAll').catch(() => undefined);
    void this.poll();
  }

  async resumeAll(): Promise<void> {
    this.queuePaused.clear();
    for (const item of this.items.values()) if (item.status === 'paused') item.status = 'queued';
    await this.call('unpauseAll').catch(() => undefined);
    void this.poll();
  }

  /** Removes the torrent, optionally deleting the files it wrote. */
  async remove(id: string, deleteData = false): Promise<void> {
    const item = this.items.get(id);
    this.removing.add(id);
    await this.call('forceRemove', [id]).catch(() => undefined);
    await this.call('removeDownloadResult', [id]).catch(() => undefined);
    this.removing.delete(id);
    this.items.delete(id);
    this.stored.delete(id);
    this.history.delete(id);
    this.stage.delete(id);
    if (item?.infoHash) await fsp.rm(this.cachePath(item.infoHash), { force: true }).catch(() => undefined);
    await fsp.rm(path.join(this.torrentDir, `${id}.torrent`), { force: true }).catch(() => undefined);
    if (deleteData && item && item.dir) {
      // Only the payload written for this torrent is removed, never the folder.
      const root = item.files.length > 1 ? path.join(item.dir, item.name) : path.join(item.dir, item.files[0]?.path ?? item.name);
      await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
      for (const file of item.files) {
        await fsp.rm(file.path, { force: true }).catch(() => undefined);
      }
    }
    this.emit('update', this.state());
    this.scheduleSave();
  }

  /**
   * Force recheck: aria2 only verifies at add time, so the torrent is removed
   * without its files and re-added with `check-integrity` from the cached
   * .torrent (a magnet keeps its downloaded metadata in the payload folder).
   */
  async recheck(id: string): Promise<void> {
    const stored = this.stored.get(id);
    const item = this.items.get(id);
    if (!stored || !item) return;
    const cached = await this.readCache(stored);
    await this.call('forceRemove', [id]).catch(() => undefined);
    await this.call('removeDownloadResult', [id]).catch(() => undefined);
    this.items.delete(id);
    this.stored.delete(id);
    this.history.delete(id);
    const files = item.files;
    const gid = await this.addViaRpc({
      ...(cached ? { torrent: cached.toString('base64') } : { magnet: stored.magnet }),
      dir: stored.dir,
      sequential: stored.sequential,
      files,
      trackers: stored.trackers,
      start: true,
      integrity: true,
    });
    this.stored.set(gid, { ...stored, id: gid });
    this.items.set(gid, { ...item, id: gid, status: 'checking', verifyProgress: 0 });
    this.emit('update', this.state());
    this.scheduleSave();
    void this.poll();
  }

  async move(id: string, direction: 'up' | 'down'): Promise<void> {
    const order = [...this.items.values()].sort((a, b) => a.addedAt - b.addedAt);
    const index = order.findIndex((item) => item.id === id);
    if (index < 0) return;
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= order.length) return;
    const [moved] = order.splice(index, 1);
    order.splice(target, 0, moved);
    const base = order[0].addedAt;
    order.forEach((item, position) => {
      item.addedAt = base + position;
      const stored = this.stored.get(item.id);
      if (stored) stored.addedAt = item.addedAt;
    });
    this.emit('update', this.state());
    this.scheduleSave();
  }

  /** File checkboxes: unchecked files are skipped by aria2 instead of downloaded. */
  async setFiles(id: string, selectedIndexes: number[]): Promise<void> {
    const item = this.items.get(id);
    const stored = this.stored.get(id);
    if (!item || !stored) return;
    for (const file of item.files) file.selected = selectedIndexes.includes(file.index);
    stored.files = item.files.map(({ index, path: filePath, length, selected, priority }) => ({
      index,
      path: filePath,
      length,
      selected,
      priority,
    }));
    const spec = fileSelection(item.files);
    if (spec) await this.call('changeOption', [id, { 'select-file': spec }]).catch(() => undefined);
    this.emit('update', this.state());
    this.scheduleSave();
  }

  /**
   * Priority staging: aria2 has no per-file priority, so the files of the
   * highest priority are the only ones selected until they finish, then the
   * next level joins. The set is what the user chose either way.
   */
  async setPriority(id: string, index: number, priority: FilePriority): Promise<void> {
    const item = this.items.get(id);
    const stored = this.stored.get(id);
    if (!item || !stored) return;
    const file = item.files.find((entry) => entry.index === index);
    if (!file) return;
    file.priority = priority;
    stored.files = item.files.map(({ index: fileIndex, path: filePath, length, selected, priority: level }) => ({
      index: fileIndex,
      path: filePath,
      length,
      selected,
      priority: level,
    }));
    this.stage.delete(id);
    await this.applyPriorityStage(item);
    this.emit('update', this.state());
    this.scheduleSave();
  }

  /** Sets every file of a torrent to one priority level. */
  async setPriorityAll(id: string, priority: FilePriority): Promise<void> {
    const item = this.items.get(id);
    const stored = this.stored.get(id);
    if (!item || !stored) return;
    for (const file of item.files) file.priority = priority;
    stored.files = item.files.map(({ index, path: filePath, length, selected, priority: level }) => ({
      index,
      path: filePath,
      length,
      selected,
      priority: level,
    }));
    this.stage.delete(id);
    await this.applyPriorityStage(item);
    this.emit('update', this.state());
    this.scheduleSave();
  }

  async setSequential(id: string, sequential: boolean): Promise<void> {
    const stored = this.stored.get(id);
    const item = this.items.get(id);
    if (!stored || !item) return;
    stored.sequential = sequential;
    item.sequential = sequential;
    await this.call('changeOption', [id, { 'bt-sequential': String(sequential) }]).catch(() => undefined);
    this.emit('update', this.state());
    this.scheduleSave();
  }

  async addTracker(id: string, url: string): Promise<void> {
    const stored = this.stored.get(id);
    const item = this.items.get(id);
    const clean = url.trim();
    if (!stored || !item || !/^(https?|udp):\/\//i.test(clean)) throw new Error('عنوان متعقّب غير صالح');
    if (stored.trackers.includes(clean)) return;
    stored.trackers = [...stored.trackers, clean];
    item.trackers = trackerEntries(stored.trackers, item.trackers);
    await this.call('changeOption', [id, { 'bt-tracker': stored.trackers.join(',') }]).catch(() => undefined);
    this.emit('update', this.state());
    this.scheduleSave();
  }

  async removeTracker(id: string, url: string): Promise<void> {
    const stored = this.stored.get(id);
    const item = this.items.get(id);
    if (!stored || !item) return;
    stored.trackers = stored.trackers.filter((entry) => entry !== url);
    item.trackers = trackerEntries(stored.trackers, item.trackers);
    await this.call('changeOption', [id, { 'bt-tracker': stored.trackers.join(',') }]).catch(() => undefined);
    this.emit('update', this.state());
    this.scheduleSave();
  }

  /** Per-torrent speed limits in bytes per second (0 clears the limit). */
  async setLimit(id: string, limits: { download?: number; upload?: number }): Promise<void> {
    const stored = this.stored.get(id);
    const item = this.items.get(id);
    if (!stored) return;
    if (typeof limits.download === 'number') stored.downloadLimit = Math.max(0, Math.round(limits.download));
    if (typeof limits.upload === 'number') stored.uploadLimit = Math.max(0, Math.round(limits.upload));
    // The dialog reopens on these values, so the live row must carry them too.
    if (item) {
      item.downloadLimit = stored.downloadLimit ?? 0;
      item.uploadLimit = stored.uploadLimit ?? 0;
    }
    await this.call('changeOption', [
      id,
      {
        'max-download-limit': String(stored.downloadLimit ?? 0),
        'max-upload-limit': String(stored.uploadLimit ?? 0),
      },
    ]).catch(() => undefined);
    this.emit('update', this.state());
    this.scheduleSave();
  }

  magnetFor(id: string): string {
    const stored = this.stored.get(id);
    if (!stored) return '';
    return buildMagnet(stored.infoHash, stored.name, stored.trackers);
  }

  /* ----------------------------------------------------------- aria2 rpc */

  private async addViaRpc(input: {
    torrent?: string;
    magnet?: string;
    dir: string;
    name?: string;
    sequential: boolean;
    files: TorrentFile[];
    trackers: string[];
    start: boolean;
    integrity?: boolean;
  }): Promise<string> {
    const options: Record<string, string> = {
      dir: input.dir,
      'continue': 'true',
      'bt-sequential': String(input.sequential),
      'seed-ratio': String(this.settings.seedRatio),
      'seed-time': String(this.settings.seedTimeMinutes),
      'check-integrity': input.integrity ? 'true' : 'false',
    };
    if (input.trackers.length > 0) options['bt-tracker'] = input.trackers.join(',');
    const spec = input.files.length > 0 ? fileSelection(input.files) : '';
    if (spec && spec !== 'all') options['select-file'] = spec;
    const limits = activeLimits(this.settings);
    if (limits.download > 0) options['max-download-limit'] = String(limits.download);
    if (limits.upload > 0) options['max-upload-limit'] = String(limits.upload);
    const pause = input.start ? 'false' : 'true';
    if (input.torrent) {
      return this.call<string>('addTorrent', [input.torrent, [], { ...options, pause }]);
    }
    return this.call<string>('addUri', [[input.magnet ?? ''], { ...options, pause }]);
  }

  private async call<T>(method: string, params: unknown[] = []): Promise<T> {
    if (!this.port) throw new Error('محرك التورنت غير جاهز');
    const response = await fetch(`http://127.0.0.1:${this.port}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method: `aria2.${method}`, params: [`token:${this.secret}`, ...params] }),
    });
    const answer = (await response.json()) as { result?: T; error?: { message?: string } };
    if (answer.error) throw new Error(answer.error.message ?? 'aria2 error');
    return answer.result as T;
  }

  private async pickPort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        server.close(() => resolve(port));
      });
    });
  }

  private async startDaemon(): Promise<void> {
    if (this.settings.defaultDir) await fsp.mkdir(this.settings.defaultDir, { recursive: true }).catch(() => undefined);
    this.port = await this.pickPort();
    this.secret = crypto.randomBytes(16).toString('hex');
    await fsp.mkdir(this.stateDir, { recursive: true });
    // aria2 never reads --save-session back (only --input-file is loaded at
    // startup), and with --save-session-interval it appends the whole list to
    // that file every 30s. The previous versions of this engine therefore left
    // a session file that grew without limit (73 MB / 727k lines here) while the
    // app restored its queue from torrents.json anyway. It is dead weight on
    // disk and was the file that hung the boot, so it is removed for good.
    const sessionFile = path.join(this.stateDir, 'aria2.session');
    await fsp.rm(sessionFile, { force: true }).catch(() => undefined);
    const limits = activeLimits(this.settings);
    const encryption =
      this.settings.encryption === 'require'
        ? ['--bt-require-crypto=true', '--bt-min-crypto-level=arc4']
        : ['--bt-require-crypto=false', '--bt-min-crypto-level=plain'];
    const args = [
      '--enable-rpc=true',
      '--rpc-listen-all=false',
      '--rpc-allow-origin-all=true',
      `--rpc-listen-port=${this.port}`,
      `--rpc-secret=${this.secret}`,
      `--dir=${this.settings.defaultDir}`,
      '--continue=true',
      '--quiet=true',
      '--summary-interval=0',
      '--console-log-level=warn',
      '--follow-torrent=mem',
      '--bt-save-metadata=true',
      '--bt-enable-hook-after-hash-check=false',
      // The control file remembers which pieces are already on disk. Without it
      // every restart re-hashed the whole (multi-GB) payload before a single
      // byte moved, which looked like a dead torrent.
      '--auto-save-interval=30',
      `--listen-port=${this.settings.listenPort}`,
      `--dht-listen-port=${this.settings.listenPort}`,
      `--enable-dht=${this.settings.dht ? 'true' : 'false'}`,
      `--enable-peer-exchange=${this.settings.pex ? 'true' : 'false'}`,
      `--bt-enable-lpd=${this.settings.lsd ? 'true' : 'false'}`,
      `--bt-max-peers=${this.settings.maxPeersPerTorrent}`,
      // Dead trackers in a torrent's announce list used to hold peer discovery
      // for a full minute each; a short timeout gets peers from the live ones.
      '--bt-tracker-connect-timeout=10',
      '--bt-tracker-timeout=10',
      `--max-overall-download-limit=${limits.download}`,
      `--max-overall-upload-limit=${limits.upload}`,
      '--max-concurrent-downloads=100',
      `--disk-cache=${this.settings.diskCacheMb}M`,
      `--file-allocation=${this.settings.preallocate ? 'prealloc' : 'none'}`,
      ...encryption,
    ];
    this.child = spawn(this.binaryPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child.stdout?.on('data', () => undefined);
    this.child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) this.lastError = text.split('\n').slice(-1)[0]?.slice(0, 300) ?? text;
    });
    this.child.on('exit', (code) => {
      this.ready = false;
      this.lastError = `توقف محرك التورنت (${code ?? '?'})`;
      this.emit('update', this.state());
    });
    // Ready when the RPC answers.
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        await this.call('getVersion');
        this.ready = true;
        this.lastError = null;
        this.emit('update', this.state());
        return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  private async stopDaemon(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.ready = false;
    if (!child || child.killed) return;
    try {
      await this.call('shutdown').catch(() => undefined);
      await this.call('forceShutdown').catch(() => undefined);
    } catch {
      /* the socket is already gone */
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      if (child.exitCode !== null) {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  private async restartDaemon(): Promise<void> {
    const items = [...this.stored.entries()];
    await this.stopDaemon();
    await this.startDaemon();
    this.items.clear();
    this.stored.clear();
    for (const [, stored] of items) {
      try {
        const cached = await this.readCache(stored);
        const files = stored.files.map((file) => ({ ...file })) as TorrentFile[];
        const gid = await this.addViaRpc({
          ...(cached ? { torrent: cached.toString('base64') } : { magnet: stored.magnet }),
          dir: stored.dir,
          sequential: stored.sequential,
          files,
          trackers: stored.trackers,
          start: false,
        });
        this.stored.set(gid, { ...stored, id: gid });
        const item = this.itemFromStored(stored);
        item.id = gid;
        item.files = files;
        item.status = this.settings.startOnLaunch ? 'queued' : 'paused';
        this.items.set(gid, item);
        if (this.settings.startOnLaunch) this.queuePaused.add(gid);
        await this.applyStoredLimit(gid, stored);
      } catch {
        /* a torrent that cannot be re-added stays out of the list */
      }
    }
    void this.poll();
  }

  private async applyRuntimeSettings(): Promise<void> {
    if (!this.ready) return;
    const limits = activeLimits(this.settings);
    await this.call('changeGlobalOption', [
      {
        'max-overall-download-limit': String(limits.download),
        'max-overall-upload-limit': String(limits.upload),
        'bt-max-peers': String(this.settings.maxPeersPerTorrent),
      },
    ]).catch(() => undefined);
  }

  /* --------------------------------------------------------------- polling */

  private async poll(): Promise<void> {
    if (!this.ready || !this.port) return;
    try {
      const [active, waiting, stopped, global] = await Promise.all([
        this.call<AriaStatus[]>('tellActive', [['gid', 'status', 'totalLength', 'completedLength', 'uploadLength', 'downloadSpeed', 'uploadSpeed', 'connections', 'numSeeders', 'infoHash', 'dir', 'errorMessage', 'verifiedLength', 'verifyIntegrityPending', 'files', 'bittorrent', 'followedBy']]),
        this.call<AriaStatus[]>('tellWaiting', [0, 200, ['gid', 'status', 'totalLength', 'completedLength', 'uploadLength', 'downloadSpeed', 'uploadSpeed', 'connections', 'numSeeders', 'infoHash', 'dir', 'errorMessage', 'verifiedLength', 'verifyIntegrityPending', 'files', 'bittorrent', 'followedBy']]),
        this.call<AriaStatus[]>('tellStopped', [0, 200, ['gid', 'status', 'totalLength', 'completedLength', 'uploadLength', 'downloadSpeed', 'uploadSpeed', 'connections', 'numSeeders', 'infoHash', 'dir', 'errorMessage', 'verifiedLength', 'verifyIntegrityPending', 'files', 'bittorrent', 'followedBy']]),
        this.call<{ downloadSpeed: string; uploadSpeed: string; numActive: string; numWaiting: string; numStopped: string }>('getGlobalStat'),
      ]);
      for (const status of [...active, ...waiting, ...stopped]) {
        if (status.followedBy?.length) {
          this.adoptFollowed(status);
          continue;
        }
        if (!this.stored.has(status.gid) && !this.items.has(status.gid)) continue;
        if (this.removing.has(status.gid)) continue;
        this.applyStatus(status);
      }
      this.stats = {
        downloadSpeed: Number(global.downloadSpeed) || 0,
        uploadSpeed: Number(global.uploadSpeed) || 0,
        active: Number(global.numActive) || 0,
        waiting: Number(global.numWaiting) || 0,
        stopped: Number(global.numStopped) || 0,
        dhtNodes: this.settings.dht ? 1 : 0,
        freeSpace: await this.freeSpace(),
      };
      await this.enforceQueue();
      await this.enforceSeedGoals();
      this.emit('update', this.state());
    } catch (error) {
      this.lastError = this.describe(error);
    }
  }

  private applyStatus(status: AriaStatus): void {
    const stored = this.stored.get(status.gid);
    const item = this.items.get(status.gid) ?? (stored ? this.itemFromStored(stored) : null);
    if (!item) return;
    // A magnet's metadata stage is a few-hundred-KB "[METADATA]" payload. It
    // must never be reported as the torrent's size or as a finished download.
    if (status.files?.length === 1 && status.files[0]?.path.includes('[METADATA]')) {
      if (item.status !== 'paused') item.status = 'downloading';
      item.error = undefined;
      this.items.set(item.id, item);
      return;
    }
    const next: TorrentStatus =
      status.status === 'active'
        ? Number(status.completedLength) >= Number(status.totalLength) && Number(status.totalLength) > 0
          ? 'seeding'
          : 'downloading'
        : status.status === 'waiting'
          ? 'queued'
          : status.status === 'paused'
            ? 'paused'
            : status.status === 'error'
              ? 'error'
              : status.status === 'complete'
                ? 'complete'
                : item.status === 'paused'
                  ? 'paused'
                  : 'queued';
    item.status = next;
    if (status.verifyIntegrityPending === 'true' && Number(status.verifiedLength) > 0) {
      item.verifyProgress = Math.min(1, Number(status.verifiedLength) / Math.max(1, Number(status.totalLength)));
      item.status = 'checking';
    }
    item.totalLength = Number(status.totalLength) || item.totalLength;
    item.completedLength = Number(status.completedLength) || 0;
    item.uploadedLength = Number(status.uploadLength) || 0;
    item.downloadSpeed = Number(status.downloadSpeed) || 0;
    item.uploadSpeed = Number(status.uploadSpeed) || 0;
    item.connections = Number(status.connections) || 0;
    item.seeders = Number(status.numSeeders) || 0;
    item.infoHash = status.infoHash || item.infoHash;
    item.dir = status.dir || item.dir;
    item.error = status.errorMessage || undefined;
    item.ratio = ratioOf(item.uploadedLength, item.totalLength);
    item.eta = etaOf(item.totalLength, item.completedLength, item.downloadSpeed);
    if (status.bittorrent?.info?.name) item.name = status.bittorrent.info.name;
    if (status.files?.length) {
      const previous = new Map(item.files.map((file) => [file.index, file]));
      item.files = status.files.map((file) => {
        const index = Number(file.index);
        const before = previous.get(index);
        return {
          index,
          path: file.path,
          length: Number(file.length) || 0,
          completedLength: Number(file.completedLength) || 0,
          selected: file.selected === 'true',
          priority: before?.priority ?? 'normal',
        };
      });
    }
    if (item.status === 'complete' || item.status === 'seeding') item.completedAt ??= Date.now();
    const samples = this.history.get(item.id) ?? [];
    samples.push({ at: Date.now(), down: item.downloadSpeed, up: item.uploadSpeed });
    if (samples.length > 90) samples.splice(0, samples.length - 90);
    this.history.set(item.id, samples);
    item.history = samples.slice(-60);
    if (stored) {
      stored.name = item.name;
      stored.completedAt = item.completedAt;
      const selectionKey = item.files.map((file) => (file.selected ? file.index : 0)).join(',');
      if (stored.files.length !== item.files.length || stored.files.map((file) => (file.selected ? file.index : 0)).join(',') !== selectionKey) {
        stored.files = item.files.map(({ index, path: filePath, length, selected, priority }) => ({ index, path: filePath, length, selected, priority }));
      }
    }
    if (this.queuePaused.has(item.id) && item.status === 'paused') item.status = 'queued';
    this.items.set(item.id, item);
    if (item.status === 'downloading') void this.applyPriorityStage(item);
  }

  /**
   * A magnet is added as a metadata download: aria2 reports the small .torrent
   * payload under the gid we kept, marks it complete, and puts the real
   * BitTorrent download under a new gid in `followedBy`. Without this re-key
   * the row kept showing that metadata payload — a few hundred KB, "100%",
   * "complete" — instead of the torrent being downloaded.
   */
  private adoptFollowed(status: AriaStatus): void {
    const followed = status.followedBy?.find(Boolean);
    const stored = this.stored.get(status.gid);
    if (!followed || !stored) return;
    const previous = status.gid;
    const item = this.items.get(previous);
    this.stored.delete(previous);
    this.items.delete(previous);
    if (this.queuePaused.delete(previous)) this.queuePaused.add(followed);
    if (this.removing.delete(previous)) this.removing.add(followed);
    this.stage.delete(previous);
    const history = this.history.get(previous);
    if (history) {
      this.history.delete(previous);
      this.history.set(followed, history);
    }
    const next: StoredTorrent = { ...stored, id: followed };
    this.stored.set(followed, next);
    const row = this.itemFromStored(next);
    row.status = item?.status === 'paused' ? 'paused' : 'queued';
    this.items.set(followed, row);
    void this.cacheMetadata(next);
    this.scheduleSave();
  }

  /** The .torrent aria2 saved next to the payload becomes the restart cache. */
  private async cacheMetadata(stored: StoredTorrent): Promise<void> {
    const target = this.cachePath(stored.infoHash);
    if (await fsp.access(target).then(() => true, () => false).catch(() => false)) return;
    const hash = stored.infoHash.toLowerCase();
    for (const name of [`${hash}.torrent`, `${hash.toUpperCase()}.torrent`]) {
      const data = await fsp.readFile(path.join(stored.dir, name)).catch(() => null);
      if (data && data.length > 0) {
        await fsp.writeFile(target, data).catch(() => undefined);
        return;
      }
    }
  }

  private async enforceQueue(): Promise<void> {
    const plan = planQueue([...this.items.values()], this.settings);
    for (const id of plan.start) {
      const item = this.items.get(id);
      if (!item) continue;
      this.queuePaused.delete(id);
      await this.call('unpause', [id]).catch(() => undefined);
      item.status = 'downloading';
    }
    for (const id of plan.pause) {
      const item = this.items.get(id);
      if (!item) continue;
      this.queuePaused.add(id);
      await this.call('pause', [id]).catch(() => undefined);
      item.status = 'queued';
    }
  }

  private async enforceSeedGoals(): Promise<void> {
    for (const item of this.items.values()) {
      if (!seedingReached(item, this.settings)) continue;
      item.seedGoalReached = true;
      item.status = 'complete';
      await this.call('pause', [item.id]).catch(() => undefined);
    }
  }

  private async applyPriorityStage(item: TorrentItem): Promise<void> {
    if (item.files.length === 0) return;
    const selected = item.files.filter((file) => file.selected);
    if (selected.length === 0) return;
    const levels: FilePriority[] = ['high', 'normal', 'low'];
    let includeThrough = 0;
    for (const [index, level] of levels.entries()) {
      const group = selected.filter((file) => file.priority === level);
      if (group.length === 0) continue;
      const done = group.every((file) => file.length > 0 && file.completedLength >= file.length);
      if (!done) {
        includeThrough = index;
        break;
      }
      includeThrough = index + 1;
    }
    const allowed = selected.filter((file) => levels.indexOf(file.priority) <= Math.min(includeThrough, 2));
    if (allowed.length === 0) return;
    const spec = allowed.map((file) => file.index).join(',');
    if (this.stage.get(item.id) === spec) return;
    this.stage.set(item.id, spec);
    await this.call('changeOption', [item.id, { 'select-file': spec }]).catch(() => undefined);
  }

  private itemFromStored(stored: StoredTorrent): TorrentItem {
    return {
      id: stored.id,
      infoHash: stored.infoHash,
      name: stored.name,
      dir: stored.dir,
      source: stored.source,
      magnet: buildMagnet(stored.infoHash, stored.name, stored.trackers),
      status: 'paused',
      totalLength: stored.files.reduce((sum, file) => sum + file.length, 0),
      completedLength: 0,
      uploadedLength: 0,
      downloadSpeed: 0,
      uploadSpeed: 0,
      connections: 0,
      seeders: 0,
      eta: 0,
      ratio: 0,
      sequential: stored.sequential,
      addedAt: stored.addedAt,
      completedAt: stored.completedAt,
      files: stored.files.map((file) => ({ ...file, completedLength: 0 })),
      peers: [],
      trackers: trackerEntries(stored.trackers, []),
      meta: stored.meta,
      history: this.history.get(stored.id) ?? [],
      downloadLimit: stored.downloadLimit ?? 0,
      uploadLimit: stored.uploadLimit ?? 0,
    };
  }

  /** Re-applies a torrent's own speed limits after aria2 re-added it. */
  private async applyStoredLimit(gid: string, stored: StoredTorrent): Promise<void> {
    if (!stored.downloadLimit && !stored.uploadLimit) return;
    await this.call('changeOption', [
      gid,
      {
        'max-download-limit': String(stored.downloadLimit ?? 0),
        'max-upload-limit': String(stored.uploadLimit ?? 0),
      },
    ]).catch(() => undefined);
  }

  /** Peers and tracker details for the selected torrent (on demand). */
  async details(id: string): Promise<{ peers: TorrentPeer[]; trackers: TorrentTracker[] }> {
    const item = this.items.get(id);
    if (!item) return { peers: [], trackers: [] };
    const peers = await this.call<{ ip: string; port: string; downloadSpeed: string; uploadSpeed: string; seeder: string; peerId: string }[]>(
      'getPeers',
      [id],
    ).catch(() => []);
    const stored = this.stored.get(id);
    const servers = await this.call<{ index: string; servers: { currentUri: string }[] }[]>('getServers', [id]).catch(() => []);
    const trackerUris = [...new Set([...(stored?.trackers ?? []), ...servers.flatMap((entry) => entry.servers.map((s) => s.currentUri))])];
    const mapped: TorrentPeer[] = peers.map((peer) => ({
      address: `${peer.ip}:${peer.port}`,
      client: decodePeerId(peer.peerId),
      progress: 0,
      downloadSpeed: Number(peer.downloadSpeed) || 0,
      uploadSpeed: Number(peer.uploadSpeed) || 0,
      seeder: peer.seeder === 'true',
      encrypted: false,
    }));
    item.peers = mapped;
    item.trackers = trackerEntries(trackerUris, item.trackers);
    return { peers: mapped, trackers: item.trackers };
  }

  private async freeSpace(): Promise<number> {
    const dir = this.settings.defaultDir;
    if (!dir) return 0;
    const stats = await fsp.statfs(dir).catch(() => null);
    return stats ? Number(stats.bavail) * Number(stats.bsize) : 0;
  }

  /* ------------------------------------------------------------- helpers */

  /** Cached .torrent bytes are keyed by InfoHash, not by aria2's gid. */
  private cachePath(infoHash: string): string {
    return path.join(this.torrentDir, `${infoHash.toLowerCase()}.torrent`);
  }

  /**
   * The .torrent already known for a record.
   *
   * Older builds named the cache after the aria2 gid, and every gid change
   * (restore, daemon restart, numbered copy) left that file behind: the next
   * boot found no cache, re-added the magnet, and the row became the metadata
   * payload — 370 KB at "100% complete" instead of a 58 GB download. The gid
   * file and any other cached .torrent with the same InfoHash are moved to
   * the InfoHash name here, which survives every gid change.
   */
  private async readCache(stored: StoredTorrent): Promise<Buffer | null> {
    const target = this.cachePath(stored.infoHash);
    const infoHash = stored.infoHash.toLowerCase();
    for (const file of [target, path.join(this.torrentDir, `${stored.id}.torrent`)]) {
      const data = await fsp.readFile(file).catch(() => null);
      if (data && data.length > 0) {
        if (file !== target) await fsp.rename(file, target).catch(() => undefined);
        return data;
      }
      // An empty file (disk full while adding) is not a torrent aria2 can add.
      if (data) await fsp.rm(file, { force: true }).catch(() => undefined);
    }
    const names = await fsp.readdir(this.torrentDir).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.torrent')) continue;
      const file = path.join(this.torrentDir, name);
      const data = await fsp.readFile(file).catch(() => null);
      if (!data || data.length === 0) continue;
      let hash = '';
      try {
        hash = parseTorrentFile(data).meta.infoHash.toLowerCase();
      } catch {
        continue;
      }
      if (hash !== infoHash) continue;
      await fsp.rename(file, target).catch(() => undefined);
      return data;
    }
    return null;
  }

  private describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private async load(): Promise<void> {
    for (const file of [this.storePath, `${this.storePath}.bak`]) {
      try {
        const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as PersistedTorrents;
        if (!raw || raw.version !== STATE_VERSION) continue;
        this.settings = normalizeTorrentSettings(raw.settings, this.settings.defaultDir);
        for (const stored of raw.items ?? []) {
          if (!stored?.id) continue;
          this.stored.set(stored.id, stored);
          this.items.set(stored.id, this.itemFromStored(stored));
        }
        return;
      } catch {
        /* try the backup, then start empty */
      }
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, 400);
    this.saveTimer.unref?.();
  }

  /** Atomic write: temp file, backup of the old one, then rename into place. */
  async save(): Promise<void> {
    const payload: PersistedTorrents = {
      version: STATE_VERSION,
      settings: this.getSettings(),
      items: [...this.stored.values()],
    };
    const temporary = `${this.storePath}.tmp`;
    try {
      await fsp.mkdir(this.stateDir, { recursive: true });
      await fsp.writeFile(temporary, JSON.stringify(payload, null, 2), 'utf8');
      await fsp.copyFile(this.storePath, `${this.storePath}.bak`).catch(() => undefined);
      await fsp.rename(temporary, this.storePath);
    } catch (error) {
      this.lastError = this.describe(error);
    }
  }

  private async restoreDownloads(): Promise<void> {
    // A snapshot: each entry is re-keyed with its new aria2 gid below, and a
    // Map iterator would then visit those new keys too — the loop never ended
    // and re-added every torrent dozens of times a second (thousands of
    // paused duplicates inside aria2, a torrent list whose ids kept changing,
    // so clicks could never stay selected, and no bandwidth left to download).
    for (const stored of [...this.stored.values()]) {
      try {
        // Existing torrents get the public trackers too, so a restart repairs
        // the ones added before they were merged automatically.
        stored.trackers = withPublicTrackers(stored.trackers ?? []);
        const cached = await this.readCache(stored);
        const files = stored.files.map((file) => ({ ...file, completedLength: 0 })) as TorrentFile[];
        const gid = await this.addViaRpc({
          ...(cached ? { torrent: cached.toString('base64') } : { magnet: stored.magnet }),
          dir: stored.dir,
          sequential: stored.sequential,
          files,
          trackers: stored.trackers,
          start: false,
        });
        const previous = stored.id;
        this.stored.delete(previous);
        this.items.delete(previous);
        this.stored.set(gid, { ...stored, id: gid });
        const item = this.itemFromStored({ ...stored, id: gid });
        item.files = files;
        // Nothing resumes by itself unless the user asked for it: the default is
        // to open with every torrent stopped, ready to be started by hand.
        item.status = this.settings.startOnLaunch ? 'queued' : 'paused';
        this.items.set(gid, item);
        if (this.settings.startOnLaunch) this.queuePaused.add(gid);
        await this.applyStoredLimit(gid, stored);
      } catch {
        /* keep the record; the next boot tries again */
      }
    }
  }
}

/** Tracker rows, keeping the status we already learned for a URL. */
function trackerEntries(urls: string[], previous: TorrentTracker[]): TorrentTracker[] {
  return urls.map((url) => {
    const known = previous.find((entry) => entry.url === url);
    return known ?? { url, status: 'unknown', peers: 0, message: '' };
  });
}

/** A peer id is either a 20-char string or its 40-char hex form. */
function decodePeerId(value: string): string {
  if (!value) return '';
  if (/^[0-9a-f]{40}$/i.test(value) && /2d|5b/.test(value.slice(0, 2))) {
    const text = Buffer.from(value, 'hex').toString('latin1').replace(/-/g, '').trim();
    if (text && /^[\x20-\x7e]+$/.test(text)) return text.slice(0, 12);
  }
  return value.slice(0, 12);
}


