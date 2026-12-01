import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DownloadEngine } from '../src/core/engine';
import type { DownloadJob } from '../src/core/types';

// A file large enough — and a server slow enough — that the job can be paused
// with real bytes on disk even on a fast CI runner (the old 2 MB/20 ms feed
// sometimes reached 100% before the test could pause it).
const SIZE = 4 * 1024 * 1024;
const PAYLOAD = crypto.randomBytes(SIZE);
const OTHER_PAYLOAD = crypto.randomBytes(SIZE + 4096);
const STEP = 128 * 1024;
const DELAY = 200;

let server: http.Server;
let port = 0;
let tempRoot = '';
let downloadDir = '';
const engines: DownloadEngine[] = [];

/** Ranges answered slowly, so a job can be paused with real bytes on disk. */
function sendSlowly(request: http.IncomingMessage, response: http.ServerResponse, body: Buffer, filename: string): void {
  const match = /bytes=(\d+)-(\d*)/.exec(String(request.headers.range ?? ''));
  const start = match ? Number(match[1]) : 0;
  const end = match && match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
  response.statusCode = match ? 206 : 200;
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Content-Type', 'application/octet-stream');
  response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  response.setHeader('Content-Length', String(end - start + 1));
  if (match) response.setHeader('Content-Range', `bytes ${start}-${end}/${body.length}`);
  let position = start;
  const step = (): void => {
    if (response.destroyed) return;
    if (position > end) {
      response.end();
      return;
    }
    const slice = body.subarray(position, Math.min(end + 1, position + STEP));
    position += slice.length;
    response.write(slice, () => setTimeout(step, DELAY));
  };
  step();
}

async function until(check: () => boolean, timeout = 20_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('timed out waiting for state');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function makeEngine(): Promise<DownloadEngine> {
  const engine = new DownloadEngine({ stateDir: path.join(tempRoot, `state-${engines.length}`) });
  await engine.init();
  engines.push(engine);
  return engine;
}

/** A job that is paused with some bytes written to its part files. */
async function pausedJob(engine: DownloadEngine, route: string): Promise<DownloadJob> {
  const job = await engine.add({
    url: `http://127.0.0.1:${port}${route}`,
    dir: downloadDir,
    filename: 'movie.bin',
    startNow: true,
    allowDuplicate: true,
  });
  await until(() => job.downloaded > 0 && job.status === 'downloading');
  engine.pause(job.id);
  await until(() => job.status === 'paused');
  return job;
}

beforeAll(async () => {
  tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-refresh-'));
  downloadDir = path.join(tempRoot, 'downloads');
  await fsp.mkdir(downloadDir, { recursive: true });
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/a.bin' || url.pathname === '/b.bin') {
      sendSlowly(request, response, PAYLOAD, 'movie.bin');
      return;
    }
    if (url.pathname === '/renamed.bin') {
      sendSlowly(request, response, PAYLOAD, 'another-name.bin');
      return;
    }
    if (url.pathname === '/other.bin') {
      sendSlowly(request, response, OTHER_PAYLOAD, 'movie.bin');
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const engine of engines) await engine.dispose().catch(() => undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
});

describe('refreshing a download address', () => {
  it('keeps the downloaded bytes and resumes the new link to completion', async () => {
    const engine = await makeEngine();
    const job = await pausedJob(engine, '/a.bin');
    const before = job.downloaded;
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(SIZE);

    const check = await engine.checkRefreshAddress(job.id, `http://127.0.0.1:${port}/b.bin`, {
      Referer: 'https://example.com/page',
    });
    expect(check.sizeMatches).toBe(true);
    expect(check.nameMatches).toBe(true);
    expect(check.mismatch).toBeNull();
    expect(check.size).toBe(SIZE);
    // Checking never touches the job.
    expect(job.url).toContain('/a.bin');
    expect(job.status).toBe('paused');

    await engine.refreshAddress(job.id, `http://127.0.0.1:${port}/b.bin`, {
      Referer: 'https://example.com/page',
      'X-Not-A-Browser-Header': 'ignored',
    });
    expect(job.url).toContain('/b.bin');
    expect(job.headers.Referer).toBe('https://example.com/page');
    expect(job.headers['X-Not-A-Browser-Header']).toBeUndefined();
    expect(job.error).toBeUndefined();

    await until(() => job.status === 'completed');
    expect(job.downloaded).toBe(SIZE);
    const stat = await fsp.stat(job.savePath);
    expect(stat.size).toBe(SIZE);
    // Every byte is the file's own: the resumed ranges line up with the ones
    // written before the address changed.
    const finished = await fsp.readFile(job.savePath);
    expect(crypto.createHash('sha256').update(finished).digest('hex')).toBe(
      crypto.createHash('sha256').update(PAYLOAD).digest('hex'),
    );
  });

  it('stores the new address without starting a transfer when start is false', async () => {
    const engine = await makeEngine();
    const job = await pausedJob(engine, '/a.bin');
    expect(job.downloaded).toBeGreaterThan(0);

    await engine.refreshAddress(job.id, `http://127.0.0.1:${port}/b.bin`, {}, false);

    expect(job.url).toContain('/b.bin');
    expect(job.status).toBe('paused');
    expect(job.error).toBeUndefined();

    // The aborted transfer may still flush its last buffered bytes; once that
    // tail has settled nothing else must move and the job must stay paused.
    let previous = job.downloaded;
    let stable = false;
    const started = Date.now();
    while (Date.now() - started < 5000) {
      previous = job.downloaded;
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (job.downloaded === previous) {
        stable = true;
        break;
      }
    }
    expect(stable).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(job.downloaded).toBe(previous);
    expect(job.status).toBe('paused');
    expect(job.downloaded).toBeLessThan(SIZE);
  });

  it('reports a different size as a clear mismatch', async () => {
    const engine = await makeEngine();
    const job = await pausedJob(engine, '/a.bin');

    const check = await engine.checkRefreshAddress(job.id, `http://127.0.0.1:${port}/other.bin`);
    expect(check.sizeMatches).toBe(false);
    expect(check.mismatch).toBe('size');
    // Cancelling is simply not calling refresh: nothing moved.
    expect(job.url).toContain('/a.bin');
    expect(job.status).toBe('paused');
    expect(job.downloaded).toBeGreaterThan(0);
  });

  it('warns when the same file arrives under another name', async () => {
    const engine = await makeEngine();
    const job = await pausedJob(engine, '/a.bin');
    const check = await engine.checkRefreshAddress(job.id, `http://127.0.0.1:${port}/renamed.bin`);
    expect(check.sizeMatches).toBe(true);
    expect(check.nameMatches).toBe(false);
    expect(check.mismatch).toBe('name');
  });

  it('rejects a link that is not http(s)', async () => {
    const engine = await makeEngine();
    const job = await pausedJob(engine, '/a.bin');
    await expect(engine.refreshAddress(job.id, 'ftp://example.com/file.bin')).rejects.toThrow();
  });
});
