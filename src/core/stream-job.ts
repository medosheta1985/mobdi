import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { DEFAULT_HEADERS, HttpStatusError, MediaStallError } from './http';
import { mediaFetch } from './media-fetch';
import { discardFile, publishFile, stagedPathFor } from './output';
import {
  manifestToProbe,
  parseDash,
  parseHls,
  streamKindOf,
  type StreamProbe,
  type StreamVariant,
} from './streams';

const SEGMENT_CONCURRENCY = 6;
const MAX_SEGMENTS = 20000;

/** Idle time after which a media connection is treated as stalled and retried. */
const STALL_TIMEOUT = 30_000;
/** Range width used by the one-connection fallback (~2 MiB). */
const MEDIA_CHUNK = 2 * 1024 * 1024;
/** Range width handed to one parallel worker. */
const PARALLEL_CHUNK = 4 * 1024 * 1024;
/** Workers used for one media file when the host supports parallel ranges. */
const PARALLEL_CONNECTIONS = 4;
/** Files smaller than this are fetched sequentially; parallelism buys nothing. */
const MIN_PARALLEL_SIZE = 8 * 1024 * 1024;
const MAX_ATTEMPTS = 4;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

/** Session headers + Range, exactly as the browser captured them. */
function mediaHeaders(headers: Record<string, string>, range?: string): Record<string, string> {
  const merged: Record<string, string> = { ...DEFAULT_HEADERS, ...headers };
  if (range) merged.Range = range;
  return merged;
}

function writeChunk(stream: fs.WriteStream, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
}

function closeStream(stream: fs.WriteStream): Promise<void> {
  return new Promise((resolve) => stream.end(resolve));
}

/**
 * Aborts one request when the server stops sending bytes. The timer is re-armed
 * for every chunk, so a slow-but-moving connection is never cut off while a
 * silent one is retried instead of hanging the whole download.
 */
class StallGuard {
  private timer: NodeJS.Timeout | null = null;
  private fired = false;
  private readonly external?: AbortSignal;
  private readonly onExternal = () => this.ctrl.abort();

  constructor(
    private readonly ctrl: AbortController,
    private readonly timeoutMs: number,
    external?: AbortSignal,
  ) {
    this.external = external;
    external?.addEventListener('abort', this.onExternal, { once: true });
    this.arm();
  }

  arm(): void {
    if (this.fired) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.fired = true;
      this.ctrl.abort();
    }, this.timeoutMs);
    this.timer.unref?.();
  }

  get stalled(): boolean {
    return this.fired;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.external?.removeEventListener('abort', this.onExternal);
  }
}

/**
 * Streams a response body into `file` (append mode), calling `onChunk` for every
 * accepted byte. `limit` caps the body (a bounded range); -1 reads it all.
 */
