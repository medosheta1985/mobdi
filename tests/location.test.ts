import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DownloadEngine } from '../src/core/engine';
import type { DownloadJob } from '../src/core/types';

let tempRoot = '';
let sourceDir = '';
let engine: DownloadEngine;

beforeAll(async () => {
  tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-move-'));
  sourceDir = path.join(tempRoot, 'source');
  await fsp.mkdir(sourceDir, { recursive: true });
  engine = new DownloadEngine({ stateDir: path.join(tempRoot, 'state') });
  await engine.init();
});

afterAll(async () => {
  await engine.dispose().catch(() => undefined);
  await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
});

/** A finished job with a real file on disk, as the engine leaves it after 100%. */
async function completedJob(name: string): Promise<DownloadJob> {
  const job = await engine.add({
    url: `https://example.com/${name}.bin`,
    filename: `${name}.bin`,
    dir: sourceDir,
    startNow: false,
    allowDuplicate: true,
  });
  await fsp.mkdir(job.dir, { recursive: true });
  await fsp.writeFile(job.savePath, `content of ${name}`);
  job.status = 'completed';
  return job;
}

describe('moving a finished file', () => {
  it('moves the file and keeps the job pointing at the new location', async () => {
    const job = await completedJob('move-me');
    const original = job.savePath;
    const target = path.join(tempRoot, 'archive');
    const moved = await engine.moveJobFile(job.id, target);

    expect(moved.savePath).toBe(path.join(target, 'move-me.bin'));
    expect(moved.dir).toBe(target);
    expect(await fsp.readFile(moved.savePath, 'utf8')).toBe('content of move-me');
    await expect(fsp.access(original)).rejects.toThrow();
    expect(engine.getJob(job.id)?.savePath).toBe(moved.savePath);
  });

  it('refuses to move an unfinished download', async () => {
    const job = await engine.add({
      url: 'https://example.com/busy.bin',
      filename: 'busy.bin',
      dir: sourceDir,
      startNow: false,
      allowDuplicate: true,
    });
    await expect(engine.moveJobFile(job.id, path.join(tempRoot, 'elsewhere'))).rejects.toThrow();
  });

  it('renames a finished file in place', async () => {
    const job = await completedJob('rename-me');
    const renamed = await engine.relocateJobFile(job.id, { filename: 'renamed.bin' });
    expect(renamed.filename).toBe('renamed.bin');
    expect(renamed.dir).toBe(sourceDir);
    expect(renamed.savePath).toBe(path.join(sourceDir, 'renamed.bin'));
    expect(await fsp.readFile(renamed.savePath, 'utf8')).toBe('content of rename-me');
  });

  it('renames and moves in one step', async () => {
    const job = await completedJob('both');
    const target = path.join(tempRoot, 'both-dir');
    const moved = await engine.relocateJobFile(job.id, { dir: target, filename: 'both-new.bin' });
    expect(moved.savePath).toBe(path.join(target, 'both-new.bin'));
    expect(moved.filename).toBe('both-new.bin');
    expect(await fsp.readFile(moved.savePath, 'utf8')).toBe('content of both');
  });

  it('moves a finished file to a full Save-as path', async () => {
    const job = await completedJob('path-move');
    const original = job.savePath;
    const target = path.join(tempRoot, 'path-dir', 'renamed-elsewhere.bin');
    const moved = await engine.changeSavePath(job.id, target);
    expect(moved.savePath).toBe(target);
    expect(moved.filename).toBe('renamed-elsewhere.bin');
    expect(await fsp.readFile(target, 'utf8')).toBe('content of path-move');
    await expect(fsp.access(original)).rejects.toThrow();
  });

  it('retargets an unfinished download without touching disk', async () => {
    const job = await engine.add({
      url: 'https://example.com/future.bin',
      filename: 'future.bin',
      dir: sourceDir,
      startNow: false,
      allowDuplicate: true,
    });
    const target = path.join(tempRoot, 'future-dir', 'future-renamed.bin');
    const changed = await engine.changeSavePath(job.id, target);
    expect(changed.savePath).toBe(target);
    expect(changed.filename).toBe('future-renamed.bin');
    expect(changed.dir).toBe(path.dirname(target));
    expect(changed.status).not.toBe('completed');
  });
});
