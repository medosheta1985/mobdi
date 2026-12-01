import { describe, expect, it } from 'vitest';

import { manifestToProbe, parseDash, parseHls, parseIsoDuration } from '../src/core/streams';

const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="audio/en.m3u8",DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,FRAME-RATE=29.97,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud"
video/720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,FRAME-RATE=60,AUDIO="aud"
https://cdn.example.com/video/1080p.m3u8
`;

const MEDIA = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXT-X-MAP:URI="init.mp4"
#EXTINF:10.0,
seg-1.ts
#EXTINF:10.0,
seg-2.ts
#EXT-X-ENDLIST
`;

const DASH = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT10S" type="static">
  <BaseURL>https://cdn.example.com/dash/</BaseURL>
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <SegmentTemplate timescale="1000" duration="2000" startNumber="1"
        media="v/$RepresentationID$/seg-$Number$.m4s" initialization="v/$RepresentationID$/init.mp4"/>
      <Representation id="v1" bandwidth="1000000" width="640" height="360" codecs="avc1"/>
      <Representation id="v2" bandwidth="3000000" width="1920" height="1080" frameRate="30" codecs="avc1"/>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4">
      <SegmentTemplate media="a/$RepresentationID$/$Number$.m4s" initialization="a/$RepresentationID$/init.mp4" timescale="1000" duration="2000"/>
      <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2"/>
    </AdaptationSet>
  </Period>
</MPD>`;

describe('HLS parsing', () => {
  it('reads master variants, audio renditions and resolutions', () => {
    const master = parseHls(MASTER, 'https://cdn.example.com/master.m3u8');
    expect(master.master).toBe(true);
    expect(master.variants).toHaveLength(3);
    const audio = master.variants.find((variant) => variant.kind === 'audio');
    expect(audio?.url).toBe('https://cdn.example.com/audio/en.m3u8');
    expect(audio?.language).toBe('en');
    const video = master.variants.filter((variant) => variant.kind === 'video');
    expect(video.map((variant) => variant.height)).toEqual([720, 1080]);
    expect(video[0].url).toBe('https://cdn.example.com/video/720p.m3u8');
    expect(video[0].group).toBe('aud');
    expect(video[0].frameRate).toBeCloseTo(29.97);

    const probe = manifestToProbe('hls', 'https://cdn.example.com/master.m3u8', master);
    expect(probe.variants).toHaveLength(3);
    // Masters do not carry EXT-X-ENDLIST; liveness is decided by the media playlist.
    expect(probe.live).toBe(false);
  });

  it('reads media playlists including init segment and end list', () => {
    const media = parseHls(MEDIA, 'https://cdn.example.com/video/720p.m3u8');
    expect(media.master).toBe(false);
    expect(media.segments).toEqual([
      'https://cdn.example.com/video/seg-1.ts',
      'https://cdn.example.com/video/seg-2.ts',
    ]);
    expect(media.init).toBe('https://cdn.example.com/video/init.mp4');
    expect(media.duration).toBe(20);
    expect(media.live).toBe(false);
    expect(media.encrypted).toBe(false);
    const probe = manifestToProbe('hls', 'https://cdn.example.com/video/720p.m3u8', media);
    expect(probe.variants[0].segments).toHaveLength(2);
  });

  it('flags AES-128 encrypted playlists', () => {
    const encrypted = parseHls('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST', 'https://cdn.example.com/u.m3u8');
    expect(encrypted.encrypted).toBe(true);
    expect(() => manifestToProbe('hls', 'https://cdn.example.com/u.m3u8', encrypted)).toThrow(/Encrypted/);
  });
});

describe('DASH parsing', () => {
  it('builds segment URLs from SegmentTemplate and splits video/audio', () => {
    const dash = parseDash(DASH, 'https://cdn.example.com/dash/manifest.mpd');
    expect(dash.live).toBe(false);
    expect(dash.duration).toBe(10);
    expect(dash.variants).toHaveLength(3);

    const high = dash.variants.find((variant) => variant.id === 'video-v2');
    expect(high?.height).toBe(1080);
    expect(high?.frameRate).toBe(30);
    expect(high?.init).toBe('https://cdn.example.com/dash/v/v2/init.mp4');
    expect(high?.segments).toEqual([
      'https://cdn.example.com/dash/v/v2/seg-1.m4s',
      'https://cdn.example.com/dash/v/v2/seg-2.m4s',
      'https://cdn.example.com/dash/v/v2/seg-3.m4s',
      'https://cdn.example.com/dash/v/v2/seg-4.m4s',
      'https://cdn.example.com/dash/v/v2/seg-5.m4s',
    ]);
    const audio = dash.variants.find((variant) => variant.kind === 'audio');
    expect(audio?.segments?.[0]).toBe('https://cdn.example.com/dash/a/a1/1.m4s');
  });

  it('parses ISO-8601 durations', () => {
    expect(parseIsoDuration('PT1H2M3.5S')).toBeCloseTo(3723.5);
    expect(parseIsoDuration('P1DT1S')).toBe(86401);
    expect(parseIsoDuration(undefined)).toBe(0);
  });
});
