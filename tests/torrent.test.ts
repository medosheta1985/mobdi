import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';

import {
  activeLimits,
  buildMagnet,
  decodeBencode,
  encodeBencode,
  etaOf,
  fileSelection,
  isIpBlocked,
  normalizeInfoHash,
  normalizeTorrentSettings,
  parseFileSelection,
  parseIpFilter,
  parseMagnet,
  parseTorrentFile,
  planQueue,
  ratioOf,
  seedingReached,
  selectedFileIndexes,
  DEFAULT_TORRENT_SETTINGS,
  type TorrentFile,
} from '../src/core/torrent';

const HEX = 'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c';

function files(list: [string, number, boolean?][]): TorrentFile[] {
  return list.map(([path, length, selected], index) => ({
    index: index + 1,
    path,
    length,
    completedLength: 0,
    selected: selected ?? true,
    priority: 'normal',
  }));
}

/** A minimal single-file torrent, built with our own encoder. */
function singleFileTorrent(): Buffer {
  const info = encodeBencode({
    'name': 'ubuntu.iso',
    'piece length': 16384,
    'pieces': Buffer.alloc(40),
    'length': 4096,
  });
  return encodeBencode({
    announce: 'udp://tracker.example:6969/announce',
    'announce-list': [['udp://tracker.example:6969/announce', 'http://tracker.example/announce']],
    comment: 'test torrent',
    'created by': 'mobdi-tests',
    'creation date': 1_700_000_000,
    info: decodeBencode(info) as never,
  });
}

describe('magnet links', () => {
  it('parses an xt, dn and tracker list', () => {
    const parsed = parseMagnet(`magnet:?xt=urn:btih:${HEX.toUpperCase()}&dn=Big%20Buck%20Bunny&tr=udp%3A%2F%2Ft.example%3A6969&tr=http%3A%2F%2Ft2.example%2Fa`);
    expect(parsed).not.toBeNull();
    expect(parsed?.infoHash).toBe(HEX);
    expect(parsed?.name).toBe('Big Buck Bunny');
    expect(parsed?.trackers).toEqual(['udp://t.example:6969', 'http://t2.example/a']);
  });

  it('accepts a base32 infohash and rejects malformed links', () => {
    const base32 = '3WBFL3G4PSSV7MF37AJSHWDQMLNR63I4';
    expect(parseMagnet(`magnet:?xt=urn:btih:${base32}`)?.infoHash).toBe(HEX);
    expect(parseMagnet('https://example.com/file.torrent')).toBeNull();
    expect(parseMagnet('magnet:?dn=name-only')).toBeNull();
    expect(normalizeInfoHash('not-a-hash')).toBeNull();
  });

  it('builds a magnet that round-trips through the parser', () => {
    const magnet = buildMagnet(HEX, 'My File', ['udp://tracker.example:6969']);
    const parsed = parseMagnet(magnet);
    expect(parsed?.infoHash).toBe(HEX);
    expect(parsed?.name).toBe('My File');
    expect(parsed?.trackers).toEqual(['udp://tracker.example:6969']);
  });
});

describe('.torrent parsing', () => {
  it('reads metadata, files, trackers and the info-hash', () => {
    const parsed = parseTorrentFile(singleFileTorrent());
    expect(parsed.meta.name).toBe('ubuntu.iso');
    expect(parsed.meta.pieces).toBe(2);
    expect(parsed.meta.pieceLength).toBe(16384);
    expect(parsed.meta.comment).toBe('test torrent');
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0].length).toBe(4096);
    expect(parsed.trackers).toContain('http://tracker.example/announce');
    // The hash must be the SHA-1 of the raw `info` dictionary.
    const raw = singleFileTorrent();
    const infoBytes = raw.subarray(raw.indexOf('4:infod') + 6, raw.length - 1);
    expect(parsed.meta.infoHash).toBe(crypto.createHash('sha1').update(infoBytes).digest('hex'));
  });

  it('rejects data that is not a torrent', () => {
    expect(() => parseTorrentFile(Buffer.from('hello world'))).toThrow();
    expect(() => parseTorrentFile(Buffer.alloc(0))).toThrow();
  });
});

describe('file selection', () => {
  it('writes aria2 select-file specs with ranges', () => {
    expect(fileSelection(files([['a', 1], ['b', 1], ['c', 1]]))).toBe('all');
    expect(fileSelection(files([['a', 1], ['b', 1], ['c', 1], ['d', 1, false]]))).toBe('1-3');
    expect(fileSelection(files([['a', 1], ['b', 1, false], ['c', 1, false], ['d', 1], ['e', 1, false], ['f', 1]]))).toBe('1,4,6');
  });

  it('reads a spec back into checkboxes', () => {
    expect(parseFileSelection('1,3-4', 5)).toEqual([true, false, true, true, false]);
    expect(parseFileSelection('all', 3)).toEqual([true, true, true]);
    expect(parseFileSelection('', 2)).toEqual([true, true]);
    expect(selectedFileIndexes(files([['a', 1], ['b', 1, false], ['c', 1]]))).toEqual([1, 3]);
  });
});

