/**
 * Site video resolver: every site, every quality, the audio and the subtitles.
 *
 * A watch page (YouTube, Facebook, TikTok, Instagram, X, Vimeo, …) does not
 * expose a downloadable file in its HTML: the player gets a signed manifest
 * that the page hides behind its own scripts. yt-dlp knows every extractor, so
 * Mobdi asks it for the format list and lets it fetch the chosen rendition,
 * muxing video + audio with the bundled FFmpeg and embedding the subtitles the
 * user picked. Nothing is scraped by hand and no signature is decoded here.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import type { VideoFormat, VideoProbe, VideoSubtitle } from './video-page';
import { downloadMediaFile, ffmpegArgs, runFfmpeg, type ConnectionProgress } from './stream-job';

const PROBE_TIMEOUT = 45_000;
const DOWNLOAD_IDLE_TIMEOUT = 120_000;

const LANGUAGE_NAMES: Record<string, string> = {
  ar: 'العربية',
  en: 'English',
  fr: 'Français',
  es: 'Español',
  de: 'Deutsch',
  it: 'Italiano',
  pt: 'Português',
  ru: 'Русский',
  tr: 'Türkçe',
  hi: 'हिन्दी',
  ur: 'اردو',
  fa: 'فارسی',
  id: 'Bahasa Indonesia',
  ms: 'Bahasa Melayu',
  ja: '日本語',
  ko: '한국어',
  zh: '中文',
  nl: 'Nederlands',
  pl: 'Polski',
  sv: 'Svenska',
  uk: 'Українська',
  he: 'עברית',
  th: 'ไทย',
  vi: 'Tiếng Việt',
  el: 'Ελληνικά',
  ro: 'Română',
  hu: 'Magyar',
  cs: 'Čeština',
};

function languageName(code: string): string {
  const base = code.split('-')[0].toLowerCase();
  return LANGUAGE_NAMES[base] ?? code;
}

function megabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 100) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1)} MB`;
}

/** Splits a format's `filesize`/`filesize_approx` into a number. */
function sizeOf(format: any): number {
  const value = Number(format?.filesize ?? format?.filesize_approx ?? 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * The size of a rendition in bytes. Some extractors (YouTube above all) report
 * no file size at all, so the bitrate and the duration are used to estimate it
 * instead of leaving the quality rows without a size.
 */
function approximateSize(format: any, duration: number): number {
  const own = sizeOf(format);
  if (own > 0) return own;
  const kbps = Number(format?.tbr ?? format?.abr ?? format?.bitrate ?? 0);
  if (!Number.isFinite(kbps) || kbps <= 0 || duration <= 0) return 0;
  return Math.round(((kbps * 1000) / 8) * duration);
}

function hasVideo(format: any): boolean {
  const codec = String(format?.vcodec ?? 'none');
  return codec !== 'none' && codec !== '' && format?.ext !== 'mhtml';
}

function hasAudio(format: any): boolean {
  const codec = String(format?.acodec ?? 'none');
  return codec !== 'none' && codec !== '';
}

/**
 * Higher is better: a plain https rendition, then muxed, MP4/H.264 (plays
 * everywhere), then bitrate.
 *
 * The https preference is what makes the eight-connection download possible:
 * a m3u8 rendition from the same page only ever arrives as yt-dlp's own single
 * fragment ladder, while a direct https file is fetched in eight parallel byte
 * ranges. YouTube publishes both for every height, and its HLS variant reports
 * a higher bitrate (it carries the audio too), so without this the HLS one
 * always won and the parallel downloader never ran.
 */
function videoScore(format: any): number {
  let score = Number(format?.tbr ?? format?.bitrate ?? 0) / 1000;
  const protocol = String(format?.protocol ?? '');
  if (protocol === 'https' || protocol === 'http') score += 700;
  if (hasAudio(format)) score += 500;
  const ext = String(format?.ext ?? '');
  if (ext === 'mp4') score += 120;
  if (/^(avc|h264)/i.test(String(format?.vcodec ?? ''))) score += 60;
  if (protocol.startsWith('m3u8')) score += 10;
  return score;
}

function audioScore(format: any): number {
  return Number(format?.abr ?? format?.tbr ?? 0);
}

/**
 * Builds the quality list: one entry per resolution (the best rendition of
 * that height, preferring a muxed MP4), plus an MP3 audio-only entry.
 */
export function buildVideoFormats(rawFormats: any[], duration = 0): VideoFormat[] {
  const usable = (rawFormats ?? []).filter(
    (format) => format && typeof format.format_id === 'string' && String(format.protocol ?? '') !== 'mhtml',
  );
  const videos = usable.filter(hasVideo);
  const audios = usable.filter((format) => !hasVideo(format) && hasAudio(format));
  const bestAudio = [...audios].sort((a, b) => audioScore(b) - audioScore(a))[0];
  const audioSize = bestAudio ? approximateSize(bestAudio, duration) : 0;

  // Best rendition of every height, preferring one that already carries audio.
  const byHeight = new Map<number, any>();
  for (const format of videos) {
    const height = Number(format.height ?? 0) || 0;
    const key = height > 0 ? height : Math.round(Number(format.tbr ?? 0));
    const current = byHeight.get(key);
    if (!current || videoScore(format) > videoScore(current)) byHeight.set(key, format);
  }

  const entries = [...byHeight.entries()]
    .filter(([height]) => height > 0)
    .sort((a, b) => b[0] - a[0]);

  const formats: VideoFormat[] = entries.map(([height, format]) => {
    const muxed = hasAudio(format) || !bestAudio;
    const ext = String(format.ext ?? 'mp4');
    const fps = Number(format.fps ?? 0) || 0;
    // Only advertise a size when the extractor actually reported one; a made-up
    // number is worse than none, and the audio size alone is misleading.
    const own = approximateSize(format, duration);
    const size = own > 0 ? own + (muxed ? 0 : audioSize) : 0;
    const estimated = sizeOf(format) === 0 && own > 0;
    const note = [String(format.vcodec ?? '').split('.')[0], muxed ? '' : String(bestAudio?.acodec ?? '').split('.')[0]]
      .filter(Boolean)
      .join(' · ');
    const label = [`${height}p${fps > 30 ? Math.round(fps) : ''}`, ext.toUpperCase()].filter(Boolean).join(' · ');
    const sizeLabel = megabytes(size) ? `${estimated ? '~' : ''}${megabytes(size)}` : '';
    return {
      id: muxed ? String(format.format_id) : `${format.format_id}+${bestAudio.format_id}`,
      label,
      sizeLabel,
      kind: 'video' as const,
      ext,
      height,
      fps,
      size,
      note,
    };
  });

  if (formats.length === 0) {
    // No per-resolution data (a live or odd extractor): let yt-dlp pick the best.
    formats.push({
      id: 'bestvideo*+bestaudio/best',
      label: 'Best available',
      sizeLabel: '',
      kind: 'video',
      ext: 'mp4',
      height: 0,
      fps: 0,
      size: 0,
      note: '',
    });
  }

  formats.push({
    id: audios.length > 0 ? 'bestaudio/best' : 'bestaudio/best',
    label: 'Audio only · MP3',
    sizeLabel: megabytes(audioSize) ? `${sizeOf(bestAudio) === 0 ? '~' : ''}${megabytes(audioSize)}` : '',
    kind: 'audio',
    ext: 'mp3',
    height: 0,
    fps: 0,
    size: audioSize,
    note: 'MP3',
  });

  return formats;
}

/** Manual tracks first, then machine-generated ones, each language once. */
export function buildSubtitles(info: any): VideoSubtitle[] {
  const out: VideoSubtitle[] = [];
  const seen = new Set<string>();
  const manual = info?.subtitles ?? {};
  const auto = info?.automatic_captions ?? {};
  for (const code of Object.keys(manual)) {
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, name: languageName(code), auto: false });
  }
  for (const code of Object.keys(auto)) {
    if (!code || seen.has(code) || code === 'live_chat') continue;
    seen.add(code);
    out.push({ code, name: languageName(code), auto: true });
  }
  return out.sort((a, b) => Number(a.auto) - Number(b.auto) || a.name.localeCompare(b.name));
}

