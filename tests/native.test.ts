import { describe, expect, it } from 'vitest';

import { decodeFrames, encodeFrame, handleNativeMessage, type NativeBridgeTarget } from '../src/electron/native-host';

function target(): NativeBridgeTarget {
  return {
    add: async () => ({ id: 'file-job' }),
    addStream: async (payload) => ({ id: `stream-${payload.format ?? 'mp4'}-${payload.variantUrl ?? 'best'}` }),
    probeStream: async (url) => ({
      kind: 'hls',
      url,
      live: false,
      duration: 0,
      variants: [{ id: 'v', url, kind: 'video', bandwidth: 0, width: 0, height: 0, frameRate: 0, codecs: '', label: 'test' }],
    }),
    status: async () => ({ active: 1, queued: 2, total: 3 }),
    probeVideoPage: async (url) => ({ url, title: 't', formats: [{ id: '137+140' }], subtitles: [] }),
    openVideoPage: async ({ url, formatId }) => ({ url, formatId, opened: true }),
    downloadSubtitles: async ({ url, lang }) => ({ savePath: `${url}#${lang}.srt`, size: 128 }),
    extensions: async () => ['MP4', 'NRG'],
  };
}

describe('native messaging host', () => {
  it('round-trips length-prefixed frames', () => {
    const a = encodeFrame({ id: 1, type: 'ping' });
    const b = encodeFrame({ id: 2, type: 'add', url: 'https://example.com/a.zip' });
    const { messages, rest } = decodeFrames(Buffer.concat([a, b]));
    expect(messages).toEqual([
      { id: 1, type: 'ping' },
      { id: 2, type: 'add', url: 'https://example.com/a.zip' },
    ]);
    expect(rest.length).toBe(0);
  });

  it('maps extension messages onto bridge calls', async () => {
    const host = target();
    const add = await handleNativeMessage(
      { id: 7, type: 'add', url: 'https://example.com/a.zip', cookie: 'sid=1', userAgent: 'UA' },
      host,
    );
    expect(add).toEqual({ id: 7, ok: true, jobId: 'file-job', kind: 'file' });

    const stream = await handleNativeMessage(
      { id: 8, type: 'addStream', url: 'https://example.com/master.m3u8', format: 'mkv', variantUrl: 'video-v2' },
      host,
    );
    expect(stream.jobId).toBe('stream-mkv-video-v2');

    const probe = await handleNativeMessage({ id: 9, type: 'probeStream', url: 'https://example.com/master.m3u8' }, host);
    expect((probe.probe as { kind: string }).kind).toBe('hls');

    const status = await handleNativeMessage({ id: 10, type: 'status' }, host);
    expect(status.status).toEqual({ active: 1, queued: 2, total: 3 });

    const video = await handleNativeMessage(
      { id: 12, type: 'openVideo', url: 'https://www.tiktok.com/@user/video/1' },
      host,
    );
    expect(video.ok).toBe(true);
    expect((video.opened as { opened: boolean }).opened).toBe(true);

    const qualities = await handleNativeMessage({ id: 13, type: 'probeVideo', url: 'https://youtu.be/x' }, host);
    expect((qualities.probe as { formats: unknown[] }).formats.length).toBe(1);

    const picked = await handleNativeMessage(
      { id: 14, type: 'openVideo', url: 'https://youtu.be/x', formatId: '137+140' },
      host,
    );
    expect((picked.opened as { formatId?: string }).formatId).toBe('137+140');
  });

  it('reports unknown message types without throwing', async () => {
    const answer = await handleNativeMessage({ id: 11, type: 'nope' }, target());
    expect(answer.ok).toBe(false);
    expect(String(answer.error)).toMatch(/unknown message/);
  });
});
