import { describe, expect, it } from 'vitest';

import {
  defaultGrabberOptions,
  extractLinks,
  matchesGrabberFilters,
  normalizeGrabber,
} from '../src/core/grabber';
import type { GrabberItem, GrabberOptions } from '../src/core/types';

const HTML = `
  <html><body>
    <a href="/files/a.zip">a</a>
    <a href="sub/page.html">sub</a>
    <img src="https://cdn.example.com/pic.png" />
    <a href="#top">top</a>
    <a href="javascript:void(0)">x</a>
    <a href="mailto:info@example.com">mail</a>
    <div style="background:url('bg.jpg')"></div>
  </body></html>
`;

function options(patch: Partial<GrabberOptions> = {}): GrabberOptions {
  return { ...defaultGrabberOptions(), ...patch };
}

function item(patch: Partial<GrabberItem> = {}): GrabberItem {
  return {
    url: 'https://example.com/file.zip',
    from: 'https://example.com/',
    kind: 'file',
    extension: 'ZIP',
    size: 0,
    external: false,
    depth: 0,
    ...patch,
  };
}

describe('site grabber helpers', () => {
  it('extracts and resolves absolute links only once', () => {
    const links = extractLinks(HTML, 'https://example.com/dir/index.html');
    expect(links).toContain('https://example.com/files/a.zip');
    expect(links).toContain('https://example.com/dir/sub/page.html');
    expect(links).toContain('https://cdn.example.com/pic.png');
    expect(links).toContain('https://example.com/dir/bg.jpg');
    expect(links.some((link) => link.startsWith('javascript:') || link.startsWith('mailto:'))).toBe(false);
    expect(links).toHaveLength(new Set(links).size);
  });

  it('applies extension, wildcard and size filters', () => {
    const onlyImages = options({ includeExtensions: ['PNG', 'JPG'] });
    expect(matchesGrabberFilters(item({ extension: 'PNG' }), onlyImages)).toBe(true);
    expect(matchesGrabberFilters(item({ extension: 'ZIP' }), onlyImages)).toBe(false);

    const excluded = options({ excludeExtensions: ['ZIP'] });
    expect(matchesGrabberFilters(item(), excluded)).toBe(false);

    const wildcard = options({ includeWildcards: '*/setup-*.exe' });
    expect(matchesGrabberFilters(item({ url: 'https://example.com/setup-1.exe', extension: 'EXE' }), wildcard)).toBe(true);
    expect(matchesGrabberFilters(item({ url: 'https://example.com/other.exe', extension: 'EXE' }), wildcard)).toBe(false);

    const sized = options({ minSize: 1000, maxSize: 2000 });
    expect(matchesGrabberFilters(item({ size: 1500 }), sized)).toBe(true);
    expect(matchesGrabberFilters(item({ size: 500 }), sized)).toBe(false);
    expect(matchesGrabberFilters(item({ size: 5000 }), sized)).toBe(false);
  });

  it('keeps pages regardless of file filters and loads preset extensions', () => {
    const preset = normalizeGrabber({ preset: 'images' });
    expect(preset.includeExtensions).toContain('PNG');
    expect(matchesGrabberFilters(item({ kind: 'page' }), normalizeGrabber({ preset: 'images', excludeExtensions: ['HTML'] }))).toBe(true);
  });

  it('normalizes depth, size and preset bounds', () => {
    const normalized = normalizeGrabber({ internalDepth: 99, externalDepth: -1, minSize: -5, maxSize: 10, preset: 'media' });
    expect(normalized.internalDepth).toBe(10);
    expect(normalized.externalDepth).toBe(0);
    expect(normalized.minSize).toBe(0);
    expect(normalized.maxSize).toBe(10);
    expect(normalized.saveMode).toBe('flat');
  });
});