/**
 * The FFmpeg executable yt-dlp muxes with: the configured path, the env
 * override, or the copy this repository installs. Empty when none exists, in
 * which case yt-dlp falls back to whatever is on PATH.
 */
export function resolveFfmpegPath(preferred?: string | null): string {
  const candidates = [
    preferred,
    process.env.MOBDI_FFMPEG,
    path.join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'),
  ].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    if (candidate !== 'ffmpeg' && fs.existsSync(candidate)) return candidate;
  }
  return '';
}

/** The yt-dlp executable: explicit path, env override, bundled copy, PATH. */
export function resolveYtDlp(explicit?: string | null): string {
  if (explicit && fs.existsSync(explicit)) return explicit;
  const fromEnv = process.env.MOBDI_YTDLP;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resources) {
    const bundled = path.join(resources, 'yt-dlp.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  return fromEnv || 'yt-dlp';
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

/** Runs yt-dlp to completion, collecting both streams. */
function run(args: string[], options: { timeoutMs: number; signal?: AbortSignal; binary?: string }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveYtDlp(options.binary), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error: Error | null, result?: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(result as RunResult);
    };
    const onAbort = () => {
      child.kill();
      finish(abortError());
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('The video site took too long to answer'));
    }, options.timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > 8_000_000) stdout = stdout.slice(-4_000_000);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      finish(
        error.code === 'ENOENT'
          ? new Error(
              'The video resolver (yt-dlp) is missing from this build — reinstall Mobdi, or set MOBDI_YTDLP to a yt-dlp executable',
            )
          : error,
      );
    });
    child.once('close', (code) => finish(null, { code: code ?? -1, stdout, stderr }));
    if (options.signal?.aborted) onAbort();
  });
}

