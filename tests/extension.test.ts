import { describe, expect, it } from 'vitest';

import {
  bestVariants,
  buildAddRequest,
  bypassActive,
  fileExtensionOf,
  mergeExtensions,
  modifierPressed,
  shouldIntercept,
  shouldSuppressNativeDialog,
} from '../extension/src/protocol';

const config = { interceptDownloads: true, extensions: 'MP4, PDF, ZIP' };

describe('browser extension detection', () => {
  it('adds the app file types to the browser list once', () => {
    expect(mergeExtensions('MP4, PDF', ['mkv', '.NRG', 'pdf', ''])).toBe('MP4,PDF,MKV,NRG');
    expect(mergeExtensions('MP4,PDF', ['MKV'])).toBe('MP4,PDF,MKV');
    expect(mergeExtensions('A', ['a'])).toBe('A');
    expect(shouldIntercept({ url: 'https://example.com/game.nrg' }, { ...config, extensions: 'MP4,NRG' })).toBe(true);
  });

  it('matches configured extensions regardless of case', () => {
    expect(fileExtensionOf('https://example.com/Movie.MKV?token=1')).toBe('MKV');
    expect(shouldIntercept({ url: 'https://example.com/a.pdf' }, config)).toBe(true);
    expect(shouldIntercept({ url: 'https://example.com/a.pdf' }, { ...config, interceptDownloads: false })).toBe(false);
    expect(shouldIntercept({ url: 'https://example.com/a.png' }, config)).toBe(false);
  });

  it('matches Content-Disposition and media MIME types', () => {
    expect(shouldIntercept({ url: 'https://example.com/get?id=4', disposition: 'attachment; filename="x.bin"' }, config)).toBe(true);
    expect(shouldIntercept({ url: 'https://example.com/play', mime: 'video/mp4' }, config)).toBe(true);
  });

  it('builds the native handoff payload with request context', () => {
    const payload = buildAddRequest({ url: 'https://example.com/a.zip', filename: 'a.zip' }, 'sid=abc', 'Mozilla/5.0');
    expect(payload.type).toBe('add');
    expect(payload.url).toBe('https://example.com/a.zip');
    expect(payload.filename).toBe('a.zip');
    expect(payload.headers).toEqual({ Cookie: 'sid=abc', 'User-Agent': 'Mozilla/5.0' });
  });

  it('forwards Referer, page URL and Authorization captured before the download', () => {
    const payload = buildAddRequest(
      {
        url: 'https://cdn.example.com/clip.mp4',
        filename: 'clip.mp4',
        referer: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        pageUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        authorization: 'Bearer secret',
      },
      'sid=abc',
      'Mozilla/5.0',
    );
    expect(payload.referer).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(payload.pageUrl).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(payload.headers).toEqual({
      Cookie: 'sid=abc',
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      Authorization: 'Bearer secret',
      // Signed media links are bound to the session that requested them.
      Origin: 'https://www.youtube.com',
    });
  });

  it('suppresses the native dialog only while enabled, matching and not bypassed', () => {
    const meta = { url: 'https://example.com/a.mp4', mime: 'video/mp4' };
    const suppression = { ...config, enabled: true, suppressNativeDialog: true };
    expect(shouldSuppressNativeDialog(meta, suppression)).toBe(true);
    expect(shouldSuppressNativeDialog(meta, suppression, true)).toBe(false);
    expect(shouldSuppressNativeDialog(meta, { ...suppression, enabled: false })).toBe(false);
    expect(shouldSuppressNativeDialog(meta, { ...suppression, suppressNativeDialog: false })).toBe(false);
    expect(shouldSuppressNativeDialog({ url: 'https://example.com/a.png' }, suppression)).toBe(false);
    const page = { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };
    expect(shouldSuppressNativeDialog(page, suppression)).toBe(false);
  });

  it('honours the configured bypass modifier for a moment only', () => {
    expect(modifierPressed('alt', { altKey: true })).toBe(true);
    expect(modifierPressed('alt', { ctrlKey: true })).toBe(false);
    expect(modifierPressed('ctrl', { ctrlKey: true })).toBe(true);
    expect(modifierPressed('shift', { shiftKey: true })).toBe(true);
    expect(modifierPressed('none', { altKey: true, ctrlKey: true, shiftKey: true })).toBe(false);
    expect(bypassActive(1500, 1000)).toBe(true);
    expect(bypassActive(900, 1000)).toBe(false);
  });

  it('picks the highest video and audio rendition', () => {
    const best = bestVariants([
      { id: 'v1', kind: 'video', height: 720, bandwidth: 2000 },
      { id: 'v2', kind: 'video', height: 1080, bandwidth: 4000 },
      { id: 'a1', kind: 'audio', bandwidth: 128 },
    ]);
    expect(best.video?.id).toBe('v2');
    expect(best.audio?.id).toBe('a1');
  });
});
