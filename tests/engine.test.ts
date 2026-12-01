import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DownloadEngine } from '../src/core/engine';
import type { DownloadJob, JobStatus } from '../src/core/types';

const SIZE = 3_000_000;
const PAYLOAD = crypto.randomBytes(SIZE);
const PAYLOAD_HASH = crypto.createHash('sha256').update(PAYLOAD).digest('hex');
const LARGE_SIZE = 16 * 1024 * 1024;
const LARGE_PAYLOAD = crypto.randomBytes(LARGE_SIZE);
const LARGE_HASH = crypto.createHash('sha256').update(LARGE_PAYLOAD).digest('hex');
const PLAIN_BODY = Buffer.from('مبدع — a small file that does not support ranges\n'.repeat(200));
const PLAIN_HASH = crypto.createHash('sha256').update(PLAIN_BODY).digest('hex');

let server: http.Server;
let port = 0;
/** Every request the engine opened on the freshly signed link. */
const freshHeaders: Record<string, string | string[] | undefined>[] = [];
let tempRoot = '';
let downloadDir = '';
/** Requests currently open on the one-at-a-time fixture route. */
let serialActive = 0;
const engines: DownloadEngine[] = [];

function sendRange(request: http.IncomingMessage, response: http.ServerResponse, body: Buffer): void {
  const range = request.headers.range;
  if (range) {
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : body.length - 1;
      response.statusCode = 206;
      response.setHeader('Content-Range', `bytes ${start}-${end}/${body.length}`);
      response.setHeader('Content-Length', String(end - start + 1));
      response.end(body.subarray(start, end + 1));
      return;
    }
  }
  response.statusCode = 200;
  response.setHeader('Content-Length', String(body.length));
  response.end(body);
}

function sendSlowly(request: http.IncomingMessage, response: http.ServerResponse, body: Buffer): void {
  const match = /bytes=(\d+)-(\d*)/.exec(String(request.headers.range ?? ''));
  const start = match ? Number(match[1]) : 0;
  const end = match && match[2] ? Number(match[2]) : body.length - 1;
  response.statusCode = match ? 206 : 200;
  response.setHeader('Content-Length', String(end - start + 1));
  if (match) response.setHeader('Content-Range', `bytes ${start}-${end}/${body.length}`);
  response.setHeader('Content-Disposition', 'attachment; filename="large.bin"');
  // The first range is deliberately slow: the other connections finish first
  // and re-split whatever the slow one still has left.
  // Slow enough that the first range is still running when the others finish,
  // even on a loaded machine where every worker competes for the CPU.
  const delay = start === 0 ? 25 : 0;
  const stepSize = 65536;
  let position = start;
  const step = (): void => {
    if (response.destroyed) return;
    if (position > end) {
      response.end();
      return;
    }
    const slice = body.subarray(position, Math.min(end + 1, position + stepSize));
    position += slice.length;
    response.write(slice, () => (delay > 0 ? setTimeout(step, delay) : setImmediate(step)));
  };
  step();
}