/** A short, human line for a failed yt-dlp run. */
function reasonOf(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(ERROR|WARNING)/i.test(line));
  const last = lines[lines.length - 1];
  if (!last) return '';
  return last.replace(/^ERROR:\s*/i, '').replace(/^\[[^\]]+\]\s*/, '');
}

/** Reads every quality, the audio size and the subtitles of a video page. */
export async function probeVideoPage(
  url: string,
  options: { signal?: AbortSignal; timeoutMs?: number; binary?: string } = {},
): Promise<VideoProbe> {
  const target = String(url ?? '').trim();
  const parsed = new URL(target);
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links are supported');
  const result = await run(
    ['-J', '--no-playlist', '--no-warnings', '--no-progress', '--no-call-home', '--ignore-config', target],
    { timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT, signal: options.signal, binary: options.binary },
  );
  if (result.code !== 0) {
    throw new Error(reasonOf(result.stderr) || 'This page does not offer a downloadable video');
  }
  let info: any = null;
  try {
    info = JSON.parse(result.stdout.trim());
  } catch {
    throw new Error('The video resolver returned an unreadable answer');
  }
  if (!info) throw new Error('This page does not offer a downloadable video');
  // A playlist link still resolves one item; -J returns a flat playlist object.
  if (Array.isArray(info.entries) && info.entries.length > 0) info = info.entries[0];
  const formats = buildVideoFormats(info.formats ?? [], Number(info.duration ?? 0) || 0);
  const subtitles = buildSubtitles(info);
  if (formats.every((format) => format.kind === 'audio') && subtitles.length === 0) {
    throw new Error('This page does not offer a downloadable video');
  }
  return {
    url: target,
    title: String(info.title ?? info.id ?? 'video'),
    uploader: String(info.uploader ?? info.channel ?? info.creator ?? ''),
    duration: Number(info.duration ?? 0) || 0,
    thumbnail: String(info.thumbnail ?? ''),
    source: String(info.extractor_key ?? info.extractor ?? ''),
    formats,
    subtitles,
  };
}

