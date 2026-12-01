/**
 * Pure helpers shared by the service worker, the content script and the tests.
 */

export type BypassModifier = 'alt' | 'ctrl' | 'shift' | 'none';

export interface ExtensionConfig {
  enabled: boolean;
  interceptDownloads: boolean;
  /** Keep the browser's own save dialog hidden while Mobdi takes the download. */
  suppressNativeDialog: boolean;
  /** Held while clicking to let the browser download normally. */
  bypassModifier: BypassModifier;
  extensions: string;
  bridgeUrl: string;
  token: string;
}

export const DEFAULT_CONFIG: ExtensionConfig = {
  enabled: true,
  interceptDownloads: true,
  suppressNativeDialog: true,
  bypassModifier: 'alt',
  // Mirrors the desktop app's own list, so a type the user adds in مبدع is
  // already covered here even before the first sync reaches the app.
  extensions:
    '3GP,7Z,AAC,ACE,AIF,ARJ,ASF,AVI,BIN,BZ2,EXE,GZ,GZIP,IMG,ISO,LZH,M4A,M4V,MKV,MOV,MP3,MP4,MPA,MPE,MPEG,MPG,MSI,MSU,OGG,OGV,PDF,PLJ,PPS,PPT,QT,R00,RA,RAR,RM,RMVB,SEA,SIT,SITX,APK,TORRENT,TAR,TIF,TIFF,WAV,WMA,WMV,WEBM,FLV,TS,M3U8,MPD,DMG',
  bridgeUrl: 'http://127.0.0.1:6390',
  token: '',
};

export interface DownloadMetadata {
  url: string;
  filename?: string;
  mime?: string;
  disposition?: string;
  /** Page that started the request, forwarded so Mobdi can replay it. */
  referer?: string;
  pageUrl?: string;
  authorization?: string;
}

export function fileExtensionOf(nameOrUrl: string): string {
  const withoutQuery = nameOrUrl.split('#')[0].split('?')[0];
  const match = /\.([a-z0-9]{1,12})$/i.exec(withoutQuery);
  return match ? match[1].toUpperCase() : '';
}

/** The configured list, whichever shape it was stored in. */
export function extensionList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string') return value.split(/[\s,;]+/);
  return [];
}

/** `filename="clip.apk"` from a Content-Disposition header. */
export function dispositionExtension(value?: string): string {
  if (!value) return '';
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(value);
  return match ? fileExtensionOf(match[1].trim()) : '';
}

export function shouldIntercept(meta: DownloadMetadata, config: Pick<ExtensionConfig, 'extensions' | 'interceptDownloads'>): boolean {
  if (!config.interceptDownloads) return false;
  const configured = new Set(
    extensionList(config.extensions)
      .map((value) => value.trim().replace(/^\./, '').toUpperCase())
      .filter(Boolean),
  );
  const extension =
    fileExtensionOf(meta.filename ?? '') ||
    fileExtensionOf(meta.url) ||
    dispositionExtension(meta.disposition);
  if (extension && configured.has(extension)) return true;
  if (/attachment/i.test(meta.disposition ?? '')) return true;
  return /^(video|audio)\//i.test(meta.mime ?? '');
}

/** Origin of a page URL, used to replay the browser's own request context. */
export function originOf(url?: string): string {
  if (!url) return '';
  try {
    const origin = new URL(url).origin;
    return /^https?:/i.test(origin) ? origin : '';
  } catch {
    return '';
  }
}

/**
 * Header values forwarded to Mobdi (Cookie, Referer, User-Agent, Origin,
 * Authorization). Signed media links are tied to the session that requested
 * them, so the desktop engine must replay the exact same context.
 */
export function contextHeaders(
  cookie?: string,
  userAgent?: string,
  referer?: string,
  authorization?: string,
  origin?: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  if (userAgent) headers['User-Agent'] = userAgent;
  if (referer) headers.Referer = referer;
  if (authorization) headers.Authorization = authorization;
  const resolved = origin || originOf(referer);
  if (resolved) headers.Origin = resolved;
  return headers;
}

/** Native-messaging or bridge payload for a plain file download. */
export function buildAddRequest(meta: DownloadMetadata, cookie: string | undefined, userAgent: string | undefined): Record<string, unknown> {
  return {
    type: 'add',
    url: meta.url,
    filename: meta.filename,
    referer: meta.referer,
    pageUrl: meta.pageUrl ?? meta.referer,
    cookie,
    userAgent,
    headers: contextHeaders(cookie, userAgent, meta.referer, meta.authorization),
  };
}

/**
 * Merges the app's auto-capture extensions into the extension's own list.
 *
 * A file type saved in مبدع → Options → File types has to be intercepted in the
 * browser too. Existing entries keep their spelling, new ones are appended once
 * (compared case-insensitively and without a leading dot).
 */
export function mergeExtensions(current: string, added: string[]): string {
  const tokens = current
    .split(/[\s,;]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const seen = new Set(tokens.map((value) => value.replace(/^\./, '').toUpperCase()));
  const merged = [...tokens];
  for (const raw of added) {
    const value = String(raw ?? '').trim().replace(/^\./, '').toUpperCase();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    merged.push(value);
  }
  return merged.join(',');
}

/** True when the user holds the configured key to keep the browser download. */
export function modifierPressed(modifier: BypassModifier, event: { altKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }): boolean {
  switch (modifier) {
    case 'alt':
      return Boolean(event.altKey);
    case 'ctrl':
      return Boolean(event.ctrlKey);
    case 'shift':
      return Boolean(event.shiftKey);
    default:
      return false;
  }
}

/** A bypass only lasts a moment, so it cannot swallow later downloads. */
export function bypassActive(until: number, now: number): boolean {
  return until > now;
}

/**
 * The browser's save dialog is suppressed only while the extension is enabled,
 * suppression is requested, and the user is not holding the bypass key. The
 * handoff then decides whether Mobdi is reachable; when it is not, the download
 * is restored in the browser.
 */
export function shouldSuppressNativeDialog(
  meta: DownloadMetadata,
  config: Pick<ExtensionConfig, 'interceptDownloads' | 'extensions' | 'enabled' | 'suppressNativeDialog'>,
  bypassed = false,
): boolean {
  if (!config.enabled || !config.suppressNativeDialog || bypassed) return false;
  return shouldIntercept(meta, config);
}

export function streamLabel(variant: { height?: number; width?: number; bandwidth?: number; label?: string; kind?: string }): string {
  if (variant.label) return variant.label;
  if (variant.height && variant.width) return `${variant.width}x${variant.height}`;
  if (variant.bandwidth) return `${Math.round(variant.bandwidth / 1000)} kbps`;
  return variant.kind === 'audio' ? 'Audio' : 'Video';
}

export interface VariantLite {
  id: string;
  kind: string;
  height?: number;
  bandwidth?: number;
  label?: string;
}

export function bestVariants(variants: VariantLite[]): { video?: VariantLite; audio?: VariantLite } {
  const score = (variant: VariantLite) => (variant.height ?? 0) * 100000 + (variant.bandwidth ?? 0);
  const videos = variants.filter((variant) => variant.kind === 'video').sort((a, b) => score(b) - score(a));
  const audios = variants.filter((variant) => variant.kind === 'audio').sort((a, b) => score(b) - score(a));
  return { video: videos[0], audio: audios[0] };
}
