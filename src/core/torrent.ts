import crypto from 'node:crypto';

/**
 * BitTorrent model and helpers shared by the engine, the bridge and the UI.
 *
 * Everything in this file is pure: torrent/magnet parsing, file selection,
 * queue decisions, seeding goals and settings normalization. The network engine
 * (aria2c over JSON-RPC, see `torrent-engine.ts`) is the only part that does IO,
 * so all of the rules below can be unit tested without a tracker or a peer.
 */

export type TorrentStatus = 'queued' | 'checking' | 'downloading' | 'seeding' | 'paused' | 'complete' | 'error';

export type FilePriority = 'low' | 'normal' | 'high';

export type EncryptionMode = 'disable' | 'allow' | 'prefer' | 'require';

export interface TorrentFile {
  /** 1-based index, the way aria2 numbers the files of a torrent. */
  index: number;
  path: string;
  length: number;
  completedLength: number;
  /** The user downloaded this file; unchecked files are skipped. */
  selected: boolean;
  priority: FilePriority;
}

export interface TorrentPeer {
  address: string;
  client: string;
  /** Percentage of the torrent this peer already has. */
  progress: number;
  downloadSpeed: number;
  uploadSpeed: number;
  seeder: boolean;
  encrypted: boolean;
}

export interface TorrentTracker {
  url: string;
  status: 'working' | 'waiting' | 'error' | 'unknown';
  peers: number;
  message: string;
  nextAnnounce?: number;
}

export interface TorrentMeta {
  name: string;
  infoHash: string;
  comment?: string;
  createdBy?: string;
  creationDate?: number;
  pieceLength: number;
  pieces: number;
  private: boolean;
}

export interface TorrentItem {
  /** aria2 GID, stable for the lifetime of the download. */
  id: string;
  infoHash: string;
  name: string;
  /** Where the payload is written (aria2's `dir`). */
  dir: string;
  /** `file` when it came from a .torrent, `magnet` when metadata must be fetched. */
  source: 'file' | 'magnet';
  magnet: string;
  status: TorrentStatus;
  totalLength: number;
  completedLength: number;
  uploadedLength: number;
  downloadSpeed: number;
  uploadSpeed: number;
  /** Connected peers and seeds, as `connections` / `numSeeders` from aria2. */
  connections: number;
  seeders: number;
  eta: number;
  ratio: number;
  /** 0–1, from aria2's `verifiedLength` when checking. */
  verifyProgress?: number;
  sequential: boolean;
  addedAt: number;
  completedAt?: number;
  error?: string;
  /** Set once the seeding goal stopped it, so the UI can say why it stopped. */
  seedGoalReached?: boolean;
  files: TorrentFile[];
  peers: TorrentPeer[];
  trackers: TorrentTracker[];
  meta?: TorrentMeta;
  /** Speed history used by the Speed tab chart (one sample per poll). */
  history?: { at: number; down: number; up: number }[];
  /** Per-torrent speed limits in bytes per second (0 = the global limit). */
  downloadLimit: number;
  uploadLimit: number;
}

export interface TorrentSettings {
  /* General */
  defaultDir: string;
  startOnAdd: boolean;
  /** Resume the saved torrents when the app opens. Off by default. */
  startOnLaunch: boolean;
  sequential: boolean;
  theme: 'dark' | 'light';
  /* Connection */
  listenPort: number;
  maxPeersPerTorrent: number;
  encryption: EncryptionMode;
  upnp: boolean;
  /* Bandwidth (bytes per second, 0 = unlimited) */
  downloadLimit: number;
  uploadLimit: number;
  altEnabled: boolean;
  altDownloadLimit: number;
  altUploadLimit: number;
  /* Queueing */
  maxActiveDownloads: number;
  maxActiveTorrents: number;
  seedRatio: number;
  seedTimeMinutes: number;
  /* BitTorrent */
  dht: boolean;
  pex: boolean;
  lsd: boolean;
  preallocate: boolean;
  diskCacheMb: number;
  ipFilterEnabled: boolean;
}

export interface TorrentStats {
  downloadSpeed: number;
  uploadSpeed: number;
  active: number;
  waiting: number;
  stopped: number;
  /** DHT nodes from aria2's global stat. */
  dhtNodes: number;
  freeSpace: number;
}