export interface VideoDownloadOptions {
  url: string;
  /** yt-dlp selector (`137+140`, `bestaudio/best`, …). */
  formatId: string;
  kind: 'video' | 'audio';
  /** Container written to disk (`mp4`, `mkv`, `mp3`). */
  ext: string;
  /** Audio container for `kind: 'audio'` (`mp3` when omitted). */
  audioFormat?: 'mp3' | 'm4a' | 'opus';
  /** Subtitle language codes to embed (`['ar', 'en']`); empty = none. */
  subtitles?: string[];
  dir: string;
  filename: string;
  /** Per-job scratch folder: partial files live here, so the target stays clean. */
  tempDir: string;
  ffmpegPath: string;
  /** Explicit yt-dlp executable (the bundled one in release builds). */
  ytDlpPath?: string;
  signal?: AbortSignal;
  onProgress?: (downloaded: number, total?: number) => void;
  /** One row per range connection; an empty list while one stream runs. */
  onConnections?: (connections: ConnectionProgress[]) => void;
}

/** The progress line format requested from yt-dlp. */
const PROGRESS_PREFIX = 'mobdi|';
const PROGRESS_TEMPLATE = `${PROGRESS_PREFIX}%(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s`;

/**
 * Downloading like a download manager, not like a browser.
 *
 * yt-dlp fetches one fragment over one connection by default, and a site
 * throttles every connection it serves: a single stream crawls at a few
 * hundred KB/s no matter how fast the line is. Asking for many DASH/HLS
 * fragments at once, and splitting a plain HTTP file into ranged chunks, is
 * what makes the same video arrive at the speed of the connection.
 */
const PARALLEL_FRAGMENTS = 8;
/** Ranges fetched at once per rendition — one connection per "place". */
export const PARALLEL_CONNECTIONS = 8;
const HTTP_CHUNK_SIZE = '10M';

/** The ready media URLs yt-dlp would fetch for a selector (`137+140` → two). */
async function directMediaUrls(
  url: string,
  formatId: string,
  binary: string | undefined,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const result = await run(['-g', '--no-playlist', '--no-warnings', '--ignore-config', '-f', formatId, url], {
    timeoutMs: 60_000,
    signal,
    binary,
  });
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^https?:\/\//i.test(line));
}

/**
 * Downloads the chosen renditions over several parallel byte ranges each and
 * muxes them with FFmpeg. Returns the produced file; `null` when the site only
 * exposes a fragment manifest, which yt-dlp already fetches in parallel.
 */
async function downloadWithRanges(
  options: VideoDownloadOptions,
  work: string,
  ffmpeg: string,
): Promise<string | null> {
  if (options.kind !== 'video' || (options.subtitles ?? []).length > 0) return null;
  const urls = await directMediaUrls(options.url, options.formatId, options.ytDlpPath, options.signal);
  if (urls.length === 0 || urls.length > 2) return null;
  if (urls.some((item) => /\.(m3u8|mpd)(\?|$)|\/manifest/i.test(item))) return null;

  const container = options.ext === 'mkv' ? 'mkv' : 'mp4';
  const videoFile = path.join(work, 'range-video.part');
  const audioFile = urls.length > 1 ? path.join(work, 'range-audio.part') : null;
  const sizes = new Map<string, number>();
  const written = new Map<string, number>();
  let total = 0;
  const report = () => {
    const done = [...written.values()].reduce((sum, value) => sum + value, 0);
    options.onProgress?.(done, total > 0 ? total : undefined);
  };
  const onSize = (key: string, bytes: number) => {
    const previous = sizes.get(key) ?? 0;
    if (bytes === previous) return;
    sizes.set(key, bytes);
    total += bytes - previous;
    report();
  };
  const onWritten = (key: string, bytes: number) => {
    if (written.get(key) === bytes) return;
    written.set(key, bytes);
    report();
  };
  // One row per connection in the progress window: the video's sections first,
  // then the audio's. Throttled, because a chunk arrives every few milliseconds.
  const tracks = new Map<string, ConnectionProgress[]>();
  let pushedAt = 0;
  const pushConnections = () => {
    const now = Date.now();
    if (now - pushedAt < 200) return;
    pushedAt = now;
    const rows: ConnectionProgress[] = [];
    for (const key of ['video', 'audio']) {
      for (const row of tracks.get(key) ?? []) rows.push({ ...row, index: rows.length });
    }
    options.onConnections?.(rows);
  };
  // Eight connections in total: the video takes six and the audio two when the
  // choice is a video+audio pair, so the progress window lists eight ranges.
  const sectionsFor = (key: string): number => (urls.length > 1 ? (key === 'video' ? 6 : 2) : PARALLEL_CONNECTIONS);
  const fetchPart = (key: string, mediaUrl: string, target: string) =>
    downloadMediaFile(
      mediaUrl,
      target,
      {},
      options.signal,
      (bytes) => onWritten(key, bytes),
      (bytes) => onSize(key, bytes),
      {
        connections: sectionsFor(key),
        sections: sectionsFor(key),
        onConnections: (rows) => {
          tracks.set(key, rows);
          pushConnections();
        },
      },
    );

  await Promise.all([
    fetchPart('video', urls[0], videoFile),
    ...(audioFile && urls[1] ? [fetchPart('audio', urls[1], audioFile)] : []),
  ]);
  // A last, unthrottled report: the sections are complete before FFmpeg starts.
  pushedAt = 0;
  pushConnections();

  const out = path.join(work, `media.${container}`);
  await fsp.rm(out, { force: true }).catch(() => {});
  await runFfmpeg(ffmpeg, ffmpegArgs(videoFile, audioFile, out, container, ''), options.signal);
  return out;
}

