/**
 * HLS (m3u8) and DASH (mpd) manifest parsing.
 *
 * Pure string work — no network, no filesystem — so the parsers can be tested
 * against real manifests and reused by the desktop host, the bridge and the
 * browser extension fallback.
 */

export type StreamKind = 'hls' | 'dash';
export type StreamMediaKind = 'video' | 'audio';

export interface StreamVariant {
  id: string;
  url: string;
  kind: StreamMediaKind;
  bandwidth: number;
  width: number;
  height: number;
  frameRate: number;
  codecs: string;
  label: string;
  language?: string;
  group?: string;
  /** Resolved media segments (media playlists and DASH representations). */
  segments?: string[];
  /** Initialization segment for fMP4 playlists / DASH. */
  init?: string;
}

export interface StreamProbe {
  kind: StreamKind;
  url: string;
  live: boolean;
  duration: number;
  variants: StreamVariant[];
}

export interface HlsPlaylist {
  master: boolean;
  live: boolean;
  duration: number;
  variants: StreamVariant[];
  segments: string[];
  init?: string;
  encrypted: boolean;
}

export function isStreamUrl(url: string): boolean {
  try {
    return /\.(m3u8|mpd)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export function streamKindOf(url: string): StreamKind | null {
  try {
    const path = new URL(url).pathname.toLowerCase();
    if (path.endsWith('.m3u8')) return 'hls';
    if (path.endsWith('.mpd')) return 'dash';
  } catch {
    /* ignore malformed URLs */
  }
  return null;
}

/** Parses `KEY=VALUE,KEY="A,B"` attribute lists used by HLS tags. */
export function parseAttributes(input: string): Record<string, string> {
  const result: Record<string, string> = {};
  const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    const value = match[2] ?? '';
    const clean = value.replace(/^"|"$/g, '').trim();
    result[match[1]] = clean;
    result[match[1].toUpperCase()] = clean;
  }
  return result;
}

function resolve(base: string, relative: string): string {
  try {
    return new URL(relative, base).toString();
  } catch {
    return relative;
  }
}

function numeric(value: string | undefined, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Parses a master or media HLS playlist. */
export function parseHls(text: string, baseUrl: string): HlsPlaylist {
  const lines = text.replace(/\r/g, '').split('\n').map((line) => line.trim());
  const variants: StreamVariant[] = [];
  const segments: string[] = [];
  let init: string | undefined;
  let duration = 0;
  let encrypted = false;
  let live = true;
  let pendingVariant: Record<string, string> | null = null;
  let index = 0;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pendingVariant = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      if ((attrs.TYPE ?? '').toUpperCase() !== 'AUDIO') continue;
      const uri = attrs.URI;
      if (!uri) continue;
      index += 1;
      variants.push({
        id: `hls-audio-${index}`,
        url: resolve(baseUrl, uri),
        kind: 'audio',
        bandwidth: numeric(attrs.BANDWIDTH),
        width: 0,
        height: 0,
        frameRate: 0,
        codecs: attrs.CODECS ?? '',
        label: attrs.NAME || attrs.LANGUAGE || `Audio ${index}`,
        language: attrs.LANGUAGE,
        group: attrs['GROUP-ID'],
      });
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) init = resolve(baseUrl, attrs.URI);
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      if ((attrs.METHOD ?? 'NONE').toUpperCase() !== 'NONE') encrypted = true;
      continue;
    }
    if (line.startsWith('#EXT-X-ENDLIST')) {
      live = false;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      duration += numeric(line.slice('#EXTINF:'.length).split(',')[0]);
      continue;
    }
    if (line.startsWith('#')) continue;

    if (pendingVariant) {
      index += 1;
      const attrs = pendingVariant;
      const [width, height] = (attrs.RESOLUTION ?? '').split('x').map((value) => numeric(value));
      variants.push({
        id: `hls-video-${index}`,
        url: resolve(baseUrl, line),
        kind: 'video',
        bandwidth: numeric(attrs.BANDWIDTH ?? attrs['AVERAGE-BANDWIDTH']),
        width: width ?? 0,
        height: height ?? 0,
        frameRate: numeric(attrs['FRAME-RATE']),
        codecs: attrs.CODECS ?? '',
        label: attrs.RESOLUTION ? `${attrs.RESOLUTION}${attrs['FRAME-RATE'] ? ` · ${attrs['FRAME-RATE']}fps` : ''}` : `${Math.round(numeric(attrs.BANDWIDTH) / 1000)} kbps`,
        group: attrs.AUDIO,
      });
      pendingVariant = null;
      continue;
    }

    segments.push(resolve(baseUrl, line));
  }

  const master = variants.length > 0;
  // Master playlists do not carry EXT-X-ENDLIST; only media playlists can be live.
  return { master, live: master ? false : live, duration, variants, segments, init, encrypted };
}

/* ------------------------------------------------------------------- DASH */