export const DEFAULT_TORRENT_SETTINGS: TorrentSettings = {
  defaultDir: '',
  startOnAdd: true,
  startOnLaunch: false,
  sequential: false,
  theme: 'dark',
  listenPort: 6881,
  maxPeersPerTorrent: 55,
  encryption: 'allow',
  upnp: true,
  downloadLimit: 0,
  uploadLimit: 0,
  altEnabled: false,
  altDownloadLimit: 64 * 1024,
  altUploadLimit: 16 * 1024,
  maxActiveDownloads: 3,
  maxActiveTorrents: 5,
  seedRatio: 1.5,
  seedTimeMinutes: 0,
  dht: true,
  pex: true,
  lsd: true,
  preallocate: true,
  diskCacheMb: 64,
  ipFilterEnabled: false,
};

function num(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Fills in every field, clamping numbers and rejecting unknown enum values. */
export function normalizeTorrentSettings(input: unknown, fallbackDir = ''): TorrentSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<TorrentSettings>;
  const theme = raw.theme === 'light' ? 'light' : 'dark';
  const encryption: EncryptionMode =
    raw.encryption === 'disable' || raw.encryption === 'prefer' || raw.encryption === 'require' ? raw.encryption : 'allow';
  return {
    defaultDir: typeof raw.defaultDir === 'string' && raw.defaultDir.trim() ? raw.defaultDir.trim() : fallbackDir,
    startOnAdd: bool(raw.startOnAdd, DEFAULT_TORRENT_SETTINGS.startOnAdd),
    startOnLaunch: bool(raw.startOnLaunch, DEFAULT_TORRENT_SETTINGS.startOnLaunch),
    sequential: bool(raw.sequential, DEFAULT_TORRENT_SETTINGS.sequential),
    theme,
    listenPort: num(raw.listenPort, DEFAULT_TORRENT_SETTINGS.listenPort, 1024, 65535),
    maxPeersPerTorrent: num(raw.maxPeersPerTorrent, DEFAULT_TORRENT_SETTINGS.maxPeersPerTorrent, 4, 200),
    encryption,
    upnp: bool(raw.upnp, DEFAULT_TORRENT_SETTINGS.upnp),
    downloadLimit: num(raw.downloadLimit, 0, 0, 1024 ** 3),
    uploadLimit: num(raw.uploadLimit, 0, 0, 1024 ** 3),
    altEnabled: bool(raw.altEnabled, false),
    altDownloadLimit: num(raw.altDownloadLimit, DEFAULT_TORRENT_SETTINGS.altDownloadLimit, 0, 1024 ** 3),
    altUploadLimit: num(raw.altUploadLimit, DEFAULT_TORRENT_SETTINGS.altUploadLimit, 0, 1024 ** 3),
    maxActiveDownloads: num(raw.maxActiveDownloads, DEFAULT_TORRENT_SETTINGS.maxActiveDownloads, 1, 50),
    maxActiveTorrents: num(raw.maxActiveTorrents, DEFAULT_TORRENT_SETTINGS.maxActiveTorrents, 1, 100),
    seedRatio: num(raw.seedRatio, DEFAULT_TORRENT_SETTINGS.seedRatio, 0, 100),
    seedTimeMinutes: num(raw.seedTimeMinutes, 0, 0, 100000),
    dht: bool(raw.dht, DEFAULT_TORRENT_SETTINGS.dht),
    pex: bool(raw.pex, DEFAULT_TORRENT_SETTINGS.pex),
    lsd: bool(raw.lsd, DEFAULT_TORRENT_SETTINGS.lsd),
    preallocate: bool(raw.preallocate, DEFAULT_TORRENT_SETTINGS.preallocate),
    diskCacheMb: num(raw.diskCacheMb, DEFAULT_TORRENT_SETTINGS.diskCacheMb, 0, 4096),
    ipFilterEnabled: bool(raw.ipFilterEnabled, false),
  };
}

/** Limits actually in force: the alternate profile wins while it is on. */
export function activeLimits(settings: TorrentSettings): { download: number; upload: number } {
  return settings.altEnabled
    ? { download: settings.altDownloadLimit, upload: settings.altUploadLimit }
    : { download: settings.downloadLimit, upload: settings.uploadLimit };
}

