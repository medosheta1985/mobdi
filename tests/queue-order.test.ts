import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DownloadEngine } from '../src/core/engine';

let tempRoot = '';
let engine: DownloadEngine;

beforeAll(async () => {
  tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-order-'));
  engine = new DownloadEngine({ stateDir: path.join(tempRoot, 'state') });
  await engine.init();
});

afterAll(async () => {
  await engine.dispose().catch(() => undefined);
  await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
});

async function add(name: string) {
  return engine.add({
    url: `https://example.com/${name}.bin`,
    filename: `${name}.bin`,
    dir: tempRoot,
    startNow: false,
    allowDuplicate: true,
  });
}

describe('queue order', () => {
  it('appends each new download to the end of the list', async () => {
    const first = await add('first');
    const second = await add('second');
    const third = await add('third');
    const ids = engine.getSnapshot().jobs.map((job) => job.id);
    expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id));
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(third.id));
    // The newest file is the last row, never the first.
    expect(ids[ids.length - 1]).toBe(third.id);
  });

  it('sends a download moved to another queue to the end', async () => {
    const snapshot = engine.getSnapshot();
    const moved = snapshot.jobs[0];
    const lastBefore = snapshot.jobs[snapshot.jobs.length - 1];
    engine.setJobOptions(moved.id, { queue: 'Sync' });
    const after = engine.getSnapshot().jobs;
    expect(after[after.length - 1].id).toBe(moved.id);
    expect(after[after.length - 2].id).toBe(lastBefore.id);
    expect(engine.getJob(moved.id)?.queue).toBe('Sync');
  });

  it('removes a waiting download from its queue without deleting it', async () => {
    const job = await add('unqueue-me');
    expect(engine.getJob(job.id)?.status).toBe('queued');
    engine.unqueue(job.id);
    expect(engine.getJob(job.id)).toBeTruthy();
    expect(engine.getJob(job.id)?.status).toBe('paused');
  });

  it('deletes a custom queue and moves its downloads to the main queue', async () => {
    const job = await add('queue-delete');
    engine.setJobOptions(job.id, { queue: 'TempQueue' });
    const queues = engine.removeQueue('TempQueue');
    expect(queues.some((queue) => queue.name === 'TempQueue')).toBe(false);
    expect(engine.getJob(job.id)?.queue).toBe('main');
  });

  it('refuses to delete the built-in queues', () => {
    expect(() => engine.removeQueue('main')).toThrow();
    expect(() => engine.removeQueue('sync')).toThrow();
  });
});
