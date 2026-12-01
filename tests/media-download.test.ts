import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { downloadDirect, downloadMediaFile } from '../src/core/stream-job';

/** Big enough to take the parallel path (MIN_PARALLEL_SIZE is 8 MiB). */
const SIZE = 9 * 1024 * 1024 + 1234;
const PAYLOAD = crypto.randomBytes(SIZE);
const PAYLOAD_HASH = hash(PAYLOAD);
const VIDEO = crypto.randomBytes(1024 * 1024 + 7);
const AUDIO = crypto.randomBytes(256 * 1024 + 3);

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0';
const REFERER = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const ORIGIN = 'https://www.youtube.com';
const COOKIE = 'sid=abc; PREF=hl=en';
const SESSION_HEADERS = { 'User-Agent': UA, Referer: REFERER, Origin: ORIGIN, Cookie: COOKIE };

let server: http.Server;
let port = 0;
let tempRoot = '';

interface FixtureStats {
  headers: Record<string, string | string[] | undefined>[];
  active: number;
  maxActive: number;
  serialViolations: number;
  stalls: number;
}

let stats: FixtureStats = emptyStats();

function emptyStats(): FixtureStats {
  return { headers: [], active: 0, maxActive: 0, serialViolations: 0, stalls: 0 };
}

function hash(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function hashFile(file: string): Promise<string> {
  return hash(await fsp.readFile(file));
}

function url(route: string): string {
  return `http://127.0.0.1:${port}${route}`;
}

function parseRange(request: http.IncomingMessage, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d+)-(\d*)$/.exec(String(request.headers.range ?? ''));
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  return { start, end };
}

function track(response: http.ServerResponse): void {
  stats.active += 1;
  stats.maxActive = Math.max(stats.maxActive, stats.active);
  response.once('close', () => {
    stats.active -= 1;
  });
}

function serveRange(request: http.IncomingMessage, response: http.ServerResponse, body: Buffer, delay = 0): void {
  const range = parseRange(request, body.length);
  if (!range) {
    response.statusCode = 200;
    response.setHeader('Content-Length', String(body.length));
    response.end(body);
    return;
  }
  const start = Math.min(range.start, body.length - 1);
  const end = Math.min(range.end, body.length - 1);
  const chunk = body.subarray(start, end + 1);
  response.statusCode = 206;
  response.setHeader('Content-Range', `bytes ${start}-${end}/${body.length}`);
  response.setHeader('Content-Length', String(chunk.length));
  if (delay > 0) setTimeout(() => response.end(chunk), delay);
  else response.end(chunk);
}

function startFixtureServer(): Promise<void> {
  return new Promise((resolve) => {
    server = http.createServer((request, response) => {
      const route = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      response.setHeader('Accept-Ranges', 'bytes');

      if (route === '/media.bin') {
        stats.headers.push(request.headers);
        track(response);
        setTimeout(() => serveRange(request, response, PAYLOAD), 25);
        return;
      }

      if (route === '/serial.bin') {
        // A signed media host: one request at a time, bounded ranges only.
        const range = parseRange(request, SIZE);
        const width = range ? range.end - range.start + 1 : 0;
        if (!range || width > 2 * 1024 * 1024 || width >= SIZE || stats.active > 0) {
          stats.serialViolations += 1;
          response.statusCode = 403;
          response.end();
          return;
        }
        track(response);
        stats.headers.push(request.headers);
        setTimeout(() => serveRange(request, response, PAYLOAD), 10);
        return;
      }

      if (route === '/ignore-range.bin') {
        stats.headers.push(request.headers);
        response.statusCode = 200;
        response.setHeader('Content-Length', String(PAYLOAD.length));
        response.end(PAYLOAD);
        return;
      }

      if (route === '/stall-once.bin') {
        stats.headers.push(request.headers);
        const range = parseRange(request, SIZE);
        const width = range ? range.end - range.start + 1 : 0;
        if (range && width > 1 && stats.stalls === 0) {
          // Send a little data, then hold the connection open forever. The
          // engine must notice the silence, abort and continue from the byte.
          stats.stalls += 1;
          const end = Math.min(range.end, SIZE - 1);
          response.statusCode = 206;
          response.setHeader('Content-Range', `bytes ${range.start}-${end}/${SIZE}`);
          response.setHeader('Content-Length', String(end - range.start + 1));
          response.write(PAYLOAD.subarray(range.start, range.start + 64 * 1024));
          return;
        }
        track(response);
        setTimeout(() => serveRange(request, response, PAYLOAD), 10);
        return;
      }

      if (route === '/expired.bin') {
        response.statusCode = 403;
        response.setHeader('Content-Length', '0');
        response.end();
        return;
      }

      if (route === '/video.bin') {
        serveRange(request, response, VIDEO, 5);
        return;
      }

      if (route === '/audio.bin') {
        serveRange(request, response, AUDIO, 5);
        return;
      }

      response.statusCode = 404;
      response.setHeader('Content-Length', '0');
      response.end();
    });
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      resolve();
    });
  });
}

