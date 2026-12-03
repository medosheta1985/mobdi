import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  findDuplicateJob,
  normalizePathKey,
  normalizeUrlKey,
  planDuplicateAnswer,
  resolveDuplicateRule,
  sameDownloadUrl,
  sameTargetPath,
} from '../src/core/duplicates';
import { DownloadEngine } from '../src/core/engine';
import { defaultOptions, normalizeOptions } from '../src/core/options';
import type { DownloadJob } from '../src/core/types';

function makeJob(partial: Partial<DownloadJob>): DownloadJob {
  return {
    id: 'job',
    url: 'https://example.com/file.zip',
    filename: 'file.zip',
    dir: '/downloads',
    savePath: '/downloads/file.zip',
    category: 'compressed',
    description: '',
    headers: {},
    queue: 'main',
    status: 'completed',
    size: 0,
    downloaded: 0,
    resumable: false,
    contentType: '',
    segments: [],
    maxConnections: 1,
    speedLimit: 0,
    speed: 0,
    eta: 0,
    connections: 0,
    createdAt: 0,
    ...partial,
  } as DownloadJob;
}

describe('duplicate link identity', () => {
  it('ignores volatile session parameters, default ports, host case and fragments', () => {
    const key = normalizeUrlKey('HTTPS://Example.COM:443/get/file.zip?token=abc&expire=123&id=7#part');
    expect(key).toBe('https://example.com/get/file.zip?id=7');
    expect(sameDownloadUrl('https://cdn.test/a.zip?token=1&expire=9', 'https://cdn.test/a.zip?token=2')).toBe(true);
    expect(sameDownloadUrl('https://cdn.test/a.zip', 'https://cdn.test/b.zip')).toBe(false);
    expect(sameDownloadUrl('', '')).toBe(false);
  });

  it('treats path separators and case as equal', () => {
    expect(normalizePathKey('C:\\Users\\Medo\\Downloads\\file.ZIP')).toBe('c:/users/medo/downloads/file.zip');
    expect(sameTargetPath('C:\\Downloads\\file.zip', 'c:/downloads/file.zip')).toBe(true);
    expect(sameTargetPath('C:\\Downloads\\file.zip', 'C:\\Downloads\\file (1).zip')).toBe(false);
  });

  it('matches a live download only when the file name and folder are identical', () => {
    const jobs = [
      makeJob({ id: 'live', status: 'downloading', url: 'https://cdn.example.com/f.zip?token=1' }),
      makeJob({
        id: 'done',
        status: 'completed',
        url: 'https://mirror.example.com/other.zip',
        filename: 'film.zip',
        savePath: '/downloads/film.zip',
      }),
    ];

    // Same name and folder: a duplicate even with a different/renamed link.
    const sameName = findDuplicateJob(jobs, { url: 'https://cdn.example.com/f.zip?token=999', dir: '/downloads', filename: 'file.zip' });
    expect(sameName?.active?.id).toBe('live');
    expect(sameName?.match).toBe('path');

    // A single changed character in the name is a new file, not a duplicate.
    expect(findDuplicateJob(jobs, { url: 'https://cdn.example.com/f.zip?token=999', dir: '/downloads', filename: 'x.zip' })).toBeNull();

    // A different mirror URL producing the same file name in the same folder.
    const byPath = findDuplicateJob(jobs, { url: 'https://third.example.com/any.zip', dir: '/Downloads', filename: 'FILM.zip' });
    expect(byPath?.completed?.id).toBe('done');
    expect(byPath?.match).toBe('path');

    expect(findDuplicateJob(jobs, { url: 'https://third.example.com/z.zip', dir: 'D:/other', filename: 'z.zip' })).toBeNull();
  });

  it('asks by default and keeps an explicitly chosen rule', () => {
    expect(defaultOptions().downloads.duplicate).toBe('prompt');
    const legacy = normalizeOptions({ downloads: { duplicate: 'rename' } } as never);
    expect(legacy.downloads.duplicate).toBe('prompt');
    expect(legacy.downloads.duplicateSet).toBe(false);
    const chosen = normalizeOptions({ downloads: { duplicate: 'rename', duplicateSet: true } } as never);
    expect(chosen.downloads.duplicate).toBe('rename');
    expect(normalizeOptions({ downloads: { duplicate: 'open', duplicateSet: true } } as never).downloads.duplicate).toBe('open');
  });

  it('only auto-applies a remembered rule', () => {
    expect(resolveDuplicateRule('prompt')).toBe('ask');
    expect(resolveDuplicateRule('rename')).toBe('rename');
    expect(resolveDuplicateRule('overwrite')).toBe('overwrite');
    expect(resolveDuplicateRule('open')).toBe('open');
    expect(resolveDuplicateRule(undefined)).toBe('ask');
  });
});

