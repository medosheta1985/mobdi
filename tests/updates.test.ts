import { describe, expect, it } from 'vitest';

import { defaultOptions } from '../src/core/options';
import { compareVersions, isNewerVersion, parseUpdateManifest } from '../src/core/updates';

describe('update manifest', () => {
  it('ships an enabled GitHub release feed by default', () => {
    const options = defaultOptions();
    expect(options.general.updateUrl).toContain('api.github.com');
    expect(options.general.updateAuto).toBe(true);
  });

  it('parses a GitHub latest-release payload', () => {
    const digest = 'b'.repeat(64);
    const manifest = parseUpdateManifest(
      JSON.stringify({
        tag_name: 'v1.2.0',
        body: 'release notes',
        assets: [
          { name: 'Mobdi-Setup-1.2.0.exe.blockmap', browser_download_url: 'https://github.com/x/y/releases/download/v1.2.0/a.blockmap' },
          {
            name: 'Mobdi-Setup-1.2.0.exe',
            browser_download_url: 'https://github.com/x/y/releases/download/v1.2.0/Mobdi-Setup-1.2.0.exe',
            digest: `sha256:${digest}`,
          },
        ],
      }),
    );
    expect(manifest).toEqual({
      version: '1.2.0',
      url: 'https://github.com/x/y/releases/download/v1.2.0/Mobdi-Setup-1.2.0.exe',
      notes: 'release notes',
      sha256: digest,
    });
  });

  it('rejects a GitHub release without an installer asset', () => {
    expect(
      parseUpdateManifest(JSON.stringify({ tag_name: 'v1.2.0', assets: [{ name: 'notes.txt', browser_download_url: 'https://x/y.txt' }] })),
    ).toBeNull();
  });

  it('parses a valid feed entry', () => {
    const manifest = parseUpdateManifest(
      JSON.stringify({
        version: '1.2.3',
        url: 'https://example.com/Mobdi-Setup-1.2.3.exe',
        notes: 'أصلح كذا',
        sha256: 'a'.repeat(64),
      }),
    );
    expect(manifest).toEqual({
      version: '1.2.3',
      url: 'https://example.com/Mobdi-Setup-1.2.3.exe',
      notes: 'أصلح كذا',
      sha256: 'a'.repeat(64),
    });
  });

  it('strips a leading v from the version', () => {
    expect(parseUpdateManifest(JSON.stringify({ version: 'v1.0.1', url: 'https://x/y.exe' }))?.version).toBe('1.0.1');
  });

  it('rejects broken or unsafe manifests', () => {
    expect(parseUpdateManifest('not json')).toBeNull();
    expect(parseUpdateManifest(JSON.stringify({ version: '1.0.1' }))).toBeNull();
    expect(parseUpdateManifest(JSON.stringify({ version: '1.0.1', url: 'file:///C:/setup.exe' }))).toBeNull();
    expect(parseUpdateManifest(JSON.stringify({ version: 'latest', url: 'https://x/y.exe' }))).toBeNull();
  });
});

describe('version comparison', () => {
  it('orders versions numerically, not as text', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('v1.0.0', '1.0')).toBe(0);
    expect(isNewerVersion('1.0.0', '1.0.1')).toBe(true);
    expect(isNewerVersion('1.0.1', '1.0.1')).toBe(false);
    expect(isNewerVersion('1.2.0', '1.10.0')).toBe(true);
  });
});