/* ----------------------------------------------------------------- magnet */

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** BitTorrent infohashes are 40 hex chars, or 32 base32 chars in older links. */
export function normalizeInfoHash(value: string): string | null {
  const clean = String(value ?? '').trim().toUpperCase();
  if (/^[0-9A-F]{40}$/.test(clean)) return clean.toLowerCase();
  if (/^[A-Z2-7]{32}$/.test(clean)) {
    let bits = '';
    for (const char of clean) {
      const index = BASE32.indexOf(char);
      if (index < 0) return null;
      bits += index.toString(2).padStart(5, '0');
    }
    let hex = '';
    for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    return hex.length === 40 ? hex : null;
  }
  return null;
}

export interface ParsedMagnet {
  infoHash: string;
  name: string;
  trackers: string[];
  webSeeds: string[];
}

/** Parses a `magnet:` URI, keeping its display name, trackers and web seeds. */
export function parseMagnet(uri: string): ParsedMagnet | null {
  const raw = String(uri ?? '').trim();
  if (!/^magnet:\?/i.test(raw)) return null;
  const params = new URLSearchParams(raw.slice(raw.indexOf('?') + 1));
  let infoHash: string | null = null;
  for (const xt of params.getAll('xt')) {
    const match = /^urn:btih:([A-Za-z0-9]+)$/i.exec(xt.trim());
    if (match) {
      infoHash = normalizeInfoHash(match[1]);
      if (infoHash) break;
    }
  }
  if (!infoHash) return null;
  return {
    infoHash,
    name: (params.get('dn') ?? '').trim(),
    trackers: params.getAll('tr').map((item) => item.trim()).filter(Boolean),
    webSeeds: params.getAll('ws').map((item) => item.trim()).filter(Boolean),
  };
}

/** Builds the magnet link the UI copies for a torrent. */
export function buildMagnet(infoHash: string, name?: string, trackers: string[] = []): string {
  const hash = normalizeInfoHash(infoHash) ?? infoHash.trim();
  const parts = [`xt=urn:btih:${hash}`];
  if (name) parts.push(`dn=${encodeURIComponent(name)}`);
  for (const tracker of trackers) {
    if (tracker.trim()) parts.push(`tr=${encodeURIComponent(tracker.trim())}`);
  }
  return `magnet:?${parts.join('&')}`;
}

/**
 * Extra announce URLs merged into every torrent. The announce list baked into a
 * .torrent file ages badly — most of its trackers are dead within months — and
 * a torrent whose only trackers are dead finds no peers and no seeds, so it
 * crawls at a few KB/s even though the swarm is healthy. These are the public
 * trackers that keep working.
 */
export const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.qu.ax:6969/announce',
  'udp://tracker.theoks.net:6969/announce',
  'http://tracker.bt4g.com:2095/announce',
  'udp://tracker.torrent.eu.org:451/announce',
];

/** The torrent's own trackers first, then the public ones it is missing. */
export function withPublicTrackers(trackers: string[]): string[] {
  const merged = trackers.map((tracker) => tracker.trim()).filter(Boolean);
  const seen = new Set(merged.map((tracker) => tracker.toLowerCase()));
  for (const tracker of PUBLIC_TRACKERS) {
    if (seen.has(tracker.toLowerCase())) continue;
    seen.add(tracker.toLowerCase());
    merged.push(tracker);
  }
  return merged;
}

/* ---------------------------------------------------------------- bencode */

type BencodeValue = number | Buffer | BencodeValue[] | { [key: string]: BencodeValue };

interface Decoded {
  value: BencodeValue;
  /** Offset just past this value. */
  end: number;
}

