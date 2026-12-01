import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { defaultOptions, defaultTempDir, normalizeOptions } from '../src/core/options';

describe('download folders', () => {
  it('gives every category its own folder below Downloads', () => {
    const root = path.join(os.homedir(), 'Downloads');
    const dirs = defaultOptions().saveTo.categoryDirs;
    expect(dirs.general).toBe(root);
    expect(dirs.programs).toBe(path.join(root, 'Programs'));
    expect(dirs.video).toBe(path.join(root, 'Video'));
    expect(dirs.compressed).toBe(path.join(root, 'Compressed'));
    expect(dirs.music).toBe(path.join(root, 'Music'));
    expect(dirs.documents).toBe(path.join(root, 'Documents'));
    expect(dirs.other).toBe(path.join(root, 'Other'));
  });

  it('splits an old flat configuration once', () => {
    const root = 'C:\\Users\\Medo\\Downloads';
    const flat = Object.fromEntries(
      ['compressed', 'documents', 'music', 'programs', 'video', 'general', 'other'].map((id) => [id, root]),
    );
    const options = normalizeOptions({ saveTo: { categoryDirs: flat } } as never, root);
    expect(options.saveTo.categoryDirs.general).toBe(root);
    expect(options.saveTo.categoryDirs.video).toBe(path.join(root, 'Video'));
    expect(options.saveTo.categoryDirs.programs).toBe(path.join(root, 'Programs'));
  });

  it('keeps explicit per-category folders', () => {
    const options = normalizeOptions(
      { saveTo: { categoryDirs: { general: 'D:\\Downloads', programs: 'D:\\Apps' } } } as never,
      'D:\\Downloads',
    );
    expect(options.saveTo.categoryDirs.programs).toBe('D:\\Apps');
    expect(options.saveTo.categoryDirs.video).toBe(path.join('D:\\Downloads', 'Video'));
  });

  it('moves the legacy Temp\\mobdi folder to LOCALAPPDATA', () => {
    const legacy = path.join(os.tmpdir(), 'mobdi');
    const options = normalizeOptions({ saveTo: { tempDir: legacy } } as never);
    expect(options.saveTo.tempDir).toBe(defaultTempDir());
  });
});
