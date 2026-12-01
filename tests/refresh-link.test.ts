import { describe, expect, it } from 'vitest';

import { hostOf, isRefreshLink, linkFileNames, siteOf } from '../src/core/refresh-link';

const wait = {
  filename: 'The_Awakener_Battle_Tendency_--_fitgirl-repacks.site_--_.part01.rar',
  hosts: ['dl.fuckingfast.co', 'paste.fitgirl-repacks.site'],
};

describe('refresh link matching', () => {
  it('reads the host and the names a token link advertises', () => {
    const url =
      'https://dl.fuckingfast.co/dl/MzE0dWDeSS4_RJkh?token=abc#The_Awakener_Battle_Tendency_--_fitgirl-repacks.site_--_.part01.rar';
    expect(hostOf(url)).toBe('dl.fuckingfast.co');
    expect(linkFileNames(url)).toContain('The_Awakener_Battle_Tendency_--_fitgirl-repacks.site_--_.part01.rar');
  });

  it('accepts a new token link whose file name sits only in the fragment', () => {
    const url =
      'https://dl.fuckingfast.co/dl/2c56c2-9d0bb2b#The_Awakener_Battle_Tendency_--_fitgirl-repacks.site_--_.part01.rar';
    expect(isRefreshLink(wait, url)).toBe(true);
  });

  it('accepts a percent-encoded fragment name', () => {
    const url = 'https://dl.fuckingfast.co/dl/abc#The_Awakener%20Battle%20Tendency.rar';
    expect(isRefreshLink({ filename: 'The_Awakener Battle Tendency.rar', hosts: [] }, url)).toBe(true);
  });

  it('accepts a link that names the file in the path', () => {
    const url = 'https://dl.fuckingfast.co/files/The_Awakener_Battle_Tendency_--_fitgirl-repacks.site_--_.part01.rar';
    expect(isRefreshLink(wait, url)).toBe(true);
  });

  it('accepts a link from one of the download hosts even when it is renamed', () => {
    expect(isRefreshLink(wait, 'https://dl.fuckingfast.co/dl/something-else')).toBe(true);
  });

  it('treats sibling nodes and the bare site as the same place', () => {
    expect(siteOf('fs1.filekeeper.net')).toBe('filekeeper.net');
    expect(siteOf('fuckingfast.co')).toBe('fuckingfast.co');
    expect(isRefreshLink({ filename: 'other.zip', hosts: ['fs2.filekeeper.net'] }, 'https://fs1.filekeeper.net/d/token')).toBe(true);
    expect(isRefreshLink({ filename: 'other.zip', hosts: ['filekeeper.net'] }, 'https://files.filekeeper.net/d/token')).toBe(true);
  });

  it('does not accept a look-alike domain that only contains the site name', () => {
    expect(isRefreshLink({ filename: 'other.zip', hosts: ['filekeeper.net'] }, 'https://filekeeper.net.evil.example/x')).toBe(false);
    expect(isRefreshLink({ filename: 'other.zip', hosts: ['fuckingfast.co'] }, 'https://evil-fuckingfast.co/x')).toBe(false);
  });

  it('rejects a link from another host that names another file', () => {
    expect(isRefreshLink(wait, 'https://example.com/other.zip')).toBe(false);
  });

  it('rejects non-http values and unparsable addresses', () => {
    expect(isRefreshLink(wait, 'file:///C:/temp/a.rar')).toBe(false);
    expect(isRefreshLink(wait, 'not a url')).toBe(false);
    expect(isRefreshLink({ filename: '', hosts: ['dl.fuckingfast.co'] }, 'not a url')).toBe(false);
  });

  it('matches the file name case-insensitively', () => {
    expect(isRefreshLink(wait, 'https://dl.fuckingfast.co/dl/x#the_awakener_battle_tendency_--_fitgirl-repacks.site_--_.part01.RAR')).toBe(true);
  });
});
