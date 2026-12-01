/**
 * Pure helpers for the YouTube playlist downloader: URL parsing, the yt-dlp
 * format selector, selection filtering, retry backoff and worker limits.
 * Kept free of Node imports so the renderer can share every rule.
 */

export type PlaylistFormat = 'mp4' | 'mkv' | 'mp3' | 'm4a' | 'opus';
export type PlaylistQuality = 'best' | '2160' | '1440' | '1080' | '720' | '480';

export type PlaylistItemStatus =
  | 'queued'
  | 'downloading'
  | 'processing'
  | 'completed'
  | 'paused'
  | 'error'
  | 'canceled';

export const PLAYLIST_FORMATS: PlaylistFormat[] = ['mp4', 'mkv', 'mp3', 'm4a', 'opus'];
export const PLAYLIST_QUALITIES: PlaylistQuality[] = ['best', '2160', '1440', '1080', '720', '480'];
export const VIDEO_FORMATS: PlaylistFormat[] = ['mp4', 'mkv'];
export const AUDIO_FORMATS: PlaylistFormat[] = ['mp3', 'm4a', 'opus'];
export const MAX_PLAYLIST_WORKERS = 6;
export const MAX_PLAYLIST_RETRIES = 6;

export function isAudioFormat(format: PlaylistFormat): boolean {
  return format === 'mp3' || format === 'm4a' || format === 'opus';
}

/** One selectable video of the playlist, in playlist order. */
export interface PlaylistEntry {
  /** 1-based position in the playlist. */
  index: number;
  videoId: string;
  url: string;
  title: string;
  /** Seconds; 0 when the listing did not report a duration. */
  duration: number;
  thumbnail: string;
}

/** An entry the extractor could not read (private, deleted, members-only). */
export interface PlaylistSkip {
  index: number;
  title: string;
  reason: string;
}

export interface PlaylistPreview {
  id: string;
  url: string;
  title: string;
  uploader: string;
  items: PlaylistEntry[];
  skipped: PlaylistSkip[];
}

export interface PlaylistItemState extends PlaylistEntry {
  status: PlaylistItemStatus;
  /** File name written inside the session folder. */
  filename: string;
  downloaded: number;
  /** Total bytes; 0 while unknown. */
  size: number;
  /** Bytes per second, sampled live. */
  speed: number;
  /** Seconds remaining; 0 while unknown. */
  eta: number;
  savePath?: string;
  error?: string;
  attempts: number;
  startedAt?: number;
  completedAt?: number;
}

export interface PlaylistPrefs {
  dir: string;
  format: PlaylistFormat;
  quality: PlaylistQuality;
  /** Embed available Arabic/English captions. */
  subtitles: boolean;
  /** Put the files in a folder named after the playlist. */
  subfolder: boolean;
  /** 1…6 items downloaded at once. */
  workers: number;
  /** Retries per item after a transient failure. */
  retries: number;
  theme: 'dark' | 'light';
}

export interface PlaylistHistoryItem {
  key: string;
  title: string;
  url: string;
  savePath: string;
  size: number;
  format: PlaylistFormat;
  quality: PlaylistQuality;
  playlistTitle: string;
  completedAt: number;
}

export interface PlaylistSession {
  url: string;
  title: string;
  uploader: string;
  dir: string;
  format: PlaylistFormat;
  quality: PlaylistQuality;
  subtitles: boolean;
  subfolder: boolean;
  workers: number;
  retries: number;
  createdAt: number;
  items: PlaylistItemState[];
}

export interface PlaylistState {
  session: PlaylistSession | null;
  history: PlaylistHistoryItem[];
  prefs: PlaylistPrefs;
}

export const HISTORY_LIMIT = 500;

const YOUTUBE_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];
const PLAYLIST_ID = /^[A-Za-z0-9_-]{10,}$/;

function isYouTubeHost(host: string): boolean {
  const clean = host.replace(/^www\./i, '').toLowerCase();
  return YOUTUBE_HOSTS.some((known) => clean === known || clean.endsWith(`.${known}`));
}

export interface ParsedPlaylistUrl {
  /** Canonical playlist URL handed to yt-dlp. */
  url: string;
  playlistId: string;
  /** Set when the link was a watch page that carries a playlist. */
  videoId?: string;
}

/**
 * Accepts a playlist page (`/playlist?list=…`), a watch page that carries a
 * playlist (`watch?v=…&list=…`), a share link (`youtu.be/…?list=…`), an embed
 * URL (`/embed/videoseries?list=…`) or a bare playlist id.
 */
export function parsePlaylistUrl(input: string): ParsedPlaylistUrl {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('Paste a YouTube playlist link first');
  if (!raw.includes('/') && PLAYLIST_ID.test(raw)) {
    return { url: `https://www.youtube.com/playlist?list=${raw}`, playlistId: raw };
  }

  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new Error('This is not a valid YouTube playlist link');
  }
  if (!/^https?:$/.test(parsed.protocol) || !isYouTubeHost(parsed.hostname)) {
    throw new Error('Only YouTube playlist links are supported');
  }

  const list = (parsed.searchParams.get('list') ?? '').trim();
  if (!list || !PLAYLIST_ID.test(list)) {
    throw new Error('This link has no playlist id — open the playlist on YouTube and copy its full link');
  }
  const videoId = parsed.hostname.includes('youtu.be')
    ? parsed.pathname.replace(/^\/+/, '').slice(0, 11) || undefined
    : parsed.searchParams.get('v') ?? undefined;

  return {
    url: `https://www.youtube.com/playlist?list=${list}`,
    playlistId: list,
    videoId: videoId && PLAYLIST_ID.test(videoId) ? videoId : undefined,
  };
}