/** ISO-8601 duration (`PT1H2M3.5S`) to seconds. */
export function parseIsoDuration(value: string | undefined): number {
  if (!value) return 0;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/i.exec(value.trim());
  if (!match) return 0;
  return numeric(match[1]) * 86400 + numeric(match[2]) * 3600 + numeric(match[3]) * 60 + numeric(match[4]);
}

function tagAttributes(xml: string, tag: string): Record<string, string>[] {
  const result: Record<string, string>[] = [];
  const pattern = new RegExp(`<${tag}\\b([^>]*)>`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) result.push(parseAttributes(match[1]));
  return result;
}

function tagBlocks(xml: string, tag: string): { attrs: Record<string, string>; inner: string }[] {
  const result: { attrs: Record<string, string>; inner: string }[] = [];
  const pattern = new RegExp(`<${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag}>)`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) result.push({ attrs: parseAttributes(match[1]), inner: match[2] ?? '' });
  return result;
}

function fillTemplate(template: string, values: { id: string; bandwidth: number; number: number; time: number }): string {
  return template.replace(/\$(RepresentationID|Bandwidth|Number|Time)(?:%0(\d+)d)?\$/g, (raw, name: string, pad?: string) => {
    const value =
      name === 'RepresentationID' ? values.id : name === 'Bandwidth' ? String(values.bandwidth) : name === 'Number' ? String(values.number) : String(values.time);
    return pad ? value.padStart(Number(pad), '0') : value || raw;
  });
}

interface DashTemplate {
  media?: string;
  initialization?: string;
  startNumber: number;
  duration: number;
  timescale: number;
  timeline: { t?: number; d: number; r: number }[];
}

function templateOf(attrs: Record<string, string>, inner = ''): DashTemplate | null {
  if (Object.keys(attrs).length === 0) return null;
  const timelineBlock = tagBlocks(inner, 'S');
  const timeline = timelineBlock.map((entry) => ({
    t: entry.attrs.T !== undefined ? numeric(entry.attrs.T) : undefined,
    d: numeric(entry.attrs.D),
    r: Math.max(0, numeric(entry.attrs.R)),
  }));
  return {
    media: attrs.media,
    initialization: attrs.initialization,
    startNumber: numeric(attrs.startNumber, 1),
    duration: numeric(attrs.duration),
    timescale: numeric(attrs.timescale, 1),
    timeline,
  };
}

interface DashRepresentation {
  id: string;
  bandwidth: number;
  width: number;
  height: number;
  frameRate: number;
  codecs: string;
  mime: string;
  base: string;
  template: DashTemplate | null;
  timeline: { t?: number; d: number; r: number }[];
  segmentList: string[];
  init?: string;
}

function joinBase(parent: string, base: string | undefined): string {
  if (!base) return parent;
  return resolve(parent, base.trim());
}

function dashSegments(rep: DashRepresentation, periodDuration: number): string[] {
  const segments: string[] = [];
  if (rep.template?.media) {
    const template = rep.template;
    const media = rep.template.media;
    const timeline = template.timeline.length ? template.timeline : rep.timeline;
    let number = template.startNumber;
    let time = 0;
    if (timeline.length > 0) {
      for (const entry of timeline) {
        if (entry.t !== undefined) time = entry.t;
        for (let repeat = 0; repeat <= entry.r; repeat += 1) {
          segments.push(
            resolve(
              rep.base,
              fillTemplate(media, {
                id: rep.id,
                bandwidth: rep.bandwidth,
                number,
                time,
              }),
            ),
          );
          number += 1;
          time += entry.d;
          if (segments.length >= 20000) return segments;
        }
      }
      return segments;
    }
    const total = periodDuration > 0 && template.duration > 0 ? Math.ceil((periodDuration * template.timescale) / template.duration) : 0;
    for (let i = 0; i < total && i < 20000; i += 1) {
      segments.push(
        resolve(
          rep.base,
          fillTemplate(media, { id: rep.id, bandwidth: rep.bandwidth, number: number + i, time: 0 }),
        ),
      );
    }
    return segments;
  }
  if (rep.segmentList.length > 0) return rep.segmentList;
  return [rep.base];
}

