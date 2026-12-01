import { describe, expect, it } from 'vitest';

import { detectCategory } from '../src/core/categories';
import { decodeFilenameFromUrl, parseContentDisposition, sanitizeFilename } from '../src/core/filename';
import { orderedSegments, planSegments, segRemaining, splitSegment, sumDownloaded } from '../src/core/segments';

describe('segments', () => {
  it('covers the whole file exactly once', () => {
    const size = 10_000_000;
    const segments = planSegments(size, 8);
    expect(segments.length).toBe(8);
    expect(segments[0].start).toBe(0);
    expect(segments[segments.length - 1].end).toBe(size - 1);
    for (let index = 1; index < segments.length; index += 1) {
      expect(segments[index].start).toBe(segments[index - 1].end + 1);
    }
    const covered = segments.reduce((total, seg) => total + (seg.end - seg.start + 1), 0);
    expect(covered).toBe(size);
  });

  it('limits the connection count for small files', () => {
    expect(planSegments(300_000, 32).length).toBe(1);
    expect(planSegments(600_000, 32).length).toBe(2);
    expect(planSegments(0, 8)).toEqual([{ index: 0, start: 0, end: -1, downloaded: 0, status: 'pending' }]);
  });

  it('clamps the requested connection count', () => {
    const segments = planSegments(200 * 1024 * 1024, 128);
    expect(segments.length).toBe(32);
  });

  it('splits the remaining range in half without gaps', () => {
    const [seg] = planSegments(8 * 1024 * 1024, 1);
    seg.downloaded = 1024 * 1024;
    const tail = splitSegment(seg, 1024 * 1024);
    expect(tail).not.toBeNull();
    expect(tail!.start).toBe(seg.end + 1);
    expect(tail!.end).toBe(8 * 1024 * 1024 - 1);
    expect(seg.end).toBe(seg.start + seg.downloaded + Math.floor((8 * 1024 * 1024 - 1024 * 1024) / 2) - 1);
    expect(segRemaining(seg) + segRemaining(tail!)).toBe(8 * 1024 * 1024 - 1024 * 1024);
  });

  it('refuses to split a range that is too small', () => {
    const [seg] = planSegments(300 * 1024, 1);
    expect(splitSegment(seg)).toBeNull();
  });

  it('orders re-split segments by byte offset, not by the index they were given', () => {
    const segments = planSegments(8 * 1024 * 1024, 2);
    // The first range gets a tail: it receives the next free index (2) while its
    // bytes belong between range 0 and range 1.
    const tail = splitSegment(segments[0], 1024 * 1024)!;
    tail.index = 2;
    segments.push(tail);

    const ordered = orderedSegments(segments);
    expect(ordered.map((seg) => seg.index)).toEqual([0, 2, 1]);
    expect(ordered[0].start).toBe(0);
    expect(ordered[1].start).toBe(ordered[0].end + 1);
    expect(ordered[2].start).toBe(ordered[1].end + 1);
    expect(ordered[2].end).toBe(8 * 1024 * 1024 - 1);
  });

  it('sums downloaded bytes across segments', () => {
    const segments = planSegments(2_000_000, 4);
    segments[0].downloaded = 1000;
    segments[2].downloaded = 250;
    expect(sumDownloaded(segments)).toBe(1250);
  });
});

describe('filename handling', () => {
  it('strips characters that are illegal on Windows', () => {
    expect(sanitizeFilename('a<b>c:d"e/f\\g|h?i*j.zip')).toBe('a_b_c_d_e_f_g_h_i_j.zip');
  });

  it('trims trailing dots and spaces', () => {
    expect(sanitizeFilename('report. . . ')).toBe('report');
  });

  it('protects reserved device names', () => {
    expect(sanitizeFilename('CON.txt')).toBe('_CON.txt');
  });

  it('keeps the extension when truncating long names', () => {
    const long = `${'x'.repeat(400)}.iso`;
    const safe = sanitizeFilename(long);
    expect(safe.length).toBeLessThanOrEqual(180);
    expect(safe.endsWith('.iso')).toBe(true);
  });

  it('decodes percent-encoded Arabic names from the URL', () => {
    const url = 'https://example.com/files/%D9%85%D8%A8%D8%AF%D8%B9%20%D8%AA%D8%B3%D8%AA.zip?token=1';
    expect(decodeFilenameFromUrl(url)).toBe('مبدع تست.zip');
  });

  it('falls back when the URL has no useful path', () => {
    expect(decodeFilenameFromUrl('https://example.com/')).toBe('download');
  });

  it('parses RFC 5987 content-disposition', () => {
    const header = "attachment; filename=\"fallback.zip\"; filename*=UTF-8''%D9%85%D9%84%D9%81%20%D8%AC%D8%AF%D9%8A%D8%AF.rar";
    expect(parseContentDisposition(header)).toBe('ملف جديد.rar');
  });

  it('parses a quoted content-disposition filename', () => {
    expect(parseContentDisposition('attachment; filename="Mobdi Setup 1.0.exe"')).toBe('Mobdi Setup 1.0.exe');
  });

  it('returns null when the header has no filename', () => {
    expect(parseContentDisposition('inline')).toBeNull();
    expect(parseContentDisposition(null)).toBeNull();
  });
});

describe('categories', () => {
  it('detects categories by extension', () => {
    expect(detectCategory('track.mp3')).toBe('music');
    expect(detectCategory('movie.MKV')).toBe('video');
    expect(detectCategory('setup.exe')).toBe('programs');
    expect(detectCategory('report.pdf')).toBe('documents');
    expect(detectCategory('archive.7z')).toBe('compressed');
    expect(detectCategory('mystery.xyz')).toBe('other');
  });

  it('falls back to the content type', () => {
    expect(detectCategory('stream', 'audio/mpeg')).toBe('music');
    expect(detectCategory('stream', 'video/mp4')).toBe('video');
    expect(detectCategory('stream', 'application/zip')).toBe('compressed');
  });
});