function decodeAt(buffer: Buffer, offset: number): Decoded {
  const marker = buffer[offset];
  if (marker >= 0x30 && marker <= 0x39) {
    const colon = buffer.indexOf(0x3a, offset);
    if (colon < 0) throw new Error('malformed bencode: missing string separator');
    const length = Number(buffer.subarray(offset, colon).toString('utf8'));
    if (!Number.isFinite(length) || length < 0) throw new Error('malformed bencode: bad string length');
    const start = colon + 1;
    const end = start + length;
    if (end > buffer.length) throw new Error('malformed bencode: truncated string');
    return { value: buffer.subarray(start, end), end };
  }
  if (marker === 0x69 /* i */) {
    const endMarker = buffer.indexOf(0x65 /* e */, offset);
    if (endMarker < 0) throw new Error('malformed bencode: unterminated integer');
    const value = Number(buffer.subarray(offset + 1, endMarker).toString('utf8'));
    if (!Number.isFinite(value)) throw new Error('malformed bencode: bad integer');
    return { value, end: endMarker + 1 };
  }
  if (marker === 0x6c /* l */) {
    const list: BencodeValue[] = [];
    let cursor = offset + 1;
    while (buffer[cursor] !== 0x65 /* e */) {
      if (cursor >= buffer.length) throw new Error('malformed bencode: unterminated list');
      const item = decodeAt(buffer, cursor);
      list.push(item.value);
      cursor = item.end;
    }
    return { value: list, end: cursor + 1 };
  }
  if (marker === 0x64 /* d */) {
    const dict: { [key: string]: BencodeValue } = {};
    let cursor = offset + 1;
    while (buffer[cursor] !== 0x65) {
      if (cursor >= buffer.length) throw new Error('malformed bencode: unterminated dictionary');
      const key = decodeAt(buffer, cursor);
      if (!Buffer.isBuffer(key.value)) throw new Error('malformed bencode: non-string dictionary key');
      const value = decodeAt(buffer, key.end);
      dict[key.value.toString('utf8')] = value.value;
      cursor = value.end;
    }
    return { value: dict, end: cursor + 1 };
  }
  throw new Error('malformed bencode: unknown marker');
}

export function decodeBencode(buffer: Buffer): BencodeValue {
  return decodeAt(buffer, 0).value;
}

export type BencodeInput = string | number | Buffer | BencodeInput[] | { [key: string]: BencodeInput };

