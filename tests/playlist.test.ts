import { describe, expect, it } from 'vitest';

import {
  buildFormatPlan,
  clampRetries,
  clampWorkers,
  normalizePrefs,
  overallProgress,
  parsePlaylistUrl,
  retryDelayMs,
  selectableItems,
  uniqueFilename,
  type PlaylistEntry,
  type PlaylistItemState,
} from '../src/core/playlist';
import { PlaylistRunner } from '../src/core/playlist-runner';

const entries: PlaylistEntry[] = [
  { index: 1, videoId: 'aaaaaaaaaaa', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'First', duration: 61, thumbnail: '' },
  { index: 2, videoId: 'bbbbbbbbbbb', url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Second', duration: 62, thumbnail: '' },
  { index: 3, videoId: 'ccccccccccc', url: 'https://www.youtube.com/watch?v=ccccccccccc', title: 'Third', duration: 63, thumbnail: '' },
];

function itemState(overrides: Partial<PlaylistItemState>): PlaylistItemState {
  return {
    index: 1,
    videoId: 'aaaaaaaaaaa',
    url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
    title: 'First',
    duration: 61,
    thumbnail: '',
    status: 'queued',
    filename: 'First.mp4',
    downloaded: 0,
    size: 0,
    speed: 0,
    eta: 0,
    attempts: 0,
    ...overrides,
  };
}

describe('playlist links', () => {
  it('reads a playlist page, a watch link, a share link and a bare id', () => {
    expect(parsePlaylistUrl('https://www.youtube.com/playlist?list=PL1234567890abcdef').playlistId).toBe('PL1234567890abcdef');
    const watch = parsePlaylistUrl('https://www.youtube.com/watch?v=aaaaaaaaaaa&list=PL1234567890abcdef&index=2');
    expect(watch.playlistId).toBe('PL1234567890abcdef');
    expect(watch.videoId).toBe('aaaaaaaaaaa');
    expect(watch.url).toBe('https://www.youtube.com/playlist?list=PL1234567890abcdef');
    expect(parsePlaylistUrl('youtu.be/aaaaaaaaaaa?list=PL1234567890abcdef').playlistId).toBe('PL1234567890abcdef');
    expect(parsePlaylistUrl('m.youtube.com/playlist?list=PL1234567890abcdef').playlistId).toBe('PL1234567890abcdef');
    expect(parsePlaylistUrl('PL1234567890abcdef').url).toBe('https://www.youtube.com/playlist?list=PL1234567890abcdef');
  });

  it('refuses links that are not YouTube playlists', () => {
    expect(() => parsePlaylistUrl('')).toThrow();
    expect(() => parsePlaylistUrl('https://www.youtube.com/watch?v=aaaaaaaaaaa')).toThrow(/playlist id/i);
    expect(() => parsePlaylistUrl('https://vimeo.com/12345')).toThrow(/YouTube/i);
    expect(() => parsePlaylistUrl('https://example.com/playlist?list=PL1234567890abcdef')).toThrow(/YouTube/i);
  });
});

describe('format and quality plan', () => {
  it('caps video quality and keeps the container', () => {
    expect(buildFormatPlan('mp4', '1080')).toEqual({
      kind: 'video',
      ext: 'mp4',
      selector: 'bv*[height<=1080]+ba/b[height<=1080]/b',
    });
    expect(buildFormatPlan('mkv', '2160').selector).toContain('height<=2160');
    expect(buildFormatPlan('mp4', 'best').selector).toBe('bv*+ba/b');
  });

  it('extracts audio for every audio container', () => {
    for (const format of ['mp3', 'm4a', 'opus'] as const) {
      expect(buildFormatPlan(format, '1080')).toEqual({ kind: 'audio', ext: format, selector: 'bestaudio/best' });
    }
  });
});

describe('selection and names', () => {
  it('keeps the playlist order and only the ticked videos', () => {
    expect(selectableItems(entries, ['ccccccccccc', 'aaaaaaaaaaa']).map((item) => item.videoId)).toEqual([
      'aaaaaaaaaaa',
      'ccccccccccc',
    ]);
    expect(selectableItems(entries, [])).toEqual([]);
  });

  it('makes file names unique inside one playlist', () => {
    const taken = new Set<string>();
    expect(uniqueFilename('Same: title/', 'mp4', taken)).toBe('Same title.mp4');
    expect(uniqueFilename('Same: title/', 'mp4', taken)).toBe('Same title (2).mp4');
    expect(uniqueFilename('Same: title/', 'mp4', taken)).toBe('Same title (3).mp4');
  });

  it('clamps the worker and retry limits', () => {
    expect(clampWorkers(0)).toBe(1);
    expect(clampWorkers(99)).toBe(6);
    expect(clampWorkers('4')).toBe(4);
    expect(clampRetries(-3)).toBe(0);
    expect(clampRetries(50)).toBe(6);
    expect(normalizePrefs({ workers: 12, retries: 9, format: 'mp3' }, '/downloads')).toMatchObject({
      workers: 6,
      retries: 6,
      format: 'mp3',
      dir: '/downloads',
    });
  });

  it('backs off exponentially and caps the wait', () => {
    expect(retryDelayMs(1)).toBe(1000);
    expect(retryDelayMs(2)).toBe(2000);
    expect(retryDelayMs(3)).toBe(4000);
    expect(retryDelayMs(20)).toBe(30_000);
  });

  it('reports the playlist progress from finished and running items', () => {
    const progress = overallProgress([
      itemState({ videoId: 'a', status: 'completed', size: 100, downloaded: 100 }),
      itemState({ videoId: 'b', status: 'downloading', size: 100, downloaded: 50, speed: 10 }),
      itemState({ videoId: 'c', status: 'queued', size: 100 }),
    ]);
    expect(progress.total).toBe(3);
    expect(progress.completed).toBe(1);
    expect(progress.active).toBe(1);
    expect(progress.speed).toBe(10);
    expect(Math.round(progress.percent)).toBe(50);
  });
});

describe('playlist workers', () => {
  const environment = () => ({ ytDlpPath: '', ffmpegPath: '', tempRoot: '/tmp/mobdi', defaultDir: '/downloads' });

  it('runs no more items than the configured workers and retries a failure', async () => {
    let active = 0;
    let peak = 0;
    const attempts = new Map<string, number>();
    const runner = new PlaylistRunner({
      environment,
      downloadItem: async (options) => {
        active += 1;
        peak = Math.max(peak, active);
        attempts.set(options.url, (attempts.get(options.url) ?? 0) + 1);
        await new Promise((resolve) => setTimeout(resolve, 25));
        active -= 1;
        // The second video fails once, then succeeds on its retry.
        if (options.url.includes('bbbbbbbbbbb') && (attempts.get(options.url) ?? 0) === 1) {
          throw new Error('transient network error');
        }
        return { savePath: `/downloads/${options.filename}`, size: 1000 };
      },
    });

    runner.start({
      url: 'https://www.youtube.com/playlist?list=PL1234567890abcdef',
      title: 'Playlist',
      items: entries,
      format: 'mp4',
      quality: '1080',
      subtitles: false,
      subfolder: true,
      dir: '/downloads',
      workers: 2,
      retries: 1,
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the queue did not finish')), 8000);
      const check = () => {
        const items = runner.getState().session?.items ?? [];
        if (items.length > 0 && items.every((item) => item.status === 'completed' || item.status === 'error')) {
          clearTimeout(timer);
          resolve();
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    const state = runner.getState();
    expect(peak).toBeLessThanOrEqual(2);
    expect(state.session?.items.every((item) => item.status === 'completed')).toBe(true);
    expect(state.session?.items.find((item) => item.videoId === 'bbbbbbbbbbb')?.attempts).toBe(2);
    expect(state.history).toHaveLength(3);
    await runner.shutdown();
  });

  it('marks an item as failed once the retries are used up', async () => {
    const runner = new PlaylistRunner({
      environment,
      downloadItem: async () => {
        throw new Error('the video is not available in your country');
      },
    });

    runner.start({
      url: 'https://www.youtube.com/playlist?list=PL1234567890abcdef',
      title: 'Playlist',
      items: [entries[0]],
      format: 'mp3',
      quality: 'best',
      subtitles: false,
      subfolder: false,
      dir: '/downloads',
      workers: 1,
      retries: 0,
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the item never settled')), 4000);
      const check = () => {
        const state = runner.getState().session?.items[0];
        if (state && state.status === 'error') {
          clearTimeout(timer);
          resolve();
          return;
        }
        setTimeout(check, 20);
      };
      check();
    });

    const item = runner.getState().session?.items[0];
    expect(item?.status).toBe('error');
    expect(item?.error).toMatch(/not available/i);
    expect(runner.getState().session?.dir).toBe('/downloads');
    await runner.shutdown();
  });

  it('pauses a running item and queues it again on resume', async () => {
    const runner = new PlaylistRunner({
      environment,
      downloadItem: (options) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve({ savePath: '/downloads/x.mp4', size: 10 }), 200);
          options.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          });
        }),
    });

    runner.start({
      url: 'https://www.youtube.com/playlist?list=PL1234567890abcdef',
      title: 'Playlist',
      items: [entries[0]],
      format: 'mp4',
      quality: '720',
      subtitles: false,
      subfolder: false,
      dir: '/downloads',
      workers: 1,
      retries: 0,
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    runner.pause(entries[0].videoId);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(runner.getState().session?.items[0].status).toBe('paused');
    runner.resume(entries[0].videoId);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(runner.getState().session?.items[0].status).toBe('completed');
    await runner.shutdown();
  });
});