async function readBodyToFile(
  response: Response,
  file: string,
  guard: StallGuard,
  signal: AbortSignal,
  limit: number,
  onChunk: (chunk: Buffer) => void,
): Promise<number> {
  const body = response.body;
  if (!body) throw new Error('Empty media body');
  const reader = body.getReader();
  const out = fs.createWriteStream(file, { flags: 'a' });
  let received = 0;
  try {
    for (;;) {
      if (signal.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      guard.arm();
      let chunk = Buffer.from(value);
      if (limit >= 0) {
        const room = limit - received;
        if (room <= 0) break;
        if (chunk.length > room) chunk = chunk.subarray(0, room);
      }
      await writeChunk(out, chunk);
      received += chunk.length;
      onChunk(chunk);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
    await closeStream(out);
  }
  return received;
}

async function fetchText(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<string> {
  const response = await mediaFetch(url, { headers: { ...DEFAULT_HEADERS, ...headers }, redirect: 'follow', signal });
  if (!response.ok) throw new Error(`Manifest request failed with HTTP ${response.status}`);
  return response.text();
}

/** Fetches and parses a manifest into the variants shown in the UI. */
export async function probeStream(
  url: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<StreamProbe> {
  const kind = streamKindOf(url);
  if (!kind) throw new Error('Only .m3u8 and .mpd stream manifests are supported');
  const text = await fetchText(url, headers, signal);
  if (kind === 'hls') return manifestToProbe('hls', url, parseHls(text, url));
  return manifestToProbe('dash', url, parseDash(text, url));
}

export interface ResolvedStream {
  video: StreamVariant;
  audio: StreamVariant | null;
  live: boolean;
}

/** Picks the highest-quality video and its matching audio rendition. */
export function selectVariants(probe: StreamProbe, preferences: { quality?: string; audioLabel?: string } = {}): ResolvedStream {
  const videos = probe.variants.filter((variant) => variant.kind === 'video');
  const audios = probe.variants.filter((variant) => variant.kind === 'audio');
  if (videos.length === 0) throw new Error('The manifest lists no video streams');

  const score = (variant: StreamVariant): number => variant.height * 100000 + variant.bandwidth;
  const sorted = [...videos].sort((a, b) => score(b) - score(a));
  const wanted = preferences.quality?.trim();
  const video =
    (wanted &&
      sorted.find(
        (variant) =>
          variant.id === wanted ||
          variant.label === wanted ||
          (wanted && variant.url === wanted) ||
          variant.height === Number(wanted),
      )) ||
    sorted[0];

  let audio: StreamVariant | null = null;
  if (audios.length > 0) {
    const matching = video.group ? audios.filter((variant) => variant.group === video.group) : audios;
    const pool = matching.length > 0 ? matching : audios;
    audio = preferences.audioLabel ? pool.find((variant) => variant.label === preferences.audioLabel) ?? pool[0] : [...pool].sort((a, b) => b.bandwidth - a.bandwidth)[0];
  }
  return { video, audio, live: probe.live };
}

/** Resolves a chosen HLS variant into concrete media segments. */
async function resolveHlsVariant(
  variant: StreamVariant,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<StreamVariant> {
  if (variant.segments && variant.segments.length > 0) return variant;
  const text = await fetchText(variant.url, headers, signal);
  const playlist = parseHls(text, variant.url);
  if (playlist.encrypted) throw new Error('Encrypted HLS streams (DRM / AES-128 keys) are not supported');
  if (playlist.master) {
    // The variant pointed at another master: take its best matching media playlist.
    const nested = selectVariants(manifestToProbe('hls', variant.url, playlist));
    return resolveHlsVariant(nested.video, headers, signal);
  }
  return { ...variant, segments: playlist.segments, init: playlist.init ?? variant.init };
}

async function downloadSegment(
  url: string,
  file: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  onBytes: (bytes: number) => void,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) throw abortError();
    const ctrl = new AbortController();
    const guard = new StallGuard(ctrl, STALL_TIMEOUT, signal);
    try {
      const response = await mediaFetch(url, { headers: mediaHeaders(headers), redirect: 'follow', signal: ctrl.signal });
      if (!response.ok) throw new Error(`Segment HTTP ${response.status}`);
      await fsp.rm(file, { force: true });
      await readBodyToFile(response, file, guard, ctrl.signal, -1, (chunk) => onBytes(chunk.length));
      guard.dispose();
      return;
    } catch (error) {
      guard.dispose();
      lastError = error;
      if (signal?.aborted) throw abortError();
      if (attempt === MAX_ATTEMPTS - 1) break;
      await sleep(400 * 2 ** attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Segment download failed');
}

async function downloadPlaylist(
  variant: StreamVariant,
  dir: string,
  prefix: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  onBytes: (bytes: number) => void,
): Promise<string> {
  const segments = (variant.segments ?? []).slice(0, MAX_SEGMENTS);
  if (segments.length === 0) throw new Error('The media playlist contains no segments');
  await fsp.mkdir(dir, { recursive: true });
  const files: string[] = [];
  if (variant.init) {
    const initFile = path.join(dir, `${prefix}-init.part`);
    await downloadSegment(variant.init, initFile, headers, signal, onBytes);
    files.push(initFile);
  }
  let cursor = 0;
  const names = segments.map((_, index) => path.join(dir, `${prefix}-${String(index).padStart(5, '0')}.part`));
  const workers = Array.from({ length: Math.min(SEGMENT_CONCURRENCY, segments.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= segments.length) return;
      await downloadSegment(segments[index], names[index], headers, signal, onBytes);
    }
  });
  await Promise.all(workers);
  files.push(...names);
  const joined = path.join(dir, `${prefix}.bin`);
  const out = fs.createWriteStream(joined);
  try {
    for (const file of files) {
      await new Promise<void>((resolve, reject) => {
        const stream = fs.createReadStream(file);
        stream.once('error', reject);
        stream.once('end', resolve);
        stream.pipe(out, { end: false });
      });
    }
  } finally {
    await new Promise<void>((resolve) => out.end(resolve));
  }
  await Promise.all(files.map((file) => fsp.rm(file, { force: true }).catch(() => {})));
  return joined;
}

export function ffmpegArgs(videoFile: string, audioFile: string | null, output: string, format: 'mp4' | 'mkv', audioCodec: string): string[] {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoFile];
  if (audioFile) args.push('-i', audioFile);
  args.push('-c', 'copy');
  if (audioFile) {
    args.push('-map', '0:v:0?', '-map', '1:a:0?');
    if (/^mp4a|^aac/i.test(audioCodec)) args.push('-bsf:a', 'aac_adtstoasc');
  }
  if (format === 'mp4') args.push('-movflags', '+faststart');
  // The output is written to a staging file whose name has no media extension.
  args.push('-f', format === 'mp4' ? 'mp4' : 'matroska');
  args.push(output);
  return args;
}

export function runFfmpeg(ffmpegPath: string, args: string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.once('error', (error) => {
      signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.once('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) reject(abortError());
      else if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}: ${stderr.trim().split('\n').slice(-2).join(' ')}`));
    });
  });
}

export interface DirectJobOptions {
  /** Ready media URL (video, or the whole file when there is no audio URL). */
  videoUrl: string;
  /** Separate audio rendition muxed into the video file. */
  audioUrl?: string;
  headers?: Record<string, string>;
  dir: string;
  filename: string;
  format: 'mp4' | 'mkv';
  tempDir: string;
  ffmpegPath: string;
  signal?: AbortSignal;
  /** `total` is reported once the servers answered with their sizes. */
  onProgress?: (downloaded: number, total?: number) => void;
  /** Test seam: replace the bundled FFmpeg invocation. */
  mux?: (args: string[], signal?: AbortSignal) => Promise<void>;
  /** Idle time before a media connection is retried (tests use a short value). */
  stallTimeoutMs?: number;
}

export interface MediaFileOptions {
  /** Parallel range workers; 1 forces the sequential chunked reader. */
  connections?: number;
  /** Idle time before a connection is aborted and retried. */
  stallTimeoutMs?: number;
  /**
   * Split the file into this many equal ranges, one per worker, instead of
   * handing out 4 MiB chunks from a queue: every connection then owns a fixed
   * slice, which is what the progress window lists one row per connection.
   */
  sections?: number;
  /** Live byte count of every range worker; an empty list = one connection. */
  onConnections?: (connections: ConnectionProgress[]) => void;
}

/** Progress of one range worker, as the progress window lists it. */
export interface ConnectionProgress {
  index: number;
  start: number;
  end: number;
  downloaded: number;
}

interface MediaPart {
  index: number;
  start: number;
  end: number;
  downloaded: number;
  file: string;
}

function planMediaParts(size: number, chunk = PARALLEL_CHUNK): MediaPart[] {
  const parts: MediaPart[] = [];
  for (let start = 0, index = 0; start < size; start += chunk, index += 1) {
    parts.push({ index, start, end: Math.min(size - 1, start + chunk - 1), downloaded: 0, file: '' });
  }
  return parts;
}

function partLength(part: MediaPart): number {
  return part.end - part.start + 1;
}

/** Bytes already on disk as one uninterrupted prefix of the file. */
function contiguousPrefix(parts: MediaPart[]): number {
  let prefix = 0;
  for (const part of parts) {
    const length = partLength(part);
    if (part.downloaded >= length) {
      prefix += length;
    } else {
      prefix += part.downloaded;
      break;
    }
  }
  return prefix;
}

/** Concatenates the first `limit` bytes of the part files into `file`. */
async function mergeParts(file: string, parts: MediaPart[], limit: number): Promise<void> {
  const out = fs.createWriteStream(file);
  let remaining = limit;
  try {
    for (const part of parts) {
      if (remaining <= 0) break;
      const take = Math.min(partLength(part), remaining);
      if (take <= 0) continue;
      await new Promise<void>((resolve, reject) => {
        const stream = fs.createReadStream(part.file, { start: 0, end: take - 1 });
        stream.once('error', reject);
        stream.once('end', resolve);
        stream.pipe(out, { end: false });
      });
      remaining -= take;
    }
  } finally {
    await closeStream(out);
  }
}

async function removeParts(parts: MediaPart[]): Promise<void> {
  await Promise.all(parts.map((part) => fsp.rm(part.file, { force: true }).catch(() => {})));
}

/** Reads the file size and whether the host honours Range, without downloading it. */
async function probeMediaSize(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<{ size: number; range: boolean }> {
  const ctrl = new AbortController();
  const guard = new StallGuard(ctrl, STALL_TIMEOUT, signal);
  try {
    const response = await mediaFetch(url, {
      headers: mediaHeaders(headers, 'bytes=0-0'),
      redirect: 'follow',
      signal: ctrl.signal,
    });
    let size = 0;
    let range = false;
    if (response.status === 206 || response.status === 416) {
      const match = /\/(\d+)\s*$/.exec(response.headers.get('content-range') ?? '');
      if (match) {
        size = Number(match[1]);
        range = size > 0;
      }
    } else if (response.ok) {
      const length = Number(response.headers.get('content-length') ?? 0);
      if (Number.isFinite(length) && length > 0) size = length;
    }
    await response.body?.cancel?.().catch(() => {});
    return { size, range };
  } catch {
    return { size: 0, range: false };
  } finally {
    guard.dispose();
  }
}

/**
 * Fetches one media file over several parallel Range connections. Every worker
 * replays the same captured browser headers; if the host refuses parallel
 * ranges, stalls, or ignores Range, the caller resumes sequentially from the
 * contiguous bytes already on disk.
 */
async function downloadParallel(
  url: string,
  file: string,
  size: number,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  onWritten: (bytes: number) => void,
  connections: number,
  stallTimeoutMs: number,
  chunkSize = PARALLEL_CHUNK,
  onConnections?: (rows: ConnectionProgress[]) => void,
): Promise<{ ok: boolean; parts: MediaPart[] }> {
  const parts = planMediaParts(size, chunkSize).map((part) => ({ ...part, file: `${file}.part-${part.index}` }));
  await removeParts(parts);
  const emitConnections = () =>
    onConnections?.(
      parts.map((part) => ({
        index: part.index,
        start: part.start,
        end: part.end,
        downloaded: part.downloaded,
      })),
    );
  emitConnections();

  let cursor = 0;
  let failed = false;
  const controllers = new Set<AbortController>();
  const totalWritten = () => parts.reduce((sum, part) => sum + part.downloaded, 0);
  const nextPart = (): MediaPart | null => {
    while (cursor < parts.length) {
      const part = parts[cursor];
      cursor += 1;
      if (part.downloaded < partLength(part)) return part;
    }
    return null;
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      if (failed || signal?.aborted) return;
      const part = nextPart();
      if (!part) return;
      const ctrl = new AbortController();
      controllers.add(ctrl);
      const onExternal = () => ctrl.abort();
      signal?.addEventListener('abort', onExternal, { once: true });
      const guard = new StallGuard(ctrl, stallTimeoutMs, signal);
      try {
        const length = partLength(part);
        while (part.downloaded < length) {
          if (failed || signal?.aborted) return;
          const start = part.start + part.downloaded;
          guard.arm();
          const response = await mediaFetch(url, {
            headers: mediaHeaders(headers, `bytes=${start}-${part.end}`),
            redirect: 'follow',
            signal: ctrl.signal,
          });
          if (!response.ok) {
            const status = response.status;
            await response.body?.cancel?.().catch(() => {});
            throw new Error(`Media range answered HTTP ${status}`);
          }
          if (response.status !== 206) {
            await response.body?.cancel?.().catch(() => {});
            throw new Error('Server ignored the media range');
          }
          const contentRange = /^bytes (\d+)-/i.exec(response.headers.get('content-range') ?? '');
          if (contentRange && Number(contentRange[1]) !== start) {
            await response.body?.cancel?.().catch(() => {});
            throw new Error('Server returned an unexpected byte range');
          }
          await readBodyToFile(response, part.file, guard, ctrl.signal, length - part.downloaded, (chunk) => {
            part.downloaded += chunk.length;
            onWritten(totalWritten());
            emitConnections();
          });
          if (part.downloaded < length) {
            if (signal?.aborted) throw abortError();
            if (guard.stalled) throw new Error('Media connection stalled');
            await sleep(300);
          }
        }
      } catch {
        failed = true;
        controllers.forEach((item) => item.abort());
        return;
      } finally {
        guard.dispose();
        signal?.removeEventListener('abort', onExternal);
        controllers.delete(ctrl);
      }
    }
  };

  const count = Math.max(1, Math.min(connections, parts.length));
  await Promise.all(Array.from({ length: count }, worker));
  if (signal?.aborted) throw abortError();
  return { ok: !failed, parts };
}

/**
 * One media URL copied into a file over bounded, resumable range requests.
 *
 * A host that serves parallel ranges is split into independent workers; a host
 * that refuses them (a signed googlevideo link, for example) falls back to the
 * one-connection chunked reader and continues from the bytes already fetched.
 * Both paths replay the exact session headers and re-sign an expired URL.
 */
async function downloadSequential(
  url: string,
  file: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  initialWritten: number,
  onWritten: (bytes: number) => void,
  onSize: ((bytes: number) => void) | undefined,
  stallTimeoutMs: number,
  knownSize: number,
): Promise<void> {
  let written = initialWritten;
  let total = knownSize;
  let failures = 0;
  if (written === 0) await fsp.rm(file, { force: true });

  for (let guardLoop = 0; guardLoop < 100_000; guardLoop += 1) {
    if (signal?.aborted) throw abortError();
    const ctrl = new AbortController();
    const guard = new StallGuard(ctrl, stallTimeoutMs, signal);
    let response: Response;
    try {
      response = await mediaFetch(url, {
        headers: mediaHeaders(headers, `bytes=${written}-${written + MEDIA_CHUNK - 1}`),
        redirect: 'follow',
        signal: ctrl.signal,
      });
    } catch (error) {
      guard.dispose();
      if (signal?.aborted) throw abortError();
      failures += 1;
      if (failures > 5) throw error;
      await sleep(500 * failures);
      continue;
    }

    if (response.status === 416) {
      guard.dispose();
      await response.body?.cancel?.().catch(() => {});
      return;
    }

    if (!response.ok) {
      const status = response.status;
      const statusText = response.statusText;
      guard.dispose();
      await response.body?.cancel?.().catch(() => {});
      throw new HttpStatusError(status, statusText);
    }

    // A server that ignores Range sends the whole file from byte zero.
    if (response.status === 200 && written > 0) {
      guard.dispose();
      await response.body?.cancel?.().catch(() => {});
      written = 0;
      onWritten(0);
      await fsp.rm(file, { force: true });
      continue;
    }

    // A 206 must start exactly where this chunk should continue; appending a
    // different range would silently corrupt the file.
    if (response.status === 206) {
      const contentRange = /^bytes (\d+)-/i.exec(response.headers.get('content-range') ?? '');
      const rangeStart = contentRange ? Number(contentRange[1]) : written;
      if (rangeStart !== written) {
        guard.dispose();
        await response.body?.cancel?.().catch(() => {});
        if (rangeStart === 0 && written > 0) {
          written = 0;
          onWritten(0);
          await fsp.rm(file, { force: true });
          continue;
        }
        throw new Error('Server returned an unexpected byte range');
      }
    }

    const range = response.headers.get('content-range') ?? '';
    const rangeTotal = /\/(\d+)\s*$/.exec(range);
    const discovered = rangeTotal ? Number(rangeTotal[1]) : Number(response.headers.get('content-length') ?? 0);
    if (Number.isFinite(discovered) && discovered > 0 && discovered !== total) {
      total = discovered;
      onSize?.(discovered);
    }

    // A 200 carries the whole file, so nothing may be truncated; a 206 is
    // bounded by the requested chunk.
    const limit = response.status === 200 ? -1 : MEDIA_CHUNK;
    let received = 0;
    try {
      received = await readBodyToFile(response, file, guard, ctrl.signal, limit, (chunk) => {
        written += chunk.length;
        onWritten(written);
      });
    } catch (error) {
      guard.dispose();
      if (signal?.aborted) throw abortError();
      failures += 1;
      if (failures > 5) {
        throw guard.stalled ? new MediaStallError() : error;
      }
      await sleep(500 * failures);
      continue;
    }
    guard.dispose();

    if (received === 0) {
      failures += 1;
      if (failures > 5) throw new Error('Media response ended without data');
      await sleep(500 * failures);
      continue;
    }
    // A 200 carried the whole file: there is nothing left to range-request.
    if (response.status === 200) return;
    if (total > 0 && written >= total) return;
    failures = 0;
  }

  throw new Error('Media download did not finish');
}

/**
 * Downloads one media URL into `file`, choosing parallel ranges when the host
 * supports them and a resumable single-connection reader otherwise.
 */
export async function downloadMediaFile(
  url: string,
  file: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  onWritten: (bytes: number) => void,
  onSize?: (bytes: number) => void,
  options: MediaFileOptions = {},
): Promise<void> {
  const connections = Math.max(1, options.connections ?? PARALLEL_CONNECTIONS);
  // Equal sections when the caller asks for them: one fixed range per worker.
  const sections = Math.max(0, Math.round(options.sections ?? 0));
  const stallTimeoutMs = options.stallTimeoutMs ?? STALL_TIMEOUT;
  await fsp.rm(file, { force: true });
  onWritten(0);

  let written = 0;
  let known = 0;
  if (connections > 1) {
    const probe = await probeMediaSize(url, headers, signal);
    if (probe.size > 0) {
      known = probe.size;
      onSize?.(known);
    }
    if (probe.range && probe.size >= MIN_PARALLEL_SIZE) {
      const chunkSize = sections > 1 ? Math.ceil(probe.size / Math.min(sections, connections)) : PARALLEL_CHUNK;
      const parallel = await downloadParallel(
        url,
        file,
        probe.size,
        headers,
        signal,
        onWritten,
        connections,
        stallTimeoutMs,
        chunkSize,
        options.onConnections,
      );
      if (parallel.ok) {
        await mergeParts(file, parallel.parts, probe.size);
        await removeParts(parallel.parts);
        onWritten(probe.size);
        return;
      }
      // Keep the uninterrupted prefix the workers already fetched, then finish
      // the rest on one connection instead of starting over.
      const prefix = contiguousPrefix(parallel.parts);
      await mergeParts(file, parallel.parts, prefix);
      await removeParts(parallel.parts);
      written = prefix;
      onWritten(written);
      // One connection is left doing the rest: drop the per-connection rows so
      // the window shows the single stream that is actually running.
      options.onConnections?.([]);
    }
  }

  await downloadSequential(url, file, headers, signal, written, onWritten, onSize, stallTimeoutMs, known);
}

/**
 * Downloads a ready media URL (and an optional separate audio URL) and muxes
 * them with FFmpeg — how a YouTube video-only quality becomes one file.
 */
export async function downloadDirect(options: DirectJobOptions): Promise<{ savePath: string; size: number }> {
  const signal = options.signal;
  const headers = options.headers ?? {};
  if (signal?.aborted) throw abortError();

  const work = options.tempDir;
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  await fsp.mkdir(work, { recursive: true });

  const sizes = new Map<string, number>();
  const written = new Map<string, number>();
  let total = 0;
  // Each part reports its own size, so video + audio add up to the whole job.
  const report = () =>
    options.onProgress?.(
      [...written.values()].reduce((sum, value) => sum + value, 0),
      total > 0 ? total : undefined,
    );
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

  const videoFile = path.join(work, 'video.part');
  const audioFile = options.audioUrl ? path.join(work, 'audio.part') : null;
  // A failure in one rendition must stop the other instead of leaving a stray
  // request running after the job has already failed.
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort();
  signal?.addEventListener('abort', onOuterAbort, { once: true });
  if (signal?.aborted) inner.abort();
  const fetchFile = (key: string, mediaUrl: string, target: string) =>
    downloadMediaFile(
      mediaUrl,
      target,
      headers,
      inner.signal,
      (bytes) => onWritten(key, bytes),
      (bytes) => onSize(key, bytes),
      { stallTimeoutMs: options.stallTimeoutMs },
    );

  // Video and audio travel on independent connections: a stall in one must not
  // hold the other back, and FFmpeg only runs once both files are complete.
  try {
    await Promise.all([
      fetchFile('video', options.videoUrl, videoFile),
      ...(audioFile && options.audioUrl ? [fetchFile('audio', options.audioUrl, audioFile)] : []),
    ]);
  } catch (error) {
    inner.abort();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onOuterAbort);
  }

  if (!fs.existsSync(options.dir)) await fsp.mkdir(options.dir, { recursive: true });
  const savePath = path.join(options.dir, options.filename);
  const mux = options.mux ?? ((args: string[], muxSignal?: AbortSignal) => runFfmpeg(options.ffmpegPath, args, muxSignal));
  if (!options.mux && !fs.existsSync(options.ffmpegPath)) {
    throw new Error('FFmpeg is missing from this build — reinstall Mobdi or set MOBDI_FFMPEG');
  }
  // Mux into a staging file and publish only when FFmpeg succeeded, so a
  // cancelled download never leaves the existing target deleted or truncated.
  const staged = stagedPathFor(savePath);
  await discardFile(staged);
  let stat: Awaited<ReturnType<typeof fsp.stat>>;
  try {
    // Both inputs are complete media files (no ADTS audio), so no bitstream filter.
    await mux(ffmpegArgs(videoFile, audioFile, staged, options.format, ''), signal);
    stat = await fsp.stat(staged);
    await publishFile(staged, savePath);
  } catch (error) {
    await discardFile(staged);
    throw error;
  }
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  return { savePath, size: stat.size };
}

export interface StreamJobOptions {
  url: string;
  headers?: Record<string, string>;
  dir: string;
  filename: string;
  format: 'mp4' | 'mkv';
  tempDir: string;
  ffmpegPath: string;
  quality?: string;
  audioLabel?: string;
  signal?: AbortSignal;
  onProgress?: (downloaded: number) => void;
}

/**
 * Downloads an adaptive stream end-to-end: manifest → segments → FFmpeg remux.
 * Separate audio and video renditions are muxed into one container.
 */
export async function downloadStream(options: StreamJobOptions): Promise<{ savePath: string; size: number; video: StreamVariant; audio: StreamVariant | null }> {
  const headers = options.headers ?? {};
  const probe = await probeStream(options.url, headers, options.signal);
  if (probe.live) throw new Error('Live streams are not supported — only VOD playlists');
  const selected = selectVariants(probe, { quality: options.quality, audioLabel: options.audioLabel });
  const signal = options.signal;
  if (signal?.aborted) throw abortError();

  const work = options.tempDir;
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  await fsp.mkdir(work, { recursive: true });

  let downloaded = 0;
  const onBytes = (bytes: number) => {
    downloaded += bytes;
    options.onProgress?.(downloaded);
  };

  const videoVariant = probe.kind === 'hls' ? await resolveHlsVariant(selected.video, headers, signal) : selected.video;
  if (signal?.aborted) throw abortError();
  const audioVariant = selected.audio
    ? probe.kind === 'hls'
      ? await resolveHlsVariant(selected.audio, headers, signal)
      : selected.audio
    : null;
  if (signal?.aborted) throw abortError();

  // Video and audio playlists download side by side; FFmpeg runs only after
  // both are complete, so a slow rendition cannot truncate the other one.
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort();
  signal?.addEventListener('abort', onOuterAbort, { once: true });
  if (signal?.aborted) inner.abort();
  let videoFile: string;
  let audioFile: string | null;
  try {
    [videoFile, audioFile] = await Promise.all([
      downloadPlaylist(videoVariant, work, 'video', headers, inner.signal, onBytes),
      audioVariant ? downloadPlaylist(audioVariant, work, 'audio', headers, inner.signal, onBytes) : Promise.resolve(null),
    ]);
  } catch (error) {
    inner.abort();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onOuterAbort);
  }

  if (!fs.existsSync(options.dir)) await fsp.mkdir(options.dir, { recursive: true });
  const savePath = path.join(options.dir, options.filename);
  if (!fs.existsSync(options.ffmpegPath)) {
    throw new Error('FFmpeg is missing from this build — reinstall Mobdi or set MOBDI_FFMPEG');
  }
  const staged = stagedPathFor(savePath);
  await discardFile(staged);
  let stat: Awaited<ReturnType<typeof fsp.stat>>;
  try {
    await runFfmpeg(
      options.ffmpegPath,
      ffmpegArgs(videoFile, audioFile, staged, options.format, audioVariant?.codecs ?? videoVariant.codecs),
      signal,
    );
    stat = await fsp.stat(staged);
    await publishFile(staged, savePath);
  } catch (error) {
    await discardFile(staged);
    throw error;
  }
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  return { savePath, size: stat.size, video: videoVariant, audio: audioVariant };
}