/**
 * Downloads a resolution (or the audio) into `dir/filename`, embedding the
 * chosen subtitles and muxing with FFmpeg. Returns the written path and size.
 */
/** A two-letter code as the three-letter tag FFmpeg stores in the file. */
const ISO3: Record<string, string> = {
  ar: 'ara', en: 'eng', fr: 'fra', es: 'spa', de: 'deu', it: 'ita', pt: 'por', ru: 'rus',
  tr: 'tur', hi: 'hin', ur: 'urd', fa: 'fas', id: 'ind', ms: 'msa', ja: 'jpn', ko: 'kor',
  zh: 'zho', nl: 'nld', pl: 'pol', sv: 'swe', uk: 'ukr', he: 'heb', th: 'tha', vi: 'vie',
  el: 'ell', ro: 'ron', hu: 'hun', cs: 'ces',
};

export function isoLanguage(code: string): string {
  const base = String(code ?? '').split('-')[0].toLowerCase();
  return ISO3[base] ?? (base.length === 3 ? base : 'und');
}

/** True when the file already carries at least one subtitle stream. */
export async function hasSubtitleStream(ffmpeg: string, file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-i', file], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    child.once('error', () => resolve(false));
    child.once('close', () => resolve(/Stream #\d+:\d+.*: Subtitle:/i.test(stderr)));
  });
}

/**
 * Fetches one caption track on its own, so a track the site throttles mid-run
 * (429) is asked for again instead of costing the video all of its subtitles.
 * Returns the written `.srt`; throws the site's own reason when it refuses.
 */
async function fetchSubtitleTrack(
  lang: string,
  options: VideoDownloadOptions,
  work: string,
): Promise<string> {
  const dir = path.join(work, `sub-${lang.replace(/[^a-z0-9_-]/gi, '_')}`);
  const ffmpeg = resolveFfmpegPath(options.ffmpegPath);
  let reason = '';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(dir, { recursive: true });
    const args = [
      '--no-playlist', '--no-warnings', '--ignore-config', '--skip-download',
      '--write-subs', '--write-auto-subs', '--sub-langs', lang,
      '--sub-format', 'srt/vtt/best', '--retries', '5', '--no-mtime',
      '-P', `temp:${dir}`, '-o', 'subtitle.%(ext)s',
    ];
    if (ffmpeg) args.push('--convert-subs', 'srt', '--ffmpeg-location', ffmpeg);
    args.push(options.url);
    const result = await run(args, { timeoutMs: 120_000, signal: options.signal, binary: options.ytDlpPath });
    const files = (await fsp.readdir(dir).catch(() => [] as string[])).filter((name) =>
      /^subtitle.*\.(srt|vtt)$/i.test(name),
    );
    if (result.code === 0 && files.length > 0) {
      files.sort((a, b) => Number(!/\.srt$/i.test(a)) - Number(!/\.srt$/i.test(b)));
      return path.join(dir, files[0]);
    }
    reason = reasonOf(result.stderr) || 'this page has no subtitle track in that language';
    // Only a throttled or dropped connection is worth asking again.
    if (!/429|too many requests|timed? ?out|econnreset|temporar/i.test(reason)) throw new Error(reason);
    if (options.signal?.aborted) throw abortError();
    if (attempt < 3) await new Promise((done) => setTimeout(done, attempt * 2000));
  }
  throw new Error(reason || 'this page refused its subtitle track');
}

