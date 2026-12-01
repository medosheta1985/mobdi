import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DownloadEngine } from '../src/core/engine';
import { planCompletion } from '../src/core/lifecycle';
import { normalizeQueueConfig, queueFinished, queuePendingJobs } from '../src/core/queues';
import type { DownloadJob } from '../src/core/types';

const BODY = crypto.randomBytes(240_000);

let server: http.Server;
let port = 0;
let tempRoot = '';
let downloadDir = '';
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

/** A body that takes about a second to arrive, so slots can be observed. */
function sendSlow(response: http.ServerResponse, body: Buffer): void {
  response.statusCode = 200;
  response.setHeader('Content-Length', String(body.length));
  response.setHeader('Content-Disposition', 'attachment; filename="slow.bin"');
  let position = 0;
  const step = (): void => {
    if (response.destroyed) return;
    if (position >= body.length) {
      response.end();
      return;
    }
    response.write(body.subarray(position, position + 4096));
    position += 4096;
    setTimeout(step, 18);
  };
  step();
}

async function until(check: () => boolean, timeout = 8000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('timed out waiting for the queue state');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function makeEngine(): Promise<DownloadEngine> {
  const engine = new DownloadEngine({ stateDir: path.join(tempRoot, `state-${engines.length}`) });
  await engine.init();
  engines.push(engine);
  return engine;
}

/** A paused download sitting in `queue`, ready to be started by hand or by its queue. */
async function queuedJob(engine: DownloadEngine, queue: string, name: string): Promise<DownloadJob> {
  return engine.add({
    url: `http://127.0.0.1:${port}/file.bin`,
    dir: downloadDir,
    filename: name,
    queue,
    startNow: false,
    defer: true,
  });
}

describe('queue config', () => {
  it('fills in running, auto-resume and the after-queue action', () => {
    const plain = normalizeQueueConfig({ name: 'Night' });
    expect(plain).toMatchObject({ name: 'Night', limit: 4, autoResume: true, running: true, onFinish: 'none' });
    expect(normalizeQueueConfig({ name: 'Night', autoResume: false, running: false, onFinish: 'sleep' })).toMatchObject({
      autoResume: false,
      running: false,
      onFinish: 'sleep',
    });
    // An unknown action can never arm a system command.
    expect(normalizeQueueConfig({ name: 'Night', onFinish: 'format-disk' as never })?.onFinish).toBe('none');
  });

  it('keeps completed downloads out of the queue working list', () => {
    const jobs = [
      { queue: 'a', status: 'completed' as const },
      { queue: 'a', status: 'downloading' as const },
      { queue: 'b', status: 'queued' as const },
    ];
    expect(queuePendingJobs(jobs, 'a').map((job) => job.status)).toEqual(['downloading']);
    expect(queuePendingJobs(jobs, 'b')).toHaveLength(1);
    expect(queuePendingJobs(jobs, 'missing')).toHaveLength(0);
  });

  it('knows when nothing is left in a queue', () => {
    const jobs = [
      { queue: 'a', status: 'completed' as const },
      { queue: 'a', status: 'failed' as const },
      { queue: 'b', status: 'paused' as const },
    ];
    expect(queueFinished(jobs, 'a')).toBe(true);
    expect(queueFinished(jobs, 'b')).toBe(false);
    expect(queueFinished([{ queue: 'a', status: 'queued' }], 'a')).toBe(false);
  });
});

describe('queue runs', () => {
  beforeAll(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-queues-'));
    downloadDir = path.join(tempRoot, 'downloads');
    await fsp.mkdir(downloadDir, { recursive: true });
    server = http.createServer((request, response) => {
      if (request.url?.startsWith('/slow')) {
        sendSlow(response, BODY);
        return;
      }
      sendRange(request, response, BODY);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    for (const engine of engines) await engine.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  it('starts a member of a stopped queue by hand, and it is not a background run', async () => {
    const engine = await makeEngine();
    const job = await queuedJob(engine, 'Night', 'manual.bin');
    engine.setQueueRunning(false);
    expect(engine.getSettings().queueRunning).toBe(false);

    await engine.start(job.id);
    await until(() => engine.getJob(job.id)?.status === 'completed');
    const done = engine.getJob(job.id);
    expect(done?.queueStarted).toBe(false);
    // A manual start never turns a stopped queue back on.
    expect(engine.getQueues().find((queue) => queue.name === 'Night')?.running).toBe(false);
  });

  it('resumes unfinished items when its queue starts and marks them as queue runs', async () => {
    const engine = await makeEngine();
    const job = await queuedJob(engine, 'Night', 'auto.bin');
    engine.setQueueConfig('Night', { autoResume: true, limit: 2 });
    engine.setQueueRunning(false);

    engine.startQueue('Night');
    await until(() => engine.getJob(job.id)?.status === 'completed');
    expect(engine.getJob(job.id)?.queueStarted).toBe(true);
  });

  it('leaves paused items alone when auto-resume is off', async () => {
    const engine = await makeEngine();
    const job = await queuedJob(engine, 'Night', 'stay.bin');
    engine.setQueueConfig('Night', { autoResume: false });
    engine.startQueue('Night');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(engine.getJob(job.id)?.status).toBe('paused');
    expect(engine.getQueues().find((queue) => queue.name === 'Night')?.running).toBe(true);
  });

  it('stopping one queue pauses only that queue', async () => {
    const engine = await makeEngine();
    const quiet = await queuedJob(engine, 'Slow', 'quiet.bin');
    const busy = await queuedJob(engine, 'Night', 'busy.bin');
    engine.startQueue('Night');
    engine.startQueue('Slow');
    await until(() => ['downloading', 'connecting'].includes(String(engine.getJob(busy.id)?.status)));

    engine.stopQueue('Night');
    await until(() => engine.getJob(busy.id)?.status === 'paused');
    expect(engine.getJob(quiet.id)?.status).not.toBe('paused');
    expect(engine.getQueues().find((queue) => queue.name === 'Night')?.running).toBe(false);
    expect(engine.getQueues().find((queue) => queue.name === 'Slow')?.running).toBe(true);
  });

  it('reports the queue finished once its last task completes', async () => {
    const engine = await makeEngine();
    const seen: { queue: string; action: string }[] = [];
    engine.onQueueDone((info) => seen.push(info));
    engine.setQueueConfig('Night', { onFinish: 'sleep' });
    const job = await queuedJob(engine, 'Night', 'last.bin');

    await engine.start(job.id);
    await until(() => engine.getJob(job.id)?.status === 'completed');
    await until(() => seen.length > 0, 2000);
    expect(seen[0]).toEqual({ queue: 'Night', action: 'sleep' });
  });

  it('runs exactly one item at a time when the limit is 1, and empties the queue as each finishes', async () => {
    const engine = await makeEngine();
    engine.updateSettings({ maxConcurrent: 1 });
    engine.setQueueConfig('Night', { limit: 1 });

    const jobs: DownloadJob[] = [];
    for (const name of ['one.bin', 'two.bin', 'three.bin']) {
      jobs.push(
        await engine.add({
          url: `http://127.0.0.1:${port}/slow-${name}`,
          dir: downloadDir,
          filename: name,
          queue: 'Night',
          startNow: false,
          defer: true,
        }),
      );
    }

    // `start()` resolves when the download is over, so a queue run is fired and
    // observed rather than awaited.
    for (const job of jobs) void engine.resume(job.id);

    let peak = 0;
    const samples: number[] = [];
    const timer = setInterval(() => {
      const active = engine.getSnapshot().jobs.filter((job) => job.status === 'downloading' || job.status === 'connecting').length;
      peak = Math.max(peak, active);
      samples.push(active);
      expect(queuePendingJobs(engine.getSnapshot().jobs, 'Night').length).toBeLessThanOrEqual(3);
    }, 15);

    try {
      await until(() => jobs.every((job) => engine.getJob(job.id)?.status === 'completed'), 30000);
    } finally {
      clearInterval(timer);
    }

    expect(peak).toBe(1);
    expect(samples.some((active) => active === 1)).toBe(true);
    // Every item is still in the main list, but none is left in the queue.
    const snapshot = engine.getSnapshot();
    expect(snapshot.jobs.filter((job) => job.status === 'completed')).toHaveLength(3);
    expect(queuePendingJobs(snapshot.jobs, 'Night')).toHaveLength(0);
  });

  it('starts the next queued item as soon as the active one is paused', async () => {
    const engine = await makeEngine();
    engine.updateSettings({ maxConcurrent: 1 });
    engine.setQueueConfig('Night', { limit: 1 });

    const first = await engine.add({
      url: `http://127.0.0.1:${port}/slow-pause-a`,
      dir: downloadDir,
      filename: 'pause-a.bin',
      queue: 'Night',
      startNow: false,
      defer: true,
    });
    const second = await engine.add({
      url: `http://127.0.0.1:${port}/slow-pause-b`,
      dir: downloadDir,
      filename: 'pause-b.bin',
      queue: 'Night',
      startNow: false,
      defer: true,
    });

    void engine.resume(first.id);
    void engine.resume(second.id);
    await until(() => ['downloading', 'connecting'].includes(String(engine.getJob(first.id)?.status)));
    expect(engine.getJob(second.id)?.status).toBe('queued');

    engine.pause(first.id);
    await until(() => ['downloading', 'connecting'].includes(String(engine.getJob(second.id)?.status)), 5000);
    expect(engine.getJob(first.id)?.status).toBe('paused');
    engine.pause(second.id);
  });

  it('keeps the \"تم التحميل\" dialog for interactive downloads only', () => {
    expect(planCompletion({ status: 'completed', queueStarted: false }, { showCompleteDialog: true }).showComplete).toBe(true);
    expect(planCompletion({ status: 'completed', queueStarted: true }, { showCompleteDialog: true }).showComplete).toBe(false);
    expect(planCompletion({ status: 'completed', queueStarted: true }, { showCompleteDialog: true }).closeProgress).toBe(true);
  });
});