function parseDashRepresentations(xml: string, mpdBase: string, periodDuration: number): StreamVariant[] {
  const variants: StreamVariant[] = [];
  const adaptationBlocks = tagBlocks(xml, 'AdaptationSet');
  const blocks = adaptationBlocks.length > 0 ? adaptationBlocks : [{ attrs: {}, inner: xml }];
  let index = 0;

  for (const adaptation of blocks) {
    const adaptationTemplateBlock = tagBlocks(adaptation.inner, 'SegmentTemplate')[0];
    const adaptationTemplate = adaptationTemplateBlock ? templateOf(adaptationTemplateBlock.attrs, adaptationTemplateBlock.inner) : null;
    const adaptationList = tagBlocks(adaptation.inner, 'SegmentList')[0];
    const adaptationBase = joinBase(mpdBase, tagBlocks(adaptation.inner, 'BaseURL')[0]?.inner ?? '');
    const adaptationMime = adaptation.attrs.mimeType ?? '';
    const adaptationCodecs = adaptation.attrs.codecs ?? '';

    for (const representation of tagBlocks(adaptation.inner, 'Representation')) {
      index += 1;
      const repBase = joinBase(adaptationBase, tagBlocks(representation.inner, 'BaseURL')[0]?.inner ?? '');
      const repTemplateBlock = tagBlocks(representation.inner, 'SegmentTemplate')[0];
      const repTemplate = repTemplateBlock ? templateOf(repTemplateBlock.attrs, repTemplateBlock.inner) : adaptationTemplate;
      const repListBlock = tagBlocks(representation.inner, 'SegmentList')[0] ?? adaptationList;
      const segmentList = repListBlock ? tagAttributes(repListBlock.inner, 'SegmentURL').map((attrs) => resolve(repBase, attrs.media ?? '')).filter(Boolean) : [];
      const initNode = tagBlocks(repListBlock?.inner ?? representation.inner, 'Initialization')[0];
      const initUrl =
        initNode?.attrs.sourceURL ??
        (repTemplate?.initialization
          ? resolve(
              repBase,
              fillTemplate(repTemplate.initialization, {
                id: representation.attrs.id ?? String(index),
                bandwidth: numeric(representation.attrs.bandwidth),
                number: repTemplate.startNumber,
                time: 0,
              }),
            )
          : undefined);
      const mime = representation.attrs.mimeType ?? adaptationMime;
      const codecs = representation.attrs.codecs ?? adaptationCodecs;
      const kind: StreamMediaKind = /audio/i.test(mime) || /mp4a|opus|vorbis|ec-3|ac-3/i.test(codecs) ? 'audio' : 'video';

      const rep: DashRepresentation = {
        id: representation.attrs.id ?? String(index),
        bandwidth: numeric(representation.attrs.bandwidth),
        width: numeric(representation.attrs.width),
        height: numeric(representation.attrs.height),
        frameRate: numeric(representation.attrs.frameRate),
        codecs,
        mime,
        base: repBase,
        template: repTemplate,
        timeline: adaptationTemplate?.timeline ?? [],
        segmentList,
        init: initUrl,
      };
      rep.timeline = repTemplate?.timeline ?? [];

      variants.push({
        id: `${kind}-${rep.id}`,
        url: rep.base,
        kind,
        bandwidth: rep.bandwidth,
        width: rep.width,
        height: rep.height,
        frameRate: rep.frameRate,
        codecs,
        label:
          kind === 'video'
            ? rep.height > 0
              ? `${rep.width}x${rep.height}${rep.frameRate ? ` · ${rep.frameRate}fps` : ''}`
              : `${Math.round(rep.bandwidth / 1000)} kbps`
            : `${Math.round(rep.bandwidth / 1000)} kbps audio`,
        segments: dashSegments(rep, periodDuration),
        init: rep.init,
      });
    }
  }
  return variants;
}

export function parseDash(text: string, baseUrl: string): { variants: StreamVariant[]; live: boolean; duration: number } {
  const mpdTag = /<MPD\b([^>]*)>/i.exec(text);
  const attrs = mpdTag ? parseAttributes(mpdTag[1]) : {};
  const duration = parseIsoDuration(attrs.mediaPresentationDuration);
  const live = (attrs.type ?? 'static').toLowerCase() === 'dynamic';
  const rootBase = joinBase(baseUrl, tagBlocks(text, 'BaseURL')[0]?.inner ?? '');
  const periods = tagBlocks(text, 'Period');
  const variants: StreamVariant[] = [];
  for (const period of periods.length > 0 ? periods : [{ attrs: {}, inner: text }]) {
    const periodDuration = parseIsoDuration(period.attrs.duration) || duration;
    const periodBase = joinBase(rootBase, tagBlocks(period.inner, 'BaseURL')[0]?.inner ?? '');
    variants.push(...parseDashRepresentations(period.inner, periodBase, periodDuration));
  }
  return { variants, live, duration };
}

/** Builds the serializable probe shown to the UI/extension. */
export function manifestToProbe(kind: StreamKind, url: string, manifest: HlsPlaylist | { variants: StreamVariant[]; live: boolean; duration: number }): StreamProbe {
  if (kind === 'hls') {
    const hls = manifest as HlsPlaylist;
    if (hls.encrypted) throw new Error('Encrypted HLS streams (DRM / AES-128 keys) are not supported');
    if (hls.master) {
      return { kind, url, live: hls.live, duration: hls.duration, variants: hls.variants };
    }
    return {
      kind,
      url,
      live: hls.live,
      duration: hls.duration,
      variants: [
        {
          id: 'hls-media',
          url,
          kind: 'video',
          bandwidth: 0,
          width: 0,
          height: 0,
          frameRate: 0,
          codecs: '',
          label: `${hls.segments.length} segments`,
          segments: hls.segments,
          init: hls.init,
        },
      ],
    };
  }
  const dash = manifest as { variants: StreamVariant[]; live: boolean; duration: number };
  return { kind, url, live: dash.live, duration: dash.duration, variants: dash.variants };
}