const BODY = Buffer.from('Mobdi duplicate action payload\n'.repeat(40));
let fixture: http.Server;
let fixtureUrl = '';

beforeAll(async () => {
  fixture = http.createServer((request, response) => {
    const range = request.headers.range;
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('Content-Disposition', 'attachment; filename="archive.rar"');
    if (range) {
      const match = /bytes=(\d+)-(\d*)/.exec(range);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Number(match[2]) : BODY.length - 1;
        response.statusCode = 206;
        response.setHeader('Content-Range', `bytes ${start}-${end}/${BODY.length}`);
        response.setHeader('Content-Length', String(end - start + 1));
        response.end(BODY.subarray(start, end + 1));
        return;
      }
    }
    response.setHeader('Content-Length', String(BODY.length));
    response.end(BODY);
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', () => resolve()));
  fixtureUrl = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}/archive.rar`;
});

afterAll(async () => {
  fixture.closeAllConnections?.();
  await new Promise<void>((resolve) => fixture.close(() => resolve()));
});

async function untilDone(engine: DownloadEngine, id: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    const status = engine.getJob(id)?.status;
    if (status === 'completed') return;
    if (status === 'failed') throw new Error(engine.getJob(id)?.error ?? 'download failed');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('download did not finish');
}

async function tempEngine(): Promise<{ engine: DownloadEngine; dir: string }> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-dup-act-'));
  const engine = new DownloadEngine({ stateDir: path.join(dir, 'state') });
  await engine.init();
  return { engine, dir };
}

describe('duplicate answers', () => {
  const target = { dir: '/downloads', filename: 'archive.rar', savePath: '/downloads/archive.rar' };

  it('renames, overwrites, opens the existing file or does nothing at all', () => {
    expect(planDuplicateAnswer('rename', target)).toEqual({
      kind: 'add',
      action: 'rename',
      dir: '/downloads',
      filename: 'archive.rar',
    });
    expect(planDuplicateAnswer('overwrite', target)).toEqual({
      kind: 'add',
      action: 'overwrite',
      dir: '/downloads',
      filename: 'archive.rar',
    });
    // Opening never queues a download; it only reveals the file on disk.
    expect(planDuplicateAnswer('open', target)).toEqual({ kind: 'open', path: '/downloads/archive.rar' });
    // A link match may have written the file into another folder.
    expect(planDuplicateAnswer('open', { ...target, openPath: '/elsewhere/archive.rar' })).toEqual({
      kind: 'open',
      path: '/elsewhere/archive.rar',
    });
    // Cancel queues nothing and leaves the existing file alone.
    expect(planDuplicateAnswer('cancel', target)).toEqual({ kind: 'none' });
  });

  it('a remembered rule resolves exactly like the same dialog choice', () => {
    const target2 = { dir: '/downloads', filename: 'clip.mp4', savePath: '/downloads/clip.mp4' };
    for (const rule of ['rename', 'overwrite', 'open'] as const) {
      const remembered = resolveDuplicateRule(rule);
      expect(remembered).not.toBe('ask');
      if (remembered === 'ask') continue;
      expect(planDuplicateAnswer(remembered, target2)).toEqual(planDuplicateAnswer(rule, target2));
    }
    expect(resolveDuplicateRule('prompt')).toBe('ask');
  });
});

describe('engine applies the chosen duplicate action', () => {
  it('auto_rename writes archive (1).rar and leaves the existing file untouched', async () => {
    const { engine, dir } = await tempEngine();
    try {
      const existing = path.join(dir, 'archive.rar');
      await fsp.writeFile(existing, 'ORIGINAL');

      const first = await engine.add({
        url: fixtureUrl,
        dir,
        filename: 'archive.rar',
        duplicateAction: 'rename',
        allowDuplicate: true,
        startNow: true,
      });
      expect(first.savePath).toBe(path.join(dir, 'archive (1).rar'));
      expect(first.filename).toBe('archive (1).rar');
      await untilDone(engine, first.id);
      expect(await fsp.readFile(existing, 'utf8')).toBe('ORIGINAL');
      expect(await fsp.readFile(first.savePath)).toEqual(BODY);

      const second = await engine.add({
        url: fixtureUrl,
        dir,
        filename: 'archive.rar',
        duplicateAction: 'rename',
        allowDuplicate: true,
        startNow: true,
      });
      expect(second.savePath).toBe(path.join(dir, 'archive (2).rar'));
      await untilDone(engine, second.id);
      expect(await fsp.readFile(existing, 'utf8')).toBe('ORIGINAL');
      expect(await fsp.readFile(second.savePath)).toEqual(BODY);
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('overwrite targets the exact existing path and replaces its bytes', async () => {
    const { engine, dir } = await tempEngine();
    try {
      const existing = path.join(dir, 'archive.rar');
      // Longer than the payload, so leftover bytes would show if it appended.
      await fsp.writeFile(existing, 'O'.repeat(BODY.length + 512));

      const job = await engine.add({
        url: fixtureUrl,
        dir,
        filename: 'archive.rar',
        duplicateAction: 'overwrite',
        allowDuplicate: true,
        startNow: true,
      });
      expect(job.savePath).toBe(existing);
      expect(job.filename).toBe('archive.rar');
      await untilDone(engine, job.id);

      expect(await fsp.readFile(existing)).toEqual(BODY);
      const names = (await fsp.readdir(dir)).filter((name) => name.endsWith('.rar'));
      expect(names).toEqual(['archive.rar']);
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('skips numbered names already reserved by queued downloads', async () => {
    const { engine, dir } = await tempEngine();
    try {
      const first = await engine.add({
        url: `${fixtureUrl}?n=1`,
        dir,
        filename: 'clip.bin',
        duplicateAction: 'rename',
        allowDuplicate: true,
        startNow: false,
      });
      const second = await engine.add({
        url: `${fixtureUrl}?n=2`,
        dir,
        filename: 'clip.bin',
        duplicateAction: 'rename',
        allowDuplicate: true,
        startNow: false,
      });
      const third = await engine.add({
        url: `${fixtureUrl}?n=3`,
        dir,
        filename: 'clip.bin',
        duplicateAction: 'rename',
        allowDuplicate: true,
        startNow: false,
      });
      expect([first.filename, second.filename, third.filename]).toEqual(['clip.bin', 'clip (1).bin', 'clip (2).bin']);
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('engine duplicate check', () => {
  it('reports live links, mirror files and files on disk', async () => {
    const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-dup-'));
    const engine = new DownloadEngine({ stateDir: path.join(temp, 'state') });
    await engine.init();
    try {
      const live = await engine.add({
        url: 'https://cdn.example.com/file.zip?token=1',
        dir: temp,
        startNow: false,
      });
      const byUrl = await engine.checkDuplicate({ url: 'https://cdn.example.com/file.zip?token=2', dir: temp });
      expect(byUrl.active?.id).toBe(live.id);
      expect(byUrl.match).toBe('path');

      const paused = await engine.add({
        url: 'https://mirror-one.example/a.zip',
        dir: temp,
        filename: 'clip.zip',
        startNow: false,
        defer: true,
      });
      const byName = await engine.checkDuplicate({ url: 'https://mirror-two.example/other.zip', dir: temp, filename: 'clip.zip' });
      expect(byName.recorded?.id).toBe(paused.id);
      expect(byName.match).toBe('path');

      await fsp.writeFile(path.join(temp, 'doc.zip'), 'x');
      const onDisk = await engine.checkDuplicate({ url: 'https://new.example/doc.zip', dir: temp });
      expect(onDisk.existing).toBe(true);
      expect(onDisk.completed).toBeUndefined();
    } finally {
      await engine.dispose();
      await fsp.rm(temp, { recursive: true, force: true });
    }
  });

  it('flags the unfinished download of the same file so "overwrite" resumes it', async () => {
    const { engine, dir } = await tempEngine();
    try {
      const paused = await engine.add({
        url: fixtureUrl,
        dir,
        filename: 'archive.rar',
        startNow: false,
        defer: true,
      });
      const check = await engine.checkDuplicate({ url: fixtureUrl, dir, filename: 'archive.rar' });
      expect(check.resumeJobId).toBe(paused.id);
      // The same click as the dialog's second option: no second job, just carry on.
      expect(planDuplicateAnswer('overwrite', check)).toEqual({ kind: 'resume', jobId: paused.id });
      // A numbered copy is still a brand-new download, never a resume.
      expect(planDuplicateAnswer('rename', check).kind).toBe('add');
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('numbers the copy even when the colliding download is only a paused job', async () => {
    const { engine, dir } = await tempEngine();
    try {
      const paused = await engine.add({
        url: fixtureUrl,
        dir,
        filename: 'archive.rar',
        startNow: false,
        defer: true,
      });
      // A plain download keeps its bytes in the temp folder, so no file named
      // `archive.rar` is on disk while the job is paused.
      expect(await fsp.readdir(dir)).not.toContain('archive.rar');
      const check = await engine.checkDuplicate({ url: fixtureUrl, dir, filename: 'archive.rar' });
      expect(check.recorded?.id).toBe(paused.id);

      const plan = planDuplicateAnswer('rename', check);
      expect(plan).toEqual({ kind: 'add', action: 'rename', dir, filename: 'archive.rar' });
      if (plan.kind !== 'add') return;
      const copy = await engine.add({
        url: fixtureUrl,
        dir: plan.dir,
        filename: plan.filename,
        duplicateAction: plan.action,
        allowDuplicate: true,
        startNow: false,
        defer: true,
      });
      expect(copy.filename).toBe('archive (1).rar');
      expect(copy.savePath).toBe(path.join(dir, 'archive (1).rar'));
      expect(paused.filename).toBe('archive.rar');
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('searches the save folder for the file, including numbered copies', async () => {
    const { engine, dir } = await tempEngine();
    try {
      await fsp.writeFile(path.join(dir, 'archive (2).rar'), 'x');
      const copy = await engine.checkDuplicate({ url: 'https://cdn.example.com/archive.rar', dir });
      expect(copy.existing).toBe(false);
      expect(copy.openPath).toBe(path.join(dir, 'archive (2).rar'));
      expect(planDuplicateAnswer('open', copy)).toEqual({ kind: 'open', path: path.join(dir, 'archive (2).rar') });

      // Nothing of it on disk: the click still shows where it belongs.
      const missing = await engine.checkDuplicate({ url: 'https://cdn.example.com/gone.rar', dir });
      expect(missing.openPath).toBe(dir);
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

const SLOW_BODY = Buffer.alloc(8192, 7);

describe('cancel and overwrite never destroy the file on disk', () => {
  let slow: http.Server;
  let slowUrl = '';

  beforeAll(async () => {
    slow = http.createServer(async (_request, response) => {
      response.on('error', () => {});
      response.setHeader('Accept-Ranges', 'bytes');
      response.setHeader('Content-Type', 'application/octet-stream');
      response.setHeader('Content-Disposition', 'attachment; filename="archive.rar"');
      response.setHeader('Content-Length', String(SLOW_BODY.length));
      response.statusCode = 200;
      // Trickle the body so the test can cancel while a download is in flight.
      for (let offset = 0; offset < SLOW_BODY.length; offset += 128) {
        if (response.destroyed || response.writableEnded) return;
        response.write(SLOW_BODY.subarray(offset, offset + 128));
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      response.end();
    });
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', () => resolve()));
    slowUrl = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/archive.rar`;
  });

  afterAll(async () => {
    slow.closeAllConnections?.();
    await new Promise<void>((resolve) => slow.close(() => resolve()));
  });

  it('"إلغاء الأمر" aborts an overwriting download and leaves the old bytes intact', async () => {
    const { engine, dir } = await tempEngine();
    try {
      const existing = path.join(dir, 'archive.rar');
      const original = 'O'.repeat(SLOW_BODY.length + 64);
      await fsp.writeFile(existing, original);

      const job = await engine.add({
        url: slowUrl,
        dir,
        filename: 'archive.rar',
        duplicateAction: 'overwrite',
        allowDuplicate: true,
        startNow: true,
        maxConnections: 1,
      });
      expect(job.savePath).toBe(existing);

      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && !(engine.getJob(job.id)?.downloaded ?? 0)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(engine.getJob(job.id)?.downloaded ?? 0).toBeGreaterThan(0);
      expect(engine.getJob(job.id)?.status).toBe('downloading');

      // The Cancel button: abort the operation and close, never delete.
      await engine.remove(job.id, { deleteFile: false });

      expect(engine.getJob(job.id)).toBeUndefined();
      expect(await fsp.readFile(existing, 'utf8')).toBe(original);
      expect((await fsp.readdir(dir)).filter((name) => name.includes('mobdi-part'))).toEqual([]);
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('an overwrite chosen in the dialog still targets the existing file when the name field was empty', async () => {
    const { engine, dir } = await tempEngine();
    try {
      const existing = path.join(dir, 'archive.rar');
      await fsp.writeFile(existing, 'ORIGINAL');

      // No `filename`: the dialog hands the engine only the decided action.
      const job = await engine.add({
        url: fixtureUrl,
        dir,
        duplicateAction: 'overwrite',
        allowDuplicate: true,
        startNow: true,
      });
      expect(job.filename).toBe('archive.rar');
      expect(job.savePath).toBe(existing);
      await untilDone(engine, job.id);

      expect(await fsp.readFile(existing)).toEqual(BODY);
      expect((await fsp.readdir(dir)).filter((name) => name.endsWith('.rar'))).toEqual(['archive.rar']);
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('opens the file a link match already produced in another folder', async () => {
    const { engine, dir } = await tempEngine();
    try {
      const other = path.join(dir, 'earlier');
      await fsp.mkdir(other, { recursive: true });
      const done = await engine.add({ url: fixtureUrl, dir: other, filename: 'archive.rar', startNow: true });
      await untilDone(engine, done.id);

      const check = await engine.checkDuplicate({ url: fixtureUrl, dir });
      expect(check.existing).toBe(false);
      expect(check.completed?.id).toBe(done.id);
      expect(check.openPath).toBe(path.join(other, 'archive.rar'));
      expect(planDuplicateAnswer('open', check)).toEqual({ kind: 'open', path: path.join(other, 'archive.rar') });
    } finally {
      await engine.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