beforeAll(async () => {
  await startFixtureServer();
  tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-media-'));
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
});

describe('direct media download', () => {
  it('splits a ranged file across connections and replays the browser headers on every request', async () => {
    stats = emptyStats();
    const file = path.join(tempRoot, 'parallel.bin');
    const sizes: number[] = [];
    const progress: number[] = [];

    await downloadMediaFile(
      url('/media.bin'),
      file,
      SESSION_HEADERS,
      undefined,
      (bytes) => progress.push(bytes),
      (bytes) => sizes.push(bytes),
      { stallTimeoutMs: 2000 },
    );

    expect(await hashFile(file)).toBe(PAYLOAD_HASH);
    expect(stats.maxActive).toBeGreaterThan(1);
    expect(sizes.at(-1)).toBe(SIZE);
    expect(progress.at(-1)).toBe(SIZE);
    expect(stats.headers.length).toBeGreaterThan(2);
    for (const headers of stats.headers) {
      expect(headers['user-agent']).toBe(UA);
      expect(headers.referer).toBe(REFERER);
      expect(headers.origin).toBe(ORIGIN);
      expect(headers.cookie).toBe(COOKIE);
    }
  });

  it('falls back to one connection when the host refuses parallel ranges', async () => {
    stats = emptyStats();
    const file = path.join(tempRoot, 'serial.bin');

    await downloadMediaFile(
      url('/serial.bin'),
      file,
      SESSION_HEADERS,
      undefined,
      () => {},
      undefined,
      { stallTimeoutMs: 2000 },
    );

    expect(await hashFile(file)).toBe(PAYLOAD_HASH);
    expect(stats.maxActive).toBe(1);
    expect(stats.serialViolations).toBeGreaterThan(0);
  });

  it('streams the whole body when the host ignores Range', async () => {
    stats = emptyStats();
    const file = path.join(tempRoot, 'ignored-range.bin');
    const sizes: number[] = [];

    await downloadMediaFile(
      url('/ignore-range.bin'),
      file,
      SESSION_HEADERS,
      undefined,
      () => {},
      (bytes) => sizes.push(bytes),
      { stallTimeoutMs: 2000 },
    );

    expect(await hashFile(file)).toBe(PAYLOAD_HASH);
    expect(sizes.at(-1)).toBe(SIZE);
  });

  it('aborts a silent connection and resumes from the bytes it already wrote', async () => {
    stats = emptyStats();
    const file = path.join(tempRoot, 'stalled.bin');

    await downloadMediaFile(
      url('/stall-once.bin'),
      file,
      SESSION_HEADERS,
      undefined,
      () => {},
      undefined,
      { stallTimeoutMs: 400 },
    );

    expect(await hashFile(file)).toBe(PAYLOAD_HASH);
    expect(stats.stalls).toBe(1);
  });

  it('finishes both video and audio before invoking the muxer', async () => {
    stats = emptyStats();
    const dir = path.join(tempRoot, 'direct');
    const tempDir = path.join(tempRoot, 'direct-work');
    const progress: { downloaded: number; total?: number }[] = [];
    let muxed = false;

    const result = await downloadDirect({
      videoUrl: url('/video.bin'),
      audioUrl: url('/audio.bin'),
      headers: SESSION_HEADERS,
      dir,
      filename: 'clip.mp4',
      format: 'mp4',
      tempDir,
      ffmpegPath: 'ffmpeg-not-needed',
      stallTimeoutMs: 2000,
      onProgress: (downloaded, total) => progress.push({ downloaded, total }),
      mux: async (args) => {
        const inputs = args.reduce<string[]>((list, value, index) => {
          if (value === '-i' && args[index + 1]) list.push(args[index + 1]);
          return list;
        }, []);
        expect(inputs).toHaveLength(2);
        // Both files must be complete before FFmpeg is asked to mux them.
        expect((await fsp.stat(inputs[0])).size).toBe(VIDEO.length);
        expect((await fsp.stat(inputs[1])).size).toBe(AUDIO.length);
        await fsp.writeFile(args[args.length - 1], 'muxed');
        muxed = true;
      },
    });

    expect(muxed).toBe(true);
    expect(result.size).toBe(5);
    const last = progress.at(-1)!;
    expect(last.total).toBe(VIDEO.length + AUDIO.length);
    expect(last.downloaded).toBe(VIDEO.length + AUDIO.length);
    expect(await fsp.readFile(result.savePath, 'utf8')).toBe('muxed');
  });
});
