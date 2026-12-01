import { describe, expect, it } from 'vitest';

import { parseCliArgs } from '../src/core/cli';

describe('CLI arguments', () => {
  it('reads URL, folder, name, queue and actions', () => {
    const args = parseCliArgs([
      'Mobdi.exe',
      '--url=https://example.com/a.zip',
      '--save="D:\Media"',
      '--filename=clip.mp4',
      '--queue=sync',
      '--start',
      '--shutdown',
    ]);
    expect(args.url).toBe('https://example.com/a.zip');
    expect(args.save).toBe('D:\Media');
    expect(args.filename).toBe('clip.mp4');
    expect(args.queue).toBe('sync');
    expect(args.start).toBe(true);
    expect(args.shutdown).toBe(true);
  });

  it('accepts positional URLs and stream flags', () => {
    const args = parseCliArgs(['electron.exe', '.', 'https://example.com/master.m3u8', '--stream', '--format=mkv', '--exit']);
    expect(args.url).toBe('https://example.com/master.m3u8');
    expect(args.stream).toBe(true);
    expect(args.format).toBe('mkv');
    expect(args.exit).toBe(true);
  });

  it('ignores Electron/Chromium internal flags', () => {
    const args = parseCliArgs(['Mobdi.exe', '--mobdi-startup', '--remote-debugging-port=9223', '--mobdi-bridge=http://127.0.0.1:1']);
    expect(args.url).toBeUndefined();
    expect(args.start).toBe(false);
  });

  it('shows help', () => {
    expect(parseCliArgs(['Mobdi.exe', '--help']).help).toBe(true);
  });
});
