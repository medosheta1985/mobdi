import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DownloadEngine } from '../src/core/engine';
import type { DownloadJob } from '../src/core/types';

// A large virtual file streamed slowly, so a direct stream job stays
// "downloading" long enough for the queue toggle to be observed.
const VIRTUAL_SIZE = 64 * 1024 * 1024;
const CHUNK = 16 * 1024;

let server: http.Server;
let port = 0;
let tempRoot = '';
let downloadDir = '';
const engines: DownloadEngine[] = [];

function parseRange(request: http.IncomingMessage): { start: number; end: number } | null {
  const match = /^bytes=(\d+)-(\d*)$/.exec(String(request.headers.range ?? ''));
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), VIRTUAL_SIZE - 1) : VIRTUAL_SIZE - 1;
  return { start, end };
}

function serveSlow(request: http.IncomingMessage, response: http.ServerResponse): void {
  const range = parseRange(request);
  if (!range) {
    response.statusCode = 200;
    response.setHeader('Content-Length', String(VIRTUAL_SIZE));
    response.end(Buffer.alloc(0));
    return;
  }
  const length = range.end - range.start + 1;
  response.statusCode = 206;
  response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${VIRTUAL_SIZE}`);
  response.setHeader('Content-Length', String(length));
  let sent = 0;
  const step = (): void => {
    if (response.destroyed) return;
    if (sent >= length) {
      response.end();
      return;
    }
    const size = Math.min(CHUNK, length - sent);
    response.write(Buffer.alloc(size, 0x61));
    sent += size;
    setTimeout(step, 25);
  };
  step();
}

async function until(check: () => boolean, timeout = 8000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('timed out waiting for state');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function makeEngine(): Promise<DownloadEngine> {
  const engine = new DownloadEngine({ stateDir: path.join(tempRoot, `state-${engines.length}`) });
  await engine.init();
  engines.push(engine);
  return engine;
}

function streamJob(engine: DownloadEngine, name: string): Promise<DownloadJob> {
  return engine.addStream({
    url: `http://127.0.0.1:${port}/video-${name}`,
    audioUrl: `http://127.0.0.1:${port}/audio-${name}`,
    kind: 'direct',
    format: 'mp4',
    dir: downloadDir,
    filename: name,
    queue: 'Main',
    startNow: true,
    allowDuplicate: true,
  });
}

describe('stopping the queue keeps the engine responsive', () => {
  beforeAll(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-stop-'));
    downloadDir = path.join(tempRoot, 'downloads');
    await fsp.mkdir(downloadDir, { recursive: true });
    server = http.createServer((request, response) => serveSlow(request, response));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    for (const engine of engines) await engine.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  it('stops and starts again without blocking', async () => {
    const engine = await makeEngine();
    engine.updateSettings({ maxConcurrent: 2 });
    const jobs: DownloadJob[] = [];
    for (const name of ['a.mp4', 'b.mp4', 'c.mp4']) jobs.push(await streamJob(engine, name));
    await until(() => jobs.some((job) => ['downloading', 'connecting'].includes(String(engine.getJob(job.id)?.status))));

    const stopAt = Date.now();
    engine.setQueueRunning(false);
    expect(Date.now() - stopAt).toBeLessThan(2000);

    // Everything must be paused and the snapshot must answer immediately.
    await until(() => jobs.every((job) => engine.getJob(job.id)?.status === 'paused'));
    expect(engine.getSnapshot().jobs).toHaveLength(3);

    const startAt = Date.now();
    engine.setQueueRunning(true);
    expect(Date.now() - startAt).toBeLessThan(2000);
    await until(() => jobs.some((job) => ['downloading', 'connecting'].includes(String(engine.getJob(job.id)?.status))));

    engine.setQueueRunning(false);
    await until(() => jobs.every((job) => engine.getJob(job.id)?.status === 'paused'));
  }, 30000);

  it('survives many quick toggles', async () => {
    const engine = await makeEngine();
    engine.updateSettings({ maxConcurrent: 2 });
    const jobs: DownloadJob[] = [];
    for (const name of ['d.mp4', 'e.mp4']) jobs.push(await streamJob(engine, name));
    await until(() => jobs.some((job) => ['downloading', 'connecting'].includes(String(engine.getJob(job.id)?.status))));

    for (let i = 0; i < 10; i += 1) {
      engine.setQueueRunning(false);
      engine.setQueueRunning(true);
    }
    engine.setQueueRunning(false);

    await until(() => jobs.every((job) => engine.getJob(job.id)?.status === 'paused'), 15000);
    expect(engine.getSnapshot().jobs).toHaveLength(2);
  }, 30000);
});