describe('queue planning', () => {
  const settings = { ...DEFAULT_TORRENT_SETTINGS, maxActiveDownloads: 2, maxActiveTorrents: 3 };

  it('starts queued torrents until the download limit is reached', () => {
    const plan = planQueue(
      [
        { id: 'a', status: 'downloading' },
        { id: 'b', status: 'queued' },
        { id: 'c', status: 'queued' },
        { id: 'd', status: 'queued' },
      ],
      settings,
    );
    expect(plan.start).toEqual(['b']);
    expect(plan.pause).toEqual([]);
  });

  it('leaves user-paused torrents alone and pauses the overflow', () => {
    const plan = planQueue(
      [
        { id: 'a', status: 'downloading' },
        { id: 'b', status: 'paused' },
        { id: 'c', status: 'downloading' },
        { id: 'd', status: 'downloading' },
      ],
      settings,
    );
    expect(plan.start).toEqual([]);
    expect(plan.pause).toEqual(['d']);
  });

  it('seeding torrents only count against maxActiveTorrents', () => {
    const plan = planQueue(
      [
        { id: 'seed', status: 'seeding' },
        { id: 'dl', status: 'downloading' },
        { id: 'next', status: 'queued' },
      ],
      settings,
    );
    expect(plan.start).toEqual(['next']);
  });
});

describe('bandwidth, ratios and goals', () => {
  it('uses the alternate profile while it is enabled', () => {
    const settings = { ...DEFAULT_TORRENT_SETTINGS, downloadLimit: 1000, uploadLimit: 500, altDownloadLimit: 100, altUploadLimit: 50 };
    expect(activeLimits(settings)).toEqual({ download: 1000, upload: 500 });
    expect(activeLimits({ ...settings, altEnabled: true })).toEqual({ download: 100, upload: 50 });
  });

  it('computes ratio and ETA', () => {
    expect(ratioOf(1500, 1000)).toBe(1.5);
    expect(ratioOf(10, 0)).toBe(0);
    expect(etaOf(1000, 400, 100)).toBe(6);
    expect(etaOf(1000, 1000, 100)).toBe(0);
    expect(etaOf(1000, 100, 0)).toBe(0);
  });

  it('stops seeding at the ratio or time goal', () => {
    const torrent = { status: 'seeding' as const, ratio: 1.6, completedAt: Date.now() - 11 * 60_000 };
    expect(seedingReached(torrent, { seedRatio: 1.5, seedTimeMinutes: 0 })).toBe(true);
    expect(seedingReached({ ...torrent, ratio: 0.2 }, { seedRatio: 1.5, seedTimeMinutes: 0 })).toBe(false);
    expect(seedingReached({ ...torrent, ratio: 0.2 }, { seedRatio: 0, seedTimeMinutes: 10 })).toBe(true);
    expect(seedingReached({ ...torrent, status: 'downloading' }, { seedRatio: 0, seedTimeMinutes: 10 })).toBe(false);
  });
});

describe('ip filter', () => {
  it('parses CIDR and ranged entries and matches addresses', () => {
    const ranges = parseIpFilter('10.0.0.0/8\n192.168.1.10-192.168.1.20 # local\n');
    expect(ranges).toHaveLength(2);
    expect(isIpBlocked('10.5.5.5', ranges)).toBe(true);
    expect(isIpBlocked('192.168.1.15', ranges)).toBe(true);
    expect(isIpBlocked('192.168.1.21', ranges)).toBe(false);
    expect(isIpBlocked('8.8.8.8', ranges)).toBe(false);
    expect(isIpBlocked('::ffff:10.1.1.1', ranges)).toBe(true);
  });
});

describe('settings', () => {
  it('clamps numbers and rejects unknown enum values', () => {
    const settings = normalizeTorrentSettings({ listenPort: 99, maxActiveDownloads: 500, encryption: 'bogus', theme: 'neon', seedRatio: -2 }, '/downloads');
    expect(settings.listenPort).toBe(1024);
    expect(settings.maxActiveDownloads).toBe(50);
    expect(settings.encryption).toBe('allow');
    expect(settings.theme).toBe('dark');
    expect(settings.seedRatio).toBe(0);
    expect(settings.defaultDir).toBe('/downloads');
  });

  it('keeps every field of a full settings object', () => {
    const settings = normalizeTorrentSettings({ ...DEFAULT_TORRENT_SETTINGS, defaultDir: '/x', dht: false, altEnabled: true }, '/fallback');
    expect(settings.dht).toBe(false);
    expect(settings.altEnabled).toBe(true);
    expect(settings.defaultDir).toBe('/x');
  });
});