/** Muxes the fetched caption tracks into the finished media, in place. */
export async function muxSubtitleTracks(
  file: string,
  tracks: { lang: string; file: string }[],
  container: 'mp4' | 'mkv',
  ffmpeg: string,
  signal?: AbortSignal,
): Promise<string> {
  const out = path.join(path.dirname(file), `muxed.${container}`);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', file];
  for (const track of tracks) args.push('-i', track.file);
  args.push('-map', '0');
  tracks.forEach((_, index) => args.push('-map', String(index + 1)));
  args.push('-c', 'copy', '-c:s', container === 'mkv' ? 'srt' : 'mov_text');
  tracks.forEach((track, index) => args.push(`-metadata:s:s:${index}`, `language=${isoLanguage(track.lang)}`));
  args.push('-f', container === 'mkv' ? 'matroska' : 'mp4', out);
  try {
    await runFfmpeg(ffmpeg, args, signal);
  } catch (error) {
    console.warn('[mobdi video] the subtitles could not be muxed into the file:', error);
    await fsp.rm(out, { force: true }).catch(() => {});
    return file;
  }
  await fsp.rm(file, { force: true }).catch(() => {});
  return out;
}

/**
 * Downloads a resolution (or the audio) into `dir/filename`, embedding the
 * chosen subtitles and muxing with FFmpeg. Returns the written path and size.
 */
