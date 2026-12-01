/**
 * Types and helpers for the site video downloader (YouTube, Facebook, TikTok,
 * Instagram, X, Vimeo, …). Kept free of Node imports so the renderer can read
 * the probe payload and decide when a link needs the video resolver.
 */

export type VideoFormatKind = 'video' | 'audio';

/** One downloadable choice from a video page. */
export interface VideoFormat {
  /** yt-dlp format selector, e.g. `137+140` or `bestaudio`. */
  id: string;
  /** Human label, e.g. `1080p60 · MP4`. */
  label: string;
  /** Size of the choice, e.g. `128 MB` (prefixed with `~` when estimated). */
  sizeLabel: string;
  kind: VideoFormatKind;
  /** Final container/file extension. */
  ext: string;
  height: number;
  fps: number;
  /** Estimated size of every stream the choice needs (0 = unknown). */
  size: number;
  /** Codec/quality note, e.g. `avc1 · aac`. */
  note: string;
}

/** One caption track the page offers. */
export interface VideoSubtitle {
  /** Language code accepted by `--sub-langs` (may include `.*`). */
  code: string;
  /** Readable language name. */
  name: string;
  /** True when the track is machine-generated. */
  auto: boolean;
}

/** Everything the dialog needs to offer a quality/audio/subtitle choice. */
export interface VideoProbe {
  url: string;
  title: string;
  uploader: string;
  /** Seconds; 0 when unknown. */
  duration: number;
  thumbnail: string;
  /** Extra line the extractor reported (e.g. the platform name). */
  source: string;
  formats: VideoFormat[];
  subtitles: VideoSubtitle[];
}

/** Hosts that always need the resolver (the page, not a file, is the link). */
const VIDEO_HOSTS = [
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'facebook.com',
  'fb.watch',
  'instagram.com',
  'tiktok.com',
  'twitter.com',
  'x.com',
  'vimeo.com',
  'dailymotion.com',
  'dai.ly',
  'twitch.tv',
  'reddit.com',
  'redd.it',
  'pinterest.com',
  'snapchat.com',
  'linkedin.com',
  'soundcloud.com',
  'rumble.com',
  'odysee.com',
  'bitchute.com',
  'streamable.com',
  'bilibili.com',
  'ok.ru',
  'vk.com',
  'tumblr.com',
  'likee.video',
  'kwai.com',
  'shahid.net',
  'anghami.com',
  'spotify.com',
];

/** True when the link is a video page rather than a direct file/stream URL. */
export function isKnownVideoPage(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
    return VIDEO_HOSTS.some((known) => host === known || host.endsWith(`.${known}`));
  } catch {
    return false;
  }
}

/** `3721` → `1:02:01`, `62` → `1:02`. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