export function encodeBencode(value: BencodeInput): Buffer {
  if (typeof value === 'string') return encodeBencode(Buffer.from(value, 'utf8'));
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${value.length}:`, 'utf8'), value]);
  if (typeof value === 'number') return Buffer.from(`i${Math.trunc(value)}e`, 'utf8');
  if (Array.isArray(value)) {
    return Buffer.concat([Buffer.from('l', 'utf8'), ...value.map((item) => encodeBencode(item)), Buffer.from('e', 'utf8')]);
  }
  const keys = Object.keys(value as { [key: string]: BencodeInput }).sort();
  const parts: Buffer[] = [Buffer.from('d', 'utf8')];
  for (const key of keys) parts.push(encodeBencode(key), encodeBencode((value as { [key: string]: BencodeInput })[key]));
  parts.push(Buffer.from('e', 'utf8'));
  return Buffer.concat(parts);
}

function text(value: BencodeValue | undefined): string {
  return Buffer.isBuffer(value) ? value.toString('utf8') : '';
}

/** Reads `a/b/c.txt` out of a torrent's path list. */
function filePath(parts: BencodeValue[] | undefined): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => (Buffer.isBuffer(part) ? part.toString('utf8') : String(part)))
    .filter(Boolean)
    .join('/');
}

/**
 * Parses a `.torrent` file: name, every file (with the single-file fallback),
 * piece size/count and the info-hash, which is the SHA-1 of the raw bencoded
 * `info` dictionary (never of a re-encoded copy).
 */
export function parseTorrentFile(
  buffer: Buffer,
): { meta: TorrentMeta; files: Omit<TorrentFile, 'selected' | 'priority'>[]; trackers: string[] } {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('The torrent file is empty');
  const dictionary = decodeBencode(buffer) as { [key: string]: BencodeValue };
  if (!dictionary || typeof dictionary !== 'object' || !dictionary.info) throw new Error('Not a .torrent file: no info dictionary');
  const infoStart = buffer.indexOf(Buffer.from('4:infod', 'utf8'));
  if (infoStart < 0) throw new Error('Not a .torrent file: unreadable info dictionary');
  const info = decodeAt(buffer, infoStart + 6);
  if (!Buffer.isBuffer(info.value) && typeof info.value === 'object') {
    const infoRaw = buffer.subarray(infoStart + 6, info.end);
    const infoHash = crypto.createHash('sha1').update(infoRaw).digest('hex');
    const dict = info.value as { [key: string]: BencodeValue };
    const name = text(dict['name.utf-8']) || text(dict.name) || 'torrent';
    const pieceLength = Number(dict['piece length']);
    const piecesRaw = dict.pieces;
    const pieces = Buffer.isBuffer(piecesRaw) ? Math.floor(piecesRaw.length / 20) : 0;
    const files: Omit<TorrentFile, 'selected' | 'priority'>[] = [];
    if (Array.isArray(dict.files)) {
      for (const [index, rawEntry] of (dict.files as BencodeValue[]).entries()) {
        const entry = rawEntry as { [key: string]: BencodeValue };
        const pathParts = Array.isArray(entry['path.utf-8'])
          ? (entry['path.utf-8'] as BencodeValue[])
          : Array.isArray(entry.path)
            ? (entry.path as BencodeValue[])
            : [];
        const inner = filePath(pathParts);
        files.push({
          index: index + 1,
          path: inner ? `${name}/${inner}` : name,
          length: Number(entry.length) || 0,
          completedLength: 0,
        });
      }
    } else {
      files.push({ index: 1, path: name, length: Number(dict.length) || 0, completedLength: 0 });
    }
    const trackers: string[] = [];
    if (Array.isArray(dictionary['announce-list'])) {
      for (const tier of dictionary['announce-list'] as BencodeValue[]) {
        if (!Array.isArray(tier)) continue;
        for (const url of tier) if (Buffer.isBuffer(url)) trackers.push(url.toString('utf8'));
      }
    }
    const announce = text(dictionary.announce);
    if (announce) trackers.push(announce);
    return {
      meta: {
        name,
        infoHash,
        comment: text(dictionary.comment) || undefined,
        createdBy: text(dictionary['created by']) || undefined,
        creationDate: Number(dictionary['creation date']) || undefined,
        pieceLength: Number.isFinite(pieceLength) ? pieceLength : 0,
        pieces,
        private: Boolean(dict.private === 1),
      },
      files,
      trackers: [...new Set(trackers)],
    };
  }
  throw new Error('Not a .torrent file: unreadable info dictionary');
}

/* --------------------------------------------------------- file selection */

/**
 * aria2's `select-file` option is a 1-based index list with ranges: `1,3-5`.
 * Unchecked files are simply absent.
 */
export function fileSelection(files: TorrentFile[]): string {
  const indexes = files.filter((file) => file.selected).map((file) => file.index).sort((a, b) => a - b);
  if (indexes.length === 0) return '';
  if (indexes.length === files.length) return 'all';
  const ranges: string[] = [];
  let start = indexes[0];
  let previous = indexes[0];
  for (const index of indexes.slice(1)) {
    if (index === previous + 1) {
      previous = index;
      continue;
    }
    ranges.push(start === previous ? String(start) : `${start}-${previous}`);
    start = index;
    previous = index;
  }
  ranges.push(start === previous ? String(start) : `${start}-${previous}`);
  return ranges.join(',');
}

/** Reads a `select-file` value back into per-file checkboxes. */
export function parseFileSelection(spec: string, count: number): boolean[] {
  const selected = new Array<boolean>(count).fill(false);
  if (!spec || spec === 'all') {
    selected.fill(true);
    return selected;
  }
  for (const part of spec.split(',')) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!range) continue;
    const from = Number(range[1]);
    const to = range[2] ? Number(range[2]) : from;
    for (let index = from; index <= to; index += 1) {
      if (index >= 1 && index <= count) selected[index - 1] = true;
    }
  }
  return selected;
}

/** High first, then normal, then low: the order aria2 is nudged to follow. */
export const PRIORITY_ORDER: FilePriority[] = ['high', 'normal', 'low'];

export function selectedFileIndexes(files: TorrentFile[], priority?: FilePriority): number[] {
  return files
    .filter((file) => file.selected && (priority ? file.priority === priority : true))
    .map((file) => file.index);
}

/* ------------------------------------------------------------------ queue */

export interface QueuePlan {
  /** Ids that should be running now. */
  start: string[];
  /** Ids that exceed the queue limits and must wait. */
  pause: string[];
}

/** Checking, downloading and seeding all count as active torrents. */
export function isActiveTorrent(status: TorrentStatus): boolean {
  return status === 'downloading' || status === 'checking' || status === 'seeding';
}

/**
 * Which torrents may run, in list order. `maxActiveDownloads` caps torrents that
 * are not seeding, `maxActiveTorrents` caps everything, and seeding torrents
 * only count against the second limit — exactly what a download queue needs.
 */
export function planQueue(items: Pick<TorrentItem, 'id' | 'status'>[], settings: TorrentSettings): QueuePlan {
  const active = items.filter((item) => isActiveTorrent(item.status));
  const downloads = active.filter((item) => item.status !== 'seeding');
  let downloadSlots = Math.max(0, settings.maxActiveDownloads - downloads.length);
  let totalSlots = Math.max(0, settings.maxActiveTorrents - active.length);
  const start: string[] = [];

  for (const item of items) {
    // Only torrents the queue itself stopped are worth resuming: a torrent the
    // user paused stays paused.
    if (item.status !== 'queued') continue;
    if (downloadSlots <= 0 || totalSlots <= 0) continue;
    start.push(item.id);
    downloadSlots -= 1;
    totalSlots -= 1;
  }

  // Limits lowered while torrents were running: stop the overflow from the end.
  const pause: string[] = [];
  for (const item of downloads.slice(settings.maxActiveDownloads)) pause.push(item.id);
  const stillActive = active.filter((item) => !pause.includes(item.id));
  for (const item of stillActive.slice(settings.maxActiveTorrents)) {
    if (!pause.includes(item.id)) pause.push(item.id);
  }
  return { start, pause };
}

/** Share ratio for the UI: uploaded ÷ downloaded, 0 while nothing is downloaded. */
export function ratioOf(uploaded: number, completed: number): number {
  if (!completed || completed <= 0) return 0;
  return Math.round((uploaded / completed) * 1000) / 1000;
}

/** Seconds left at the current speed, 0 when there is nothing to wait for. */
export function etaOf(total: number, completed: number, speed: number): number {
  const remaining = Math.max(0, total - completed);
  if (remaining === 0 || !speed || speed <= 0) return 0;
  return Math.round(remaining / speed);
}

/**
 * Seeding goal of a finished torrent: the ratio and/or the seed time from the
 * settings. Both empty means "seed forever".
 */
export function seedingReached(
  torrent: Pick<TorrentItem, 'status' | 'ratio' | 'completedAt'>,
  settings: Pick<TorrentSettings, 'seedRatio' | 'seedTimeMinutes'>,
  now = Date.now(),
): boolean {
  if (torrent.status !== 'seeding') return false;
  const ratioGoal = settings.seedRatio > 0 && torrent.ratio >= settings.seedRatio;
  const minutes = settings.seedTimeMinutes > 0 && torrent.completedAt ? (now - torrent.completedAt) / 60000 : 0;
  const timeGoal = settings.seedTimeMinutes > 0 && minutes >= settings.seedTimeMinutes;
  return ratioGoal || timeGoal;
}

/* -------------------------------------------------------------- IP filter */

/** One CIDR range of the blocklist (`1.2.3.0/24`, or a bare address). */
export interface IpRange {
  start: number;
  end: number;
}

function ipv4ToInt(value: string): number | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value.trim());
  if (!match) return null;
  let result = 0;
  for (let index = 1; index <= 4; index += 1) {
    const part = Number(match[index]);
    if (part > 255) return null;
    result = result * 256 + part;
  }
  return result;
}

/** Reads a `blocklist.p2p`-style file: one `start-end` or CIDR range per line. */
export function parseIpFilter(text: string): IpRange[] {
  const ranges: IpRange[] = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const cidr = /^([\d.]+)\/(\d{1,2})$/.exec(line);
    if (cidr) {
      const base = ipv4ToInt(cidr[1]);
      const bits = Number(cidr[2]);
      if (base === null || bits > 32) continue;
      const size = 2 ** (32 - bits);
      const start = Math.floor(base / size) * size;
      ranges.push({ start, end: start + size - 1 });
      continue;
    }
    const span = /^([\d.]+)\s*-\s*([\d.]+)$/.exec(line);
    if (span) {
      const start = ipv4ToInt(span[1]);
      const end = ipv4ToInt(span[2]);
      if (start !== null && end !== null && end >= start) ranges.push({ start, end });
    }
  }
  return ranges;
}

export function isIpBlocked(address: string, ranges: IpRange[]): boolean {
  if (ranges.length === 0) return false;
  const clean = address.replace(/^::ffff:/i, '').split(':')[0];
  const value = ipv4ToInt(clean);
  if (value === null) return false;
  return ranges.some((range) => value >= range.start && value <= range.end);
}