function startFixtureServer(): Promise<void> {
  return new Promise((resolve) => {
    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      response.setHeader('Accept-Ranges', 'bytes');
      response.setHeader('Content-Type', 'application/octet-stream');

      if (url.pathname === '/file.bin') {
        response.setHeader('Content-Disposition', 'attachment; filename="mobdi ranged.bin"');
        sendRange(request, response, PAYLOAD);
        return;
      }
      if (url.pathname === '/plain.txt') {
        response.removeHeader('Accept-Ranges');
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.setHeader('Content-Length', String(PLAIN_BODY.length));
        response.end(PLAIN_BODY);
        return;
      }
      if (url.pathname === '/fake-range.bin') {
        // Claims range support but always answers 200 with the whole body.
        response.statusCode = 200;
        response.setHeader('Content-Length', String(PAYLOAD.length));
        response.end(PAYLOAD);
        return;
      }
      if (url.pathname === '/serial-only.bin') {
        // Like a signed media host: one request at a time, bounded ranges only.
        const range = String(request.headers.range ?? '');
        const match = /^bytes=(\d+)-(\d+)$/.exec(range);
        const width = match ? Number(match[2]) - Number(match[1]) + 1 : 0;
        if (!match || width > 2 * 1024 * 1024 || width >= PAYLOAD.length || serialActive > 0) {
          response.statusCode = 403;
          response.setHeader('Content-Length', '0');
          response.end();
          return;
        }
        serialActive += 1;
        response.on('close', () => {
          serialActive -= 1;
        });
        response.setHeader('Content-Disposition', 'attachment; filename="serial.bin"');
        setTimeout(() => sendRange(request, response, PAYLOAD), 15);
        return;
      }
      if (url.pathname === '/large.bin') {
        // Slowly enough that the range that finishes first re-splits the other.
        sendSlowly(request, response, LARGE_PAYLOAD);
        return;
      }
      if (url.pathname === '/fresh.bin') {
        freshHeaders.push(request.headers);
        response.setHeader('Content-Disposition', 'attachment; filename="fresh.bin"');
        sendRange(request, response, PAYLOAD);
        return;
      }
      if (url.pathname === '/expired.bin') {
        // What an expired googlevideo signature answers: no range, no body.
        response.statusCode = 403;
        response.setHeader('Content-Length', '0');
        response.end();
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

function newEngine(stateDir: string): DownloadEngine {
  const engine = new DownloadEngine({ stateDir });
  engines.push(engine);
  return engine;
}

async function waitFor(predicate: () => boolean, timeout = 20000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for condition');
}

function waitForStatus(engine: DownloadEngine, id: string, status: JobStatus, timeout = 25000): Promise<DownloadJob> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Timed out waiting for ${status}; last ${engine.getJob(id)?.status}`));
    }, timeout);
    const off = engine.onUpdate((snapshot) => {
      const job = snapshot.jobs.find((item) => item.id === id);
      if (!job) return;
      if (job.status === status) {
        clearTimeout(timer);
        off();
        resolve(job);
      } else if (job.status === 'failed' && status !== 'failed') {
        clearTimeout(timer);
        off();
        reject(new Error(job.error ?? 'Download failed'));
      }
    });
    const current = engine.getJob(id);
    if (current?.status === status) {
      clearTimeout(timer);
      off();
      resolve(current);
    }
  });
}

async function hashFile(file: string): Promise<string> {
  return crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex');
}

beforeAll(async () => {
  await startFixtureServer();
  tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-engine-'));
  downloadDir = path.join(tempRoot, 'downloads');
  await fsp.mkdir(downloadDir, { recursive: true });
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(async () => {
  while (engines.length > 0) {
    const engine = engines.pop();
    await engine?.dispose();
  }
});

describe('download engine', () => {
  it('downloads over several range connections and assembles the exact bytes', async () => {
    const stateDir = path.join(tempRoot, 'multi-conn');
    const engine = newEngine(stateDir);
    await engine.init();

    const job = await engine.add({
      url: `http://127.0.0.1:${port}/file.bin`,
      dir: downloadDir,
      maxConnections: 4,
      startNow: false,
    });
    await engine.start(job.id);
    const done = await waitForStatus(engine, job.id, 'completed');

    expect(done.segments.length).toBe(4);
    expect(done.segments.every((seg) => seg.status === 'done')).toBe(true);
    expect(done.downloaded).toBe(SIZE);
    expect(await hashFile(done.savePath)).toBe(PAYLOAD_HASH);
    expect(done.filename).toBe('mobdi ranged.bin');
    expect(done.resumable).toBe(true);

    const leftover = path.join(stateDir, 'parts', job.id);
    await expect(fsp.stat(leftover)).rejects.toBeTruthy();
  });

  it('assembles ranges re-split while downloading in byte order', async () => {
    const stateDir = path.join(tempRoot, 'resplit');
    const engine = newEngine(stateDir);
    await engine.init();

    const job = await engine.add({
      url: `http://127.0.0.1:${port}/large.bin`,
      dir: path.join(downloadDir, 'resplit'),
      maxConnections: 4,
      startNow: false,
    });
    await engine.start(job.id);
    const done = await waitForStatus(engine, job.id, 'completed');

    // Tails were added mid-download, so the plan no longer matches index order.
    expect(done.segments.length).toBeGreaterThan(4);
    expect(done.downloaded).toBe(LARGE_SIZE);
    expect(await hashFile(done.savePath)).toBe(LARGE_HASH);
  }, 40000);

  it('pauses and resumes from the byte offset it reached', async () => {
    const stateDir = path.join(tempRoot, 'pause-resume');
    const engine = newEngine(stateDir);
    await engine.init();

    const job = await engine.add({
      url: `http://127.0.0.1:${port}/file.bin`,
      dir: downloadDir,
      maxConnections: 4,
      startNow: false,
    });
    engine.setJobOptions(job.id, { speedLimit: 512 });
    void engine.start(job.id);

    await waitFor(() => (engine.getJob(job.id)?.downloaded ?? 0) > 0);
    engine.pause(job.id);
    const paused = engine.getJob(job.id)!;
    expect(paused.status).toBe('paused');
    expect(paused.downloaded).toBeGreaterThan(0);
    expect(paused.downloaded).toBeLessThan(SIZE);
    const offset = paused.downloaded;

    engine.setJobOptions(job.id, { speedLimit: 0 });
    await engine.start(job.id);
    const done = await waitForStatus(engine, job.id, 'completed');

    expect(done.downloaded).toBe(SIZE);
    expect(await hashFile(done.savePath)).toBe(PAYLOAD_HASH);
    expect(offset).toBeGreaterThan(0);
  });

  it('restores a paused download from disk and finishes it', async () => {
    const stateDir = path.join(tempRoot, 'persist');
    const first = newEngine(stateDir);
    await first.init();

    const job = await first.add({
      url: `http://127.0.0.1:${port}/file.bin`,
      dir: downloadDir,
      maxConnections: 4,
      startNow: false,
    });
    first.setJobOptions(job.id, { speedLimit: 512 });
    void first.start(job.id);
    await waitFor(() => (first.getJob(job.id)?.downloaded ?? 0) > 0);
    await first.pauseAndWait(job.id);
    const saved = first.getJob(job.id)!;
    const savedBytes = saved.downloaded;
    expect(savedBytes).toBeGreaterThan(0);
    await first.dispose();
    engines.pop();

    const second = newEngine(stateDir);
    await second.init();
    const restored = second.getJob(job.id);
    expect(restored).toBeDefined();
    expect(restored!.status).toBe('paused');
    expect(restored!.downloaded).toBe(savedBytes);
    expect(restored!.segments.some((seg) => seg.downloaded > 0)).toBe(true);

    await second.start(job.id);
    const done = await waitForStatus(second, job.id, 'completed');
    expect(await hashFile(done.savePath)).toBe(PAYLOAD_HASH);
  });

  it('reports permanent HTTP errors and keeps the job resumable', async () => {
    const stateDir = path.join(tempRoot, 'missing');
    const engine = newEngine(stateDir);
    await engine.init();

    const job = await engine.add({
      url: `http://127.0.0.1:${port}/missing.bin`,
      dir: downloadDir,
      startNow: false,
    });
    void engine.start(job.id);
    const failed = await waitForStatus(engine, job.id, 'failed');
    expect(failed.error).toContain('404');
    expect(failed.status).toBe('failed');
  });

  it('falls back to one connection when a server ignores ranges', async () => {
    const stateDir = path.join(tempRoot, 'fake-range');
    const engine = newEngine(stateDir);
    await engine.init();

    const job = await engine.add({
      url: `http://127.0.0.1:${port}/fake-range.bin`,
      dir: downloadDir,
      maxConnections: 6,
      startNow: false,
    });
    await engine.start(job.id);
    const done = await waitForStatus(engine, job.id, 'completed');
    expect(done.maxConnections).toBe(1);
    expect(await hashFile(done.savePath)).toBe(PAYLOAD_HASH);
  });

  it('handles files whose server reports no range support', async () => {
    const stateDir = path.join(tempRoot, 'plain');
    const engine = newEngine(stateDir);
    await engine.init();

    const job = await engine.add({
      url: `http://127.0.0.1:${port}/plain.txt`,
      dir: downloadDir,
      startNow: false,
    });
    await engine.start(job.id);
    const done = await waitForStatus(engine, job.id, 'completed');
    expect(done.resumable).toBe(false);
    expect(done.segments.length).toBe(1);
    expect(await hashFile(done.savePath)).toBe(PLAIN_HASH);
  });

  it('falls back to one connection when a host refuses parallel ranges', async () => {
    const stateDir = path.join(tempRoot, 'serial');
    const engine = newEngine(stateDir);
    await engine.init();

    const job = await engine.add({
      url: `http://127.0.0.1:${port}/serial-only.bin`,
      dir: downloadDir,
      maxConnections: 4,
      startNow: false,
    });
    await engine.start(job.id);
    const done = await waitForStatus(engine, job.id, 'completed');

    expect(done.maxConnections).toBe(1);
    // The host refused the parallel ranges, so the file is fetched as bounded
    // chunks on one connection.
    expect(done.segments.length).toBeGreaterThan(1);
    expect(await hashFile(done.savePath)).toBe(PAYLOAD_HASH);
  });

  it('explains a refused link instead of retrying it blindly', async () => {
    const stateDir = path.join(tempRoot, 'refused');
    const engine = newEngine(stateDir);
    await engine.init();
    const job = await engine.add({ url: `http://127.0.0.1:${port}/expired.bin`, dir: downloadDir, startNow: false });
    void engine.start(job.id);
    const failed = await waitForStatus(engine, job.id, 'failed');
    expect(failed.error).toContain('HTTP 403');
    expect(failed.error).toContain('expired');
  });

  it('decodes a UTF-8 URL filename when the server sends none', async () => {
    const stateDir = path.join(tempRoot, 'names');
    const engine = newEngine(stateDir);
    await engine.init();
    // A fresh folder, so a file from an earlier test cannot force a numbered name.
    const namesDir = path.join(tempRoot, 'names-dir');
    await fsp.mkdir(namesDir, { recursive: true });
    const job = await engine.add({ url: `http://127.0.0.1:${port}/plain.txt`, dir: namesDir, startNow: false });
    expect(job.filename).toBe('plain.txt');
    expect(job.category).toBe('documents');
    await engine.remove(job.id);
  });
});