export async function downloadVideoPage(options: VideoDownloadOptions): Promise<{ savePath: string; size: number }> {
  const signal = options.signal;
  if (signal?.aborted) throw abortError();
  const work = options.tempDir;
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  await fsp.mkdir(work, { recursive: true });
  if (!fs.existsSync(options.dir)) await fsp.mkdir(options.dir, { recursive: true });

  const ffmpeg = resolveFfmpegPath(options.ffmpegPath);
  // A plain https rendition is one throttled connection unless the app fetches
  // it itself, so it is downloaded over eight ranges here; anything yt-dlp
  // fetches better on its own (fragments, subtitles, audio conversion) falls
  // back to the yt-dlp run below.
  let fetched: string | null = null;
  if (ffmpeg) {
    try {
      fetched = await downloadWithRanges(options, work, ffmpeg);
    } catch (error) {
      if (signal?.aborted) throw abortError();
      console.warn('[mobdi video] the parallel download failed, letting yt-dlp fetch it:', error);
      await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
      await fsp.mkdir(work, { recursive: true }).catch(() => {});
    }
  }

  const stem = 'media';
  const subtitles = (options.subtitles ?? []).filter(Boolean);
  const baseArgs = [
    '--no-playlist',
    '--no-warnings',
    '--ignore-config',
    '--newline',
    '--no-mtime',
    '--no-call-home',
    '--retries',
    '10',
    '--fragment-retries',
    '10',
    '--concurrent-fragments',
    String(PARALLEL_FRAGMENTS),
    '--progress-template',
    `download:${PROGRESS_TEMPLATE}`,
    '-o',
    path.join(work, `${stem}.%(ext)s`),
    '-P',
    `temp:${work}`,
    '-f',
    options.formatId,
  ];
  if (ffmpeg) baseArgs.push('--ffmpeg-location', ffmpeg);

  /**
   * `withSubtitles` is false for the retry a refused caption track triggers;
   * `chunked` is false when the site refuses ranged requests.
   */
  const buildArgs = (chunked: boolean): string[] => {
    const args = [...baseArgs];
    if (chunked) args.push('--http-chunk-size', HTTP_CHUNK_SIZE);
    if (options.kind === 'audio') {
      args.push('-x', '--audio-format', options.audioFormat ?? 'mp3', '--audio-quality', '0', '--embed-metadata');
    } else {
      const container = options.ext === 'mkv' ? 'mkv' : 'mp4';
      args.push('--merge-output-format', container, '--embed-metadata', '--remux-video', container);
    }
    args.push(options.url);
    return args;
  };

  const tracked = new Map<string, { downloaded: number; total: number }>();
  let stderr = '';
  let lastActivity = Date.now();

  const execute = (args: string[]): Promise<void> =>
    new Promise<void>((resolve, reject) => {
    stderr = '';
    tracked.clear();
    const child = spawn(resolveYtDlp(options.ytDlpPath), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let settled = false;
    let buffer = '';
    const report = () => {
      let downloaded = 0;
      let total = 0;
      for (const entry of tracked.values()) {
        downloaded += entry.downloaded;
        total += entry.total;
      }
      options.onProgress?.(downloaded, total > 0 ? total : undefined);
    };
    const onLine = (line: string) => {
      if (!line.startsWith(PROGRESS_PREFIX)) return;
      const [, formatId, done, size, estimate] = line.trim().split('|');
      const index = formatId || 'default';
      const downloadedBytes = Number(done);
      if (!Number.isFinite(downloadedBytes)) return;
      const totalBytes = Number(size) || Number(estimate) || 0;
      tracked.set(index, { downloaded: downloadedBytes, total: totalBytes });
      lastActivity = Date.now();
      report();
    };
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearInterval(idle);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => {
      child.kill();
      finish(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    // A silent child is a stuck child: kill it instead of hanging the queue.
    const idle = setInterval(() => {
      if (Date.now() - lastActivity > DOWNLOAD_IDLE_TIMEOUT) {
        child.kill();
        finish(new Error('The download stopped receiving data from the site'));
      }
    }, 5000);
    idle.unref?.();
    const killTimer = setTimeout(() => {
      child.kill();
      finish(new Error('The video download took too long'));
    }, 6 * 60 * 60 * 1000);
    killTimer.unref?.();

    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) onLine(line);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
      lastActivity = Date.now();
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      finish(
        error.code === 'ENOENT'
          ? new Error('The video resolver (yt-dlp) is missing from this build — reinstall Mobdi')
          : error,
      );
    });
    child.once('close', (code) => {
      if (code === 0) finish(null);
      else finish(new Error(reasonOf(stderr) || `The video site ended the download unexpectedly (exit ${code})`));
    });
    if (signal?.aborted) onAbort();
  });

  /** A site without ranged requests fails the very first chunk; fall back once. */
  const attempt = async (): Promise<void> => {
    try {
      await execute(buildArgs(true));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/chunk|range|416|did not get any data blocks/i.test(`${message} ${stderr}`)) throw error;
      console.warn('[mobdi video] the site refused a ranged download, retrying on one connection:', message);
      await execute(buildArgs(false));
    }
  };

  if (!fetched) {
    await attempt();
  }

  let produced: string;
  if (fetched) {
    produced = fetched;
  } else {
    // yt-dlp names the merged output with the real extension; find it.
    const entries = (await fsp.readdir(work).catch(() => [] as string[])).filter(
      (name) => name.startsWith(`${stem}.`) && !name.endsWith('.part') && !/\.(srt|vtt|ass|json|txt)$/i.test(name),
    );
    if (entries.length === 0) throw new Error('The download finished without producing a file');
    produced = path.join(work, entries[0]);
    let biggest = 0;
    for (const name of entries) {
      const stat = await fsp.stat(path.join(work, name)).catch(() => null);
      if (stat && stat.size > biggest) {
        biggest = stat.size;
        produced = path.join(work, name);
      }
    }
  }

  const target = path.join(options.dir, options.filename);
  const targetDir = path.dirname(target);
  if (!fs.existsSync(targetDir)) await fsp.mkdir(targetDir, { recursive: true });
  await fsp.rm(target, { force: true }).catch(() => {});
  // Same volume (the scratch folder sits under the app's temp root), but fall
  // back to a copy when the target lives on another drive.
  try {
    await fsp.rename(produced, target);
  } catch {
    await fsp.copyFile(produced, target);
  }
  const stat = await fsp.stat(target);

  // Subtitles are delivered as their own .srt next to the video, with exactly
  // the video's base name (one language: video.srt; several: video.<lang>.srt).
  // The video itself is never muxed or renamed.
  const subtitleLangs = options.kind === 'audio' ? [] : subtitles.slice(0, 4);
  if (subtitleLangs.length > 0) {
    const stem = options.filename.replace(/\.[^.]+$/, '');
    for (const lang of subtitleLangs) {
      try {
        const source = await fetchSubtitleTrack(lang, options, work);
        const clean = (lang.split('.')[0] || 'sub').replace(/[^a-z0-9-]/gi, '_');
        const subName = subtitleLangs.length === 1 ? `${stem}.srt` : `${stem}.${clean}.srt`;
        await fsp.copyFile(source, path.join(options.dir, subName));
      } catch (error) {
        console.warn(
          `[mobdi video] the ${lang} subtitle track was not offered:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }

  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  return { savePath: target, size: stat.size };
}

export interface SubtitleDownloadOptions {
  url: string;
  /** yt-dlp language code (`ar`, `en`, `ar.*`, …). */
  lang: string;
  dir: string;
  /** Final file name, e.g. `video.ar.srt`. */
  filename: string;
  tempDir: string;
  ytDlpPath?: string;
  ffmpegPath?: string;
  signal?: AbortSignal;
}

/**
 * Saves one caption track of a video page as an `.srt` beside the downloads —
 * the subtitle rows of the browser button. yt-dlp writes the track (manual or
 * auto-generated) and FFmpeg converts it to a universal SubRip file.
 */
export async function downloadVideoSubtitles(
  options: SubtitleDownloadOptions,
): Promise<{ savePath: string; size: number }> {
  const lang = String(options.lang ?? '').trim();
  if (!lang) throw new Error('Choose a subtitle language first');
  const work = options.tempDir;
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  await fsp.mkdir(work, { recursive: true });
  if (!fs.existsSync(options.dir)) await fsp.mkdir(options.dir, { recursive: true });

  const ffmpeg = resolveFfmpegPath(options.ffmpegPath);
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--ignore-config',
    '--skip-download',
    '--write-subs',
    '--write-auto-subs',
    '--sub-langs',
    lang,
    '--sub-format',
    'srt/vtt/best',
    '--retries',
    '10',
    '--no-mtime',
    '-P',
    `temp:${work}`,
    '-o',
    path.join(work, 'subtitle.%(ext)s'),
  ];
  if (ffmpeg) args.push('--convert-subs', 'srt', '--ffmpeg-location', ffmpeg);
  args.push(options.url);

  const result = await run(args, { timeoutMs: 120_000, signal: options.signal, binary: options.ytDlpPath });
  if (result.code !== 0) {
    throw new Error(reasonOf(result.stderr) || 'This page has no subtitle track in that language');
  }

  const files = (await fsp.readdir(work).catch(() => [] as string[])).filter((name) =>
    /^subtitle.*\.(srt|vtt)$/i.test(name),
  );
  if (files.length === 0) throw new Error('This page has no subtitle track in that language');
  const base = lang.split('-')[0].toLowerCase();
  const rank = (name: string): number => (/\.srt$/i.test(name) ? 0 : 10) + (name.toLowerCase().includes(base) ? 0 : 1);
  files.sort((a, b) => rank(a) - rank(b));

  const source = path.join(work, files[0]);
  const target = path.join(options.dir, options.filename);
  await fsp.rm(target, { force: true }).catch(() => {});
  try {
    await fsp.rename(source, target);
  } catch {
    await fsp.copyFile(source, target);
  }
  const stat = await fsp.stat(target);
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  return { savePath: target, size: stat.size };
}