/** True when the link is a YouTube playlist (never throws). */
export function isPlaylistUrl(input: string | null | undefined): boolean {
  try {
    parsePlaylistUrl(input ?? '');
    return true;
  } catch {
    return false;
  }
}

export function watchUrlOf(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export interface PlaylistFormatPlan {
  kind: 'video' | 'audio';
  /** Written container extension. */
  ext: PlaylistFormat;
  /** yt-dlp `-f` selector. */
  selector: string;
}

/** The yt-dlp selector for a format/quality pair. */
export function buildFormatPlan(format: PlaylistFormat, quality: PlaylistQuality): PlaylistFormatPlan {
  if (isAudioFormat(format)) {
    return { kind: 'audio', ext: format, selector: 'bestaudio/best' };
  }
  const height = quality === 'best' ? 0 : Number(quality);
  const selector = height
    ? `bv*[height<=${height}]+ba/b[height<=${height}]/b`
    : 'bv*+ba/b';
  return { kind: 'video', ext: format, selector };
}

export function clampWorkers(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 3;
  return Math.min(MAX_PLAYLIST_WORKERS, Math.max(1, Math.round(number)));
}

export function clampRetries(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 2;
  return Math.min(MAX_PLAYLIST_RETRIES, Math.max(0, Math.round(number)));
}

/** 1s, 2s, 4s … capped at 30s — the wait before retry number `attempt`. */
export function retryDelayMs(attempt: number): number {
  const step = Math.max(1, Math.round(attempt));
  return Math.min(30_000, 1000 * 2 ** (step - 1));
}

/** Only entries the user ticked, in playlist order. */
export function selectableItems(items: PlaylistEntry[], selected: Iterable<string>): PlaylistEntry[] {
  const wanted = new Set(selected);
  return items.filter((item) => wanted.has(item.videoId)).sort((a, b) => a.index - b.index);
}

/** Every entry video id, for "Select all". */
export function allVideoIds(items: PlaylistEntry[]): string[] {
  return items.map((item) => item.videoId);
}

/** Removes characters Windows rejects, keeping the title readable. */
export function safeName(input: string, fallback = 'video'): string {
  const clean = String(input ?? '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
    .slice(0, 140)
    .trim();
  return clean || fallback;
}

/** `Title.ext`, made unique inside one playlist by adding ` (n)`. */
export function uniqueFilename(title: string, ext: string, taken: Set<string>): string {
  const stem = safeName(title.replace(/\.[a-z0-9]{1,5}$/i, ''));
  let candidate = `${stem}.${ext}`;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${stem} (${n}).${ext}`;
    n += 1;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

export function overallProgress(items: PlaylistItemState[]): {
  total: number;
  completed: number;
  failed: number;
  active: number;
  queued: number;
  percent: number;
  speed: number;
  eta: number;
} {
  const total = items.length;
  const completed = items.filter((item) => item.status === 'completed').length;
  const failed = items.filter((item) => item.status === 'error' || item.status === 'canceled').length;
  const active = items.filter((item) => item.status === 'downloading' || item.status === 'processing').length;
  const queued = items.filter((item) => item.status === 'queued' || item.status === 'paused').length;
  const bytes = items.reduce((sum, item) => sum + item.downloaded, 0);
  const size = items.reduce((sum, item) => sum + item.size, 0);
  const speed = items.reduce((sum, item) => sum + (item.status === 'downloading' ? item.speed : 0), 0);
  // Finished items count whole; a running item contributes its own fraction.
  const partial = items.reduce((sum, item) => {
    if (item.status === 'completed') return sum + 1;
    if (item.size > 0) return sum + Math.min(1, item.downloaded / item.size);
    return sum;
  }, 0);
  const percent = total === 0 ? 0 : Math.min(100, (partial / total) * 100);
  const eta = speed > 0 && size > bytes ? Math.round((size - bytes) / speed) : 0;
  return { total, completed, failed, active, queued, percent, speed, eta };
}

export function defaultPrefs(dir: string): PlaylistPrefs {
  return {
    dir,
    format: 'mp4',
    quality: '1080',
    subtitles: false,
    subfolder: true,
    workers: 3,
    retries: 2,
    theme: 'dark',
  };
}

export function normalizePrefs(input: Partial<PlaylistPrefs> | undefined, dir: string): PlaylistPrefs {
  const base = defaultPrefs(dir);
  if (!input) return base;
  const format = PLAYLIST_FORMATS.includes(input.format as PlaylistFormat) ? (input.format as PlaylistFormat) : base.format;
  const quality = PLAYLIST_QUALITIES.includes(input.quality as PlaylistQuality) ? (input.quality as PlaylistQuality) : base.quality;
  return {
    dir: typeof input.dir === 'string' && input.dir.trim() ? input.dir.trim() : base.dir,
    format,
    quality,
    subtitles: Boolean(input.subtitles),
    subfolder: input.subfolder === undefined ? base.subfolder : Boolean(input.subfolder),
    workers: clampWorkers(input.workers),
    retries: clampRetries(input.retries),
    theme: input.theme === 'light' ? 'light' : 'dark',
  };
}

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
