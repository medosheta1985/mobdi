import type { GrabberItem, GrabberOptions, GrabberResult } from './types';
import { normalizeOptions, DEFAULT_EXTENSIONS } from './options';

export const GRABBER_PRESET_EXTENSIONS: Record<string, string[]> = {
  images: ['JPG', 'JPEG', 'PNG', 'GIF', 'WEBP', 'BMP', 'SVG', 'ICO', 'TIF', 'TIFF', 'AVIF'],
  media: ['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'MP3', 'WAV', 'FLAC', 'M4A', 'OGG', 'OGV', 'WMV', 'M4V'],
  mirror: [],
  custom: [],
};

const MAX_PAGES = 60;
const MAX_FILES = 600;
const FETCH_TIMEOUT = 12000;

export function defaultGrabberOptions(): GrabberOptions {
  return {
    startUrl: '',
    projectName: '',
    preset: 'images',
    saveMode: 'flat',
    rewriteLinks: false,
    internalDepth: 2,
    externalDepth: 0,
    ignorePopups: true,
    sameDomainOnly: true,
    includeExtensions: [],
    excludeExtensions: [],
    includeWildcards: '',
    excludeWildcards: '',
    minSize: 0,
    maxSize: 0,
    queue: 'main',
  };
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

export function normalizeGrabber(input: Partial<GrabberOptions> | undefined): GrabberOptions {
  const base = defaultGrabberOptions();
  const preset = input?.preset === 'mirror' || input?.preset === 'media' || input?.preset === 'custom' ? input.preset : 'images';
  return {
    startUrl: typeof input?.startUrl === 'string' ? input.startUrl.trim() : base.startUrl,
    projectName: typeof input?.projectName === 'string' ? input.projectName.trim().slice(0, 80) : base.projectName,
    preset,
    saveMode: input?.saveMode === 'mirror' ? 'mirror' : 'flat',
    rewriteLinks: Boolean(input?.rewriteLinks),
    internalDepth: clamp(input?.internalDepth, 0, 10, base.internalDepth),
    externalDepth: clamp(input?.externalDepth, 0, 5, base.externalDepth),
    ignorePopups: input?.ignorePopups !== false,
    sameDomainOnly: input?.sameDomainOnly !== false,
    includeExtensions: (preset === 'custom'
      ? (input?.includeExtensions ?? [])
      : [...(GRABBER_PRESET_EXTENSIONS[preset] ?? []), ...(input?.includeExtensions ?? [])]
    )
      .map((ext) => String(ext).replace(/^\./, '').toUpperCase())
      .filter(Boolean),
    excludeExtensions: (input?.excludeExtensions ?? []).map((ext) => String(ext).replace(/^\./, '').toUpperCase()).filter(Boolean),
    includeWildcards: typeof input?.includeWildcards === 'string' ? input.includeWildcards : '',
    excludeWildcards: typeof input?.excludeWildcards === 'string' ? input.excludeWildcards : '',
    minSize: clamp(input?.minSize, 0, Number.MAX_SAFE_INTEGER, 0),
    maxSize: clamp(input?.maxSize, 0, Number.MAX_SAFE_INTEGER, 0),
    queue: typeof input?.queue === 'string' && input.queue.trim() ? input.queue.trim() : 'main',
  };
}

/** Resolves and de-duplicates every href/src (and CSS url()) in an HTML page. */
export function extractLinks(html: string, baseUrl: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /\shref\s*=\s*["']([^"']+)["']/gi,
    /\ssrc\s*=\s*["']([^"']+)["']/gi,
    /\sdata-src\s*=\s*["']([^"']+)["']/gi,
    /url\(\s*["']?([^"')]+)["']?\s*\)/gi,
  ];
  for (const pattern of patterns) {
    let match = pattern.exec(html);
    while (match) {
      const raw = match[1].trim();
      if (raw && !raw.startsWith('data:') && !raw.startsWith('javascript:') && !raw.startsWith('#') && !raw.startsWith('mailto:')) {
        try {
          found.add(new URL(raw, baseUrl).toString());
        } catch {
          /* ignore malformed links */
        }
      }
      match = pattern.exec(html);
    }
  }
  return [...found];
}

export function extensionOf(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const match = /\.([a-z0-9]{1,12})$/i.exec(pathname);
    return (match?.[1] ?? '').toUpperCase();
  } catch {
    return '';
  }
}

function wildcardMatch(value: string, pattern: string): boolean {
  const escaped = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  try {
    return new RegExp(`^${escaped}$`, 'i').test(value);
  } catch {
    return false;
  }
}

export function splitWildcards(value: string): string[] {
  return value
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Extension / wildcard / size filters for one discovered item. */
export function matchesGrabberFilters(item: GrabberItem, options: GrabberOptions): boolean {
  if (item.kind === 'page') return true;
  const extension = item.extension || extensionOf(item.url);
  if (options.excludeExtensions.length > 0 && options.excludeExtensions.includes(extension)) return false;
  if (options.includeExtensions.length > 0 && !options.includeExtensions.includes(extension)) return false;

  const include = splitWildcards(options.includeWildcards);
  if (include.length > 0 && !include.some((pattern) => wildcardMatch(item.url, pattern))) return false;
  const exclude = splitWildcards(options.excludeWildcards);
  if (exclude.length > 0 && exclude.some((pattern) => wildcardMatch(item.url, pattern))) return false;

  if (options.minSize > 0 && item.size > 0 && item.size < options.minSize) return false;
  if (options.maxSize > 0 && item.size > options.maxSize) return false;
  return true;
}

interface CrawlFetch {
  (url: string, init?: RequestInit): Promise<Response>;
}

async function fetchWithTimeout(fetchImpl: CrawlFetch, url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'follow' });
  } finally {
    clearTimeout(timer);
  }
}

/** Bounded breadth-first crawl used by the grabber wizard. */
export async function crawlSite(
  input: Partial<GrabberOptions>,
  fetchImpl: CrawlFetch = (url, init) => fetch(url, init),
): Promise<GrabberResult> {
  const options = normalizeGrabber(input);
  const start = new URL(options.startUrl);
  if (!/^https?:$/.test(start.protocol)) throw new Error('Only http and https links are supported');
  const origin = start.origin;
  const startHost = start.hostname;

  const queue: { url: string; depth: number }[] = [{ url: start.toString(), depth: 0 }];
  const seenPages = new Set<string>();
  const seenFiles = new Set<string>();
  const items: GrabberItem[] = [];
  let pagesScanned = 0;
  let truncated = false;
  const deadline = Date.now() + 60000;

  const isExternal = (url: URL) => url.hostname !== startHost;

  while (queue.length > 0) {
    if (pagesScanned >= MAX_PAGES || items.length >= MAX_FILES || Date.now() > deadline) {
      truncated = true;
      break;
    }
    const current = queue.shift() as { url: string; depth: number };
    if (seenPages.has(current.url)) continue;
    seenPages.add(current.url);
    pagesScanned += 1;

    let response: Response;
    try {
      response = await fetchWithTimeout(fetchImpl, current.url, {
        headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'Mobdi Grabber/1.0' },
      });
    } catch {
      continue;
    }
    const type = response.headers.get('content-type') ?? '';
    if (!/text\/html|application\/xhtml/i.test(type)) {
      await response.body?.cancel().catch(() => {});
      continue;
    }
    const html = (await response.text()).slice(0, 1_500_000);
    const pageUrl = new URL(response.url || current.url);

    for (const link of extractLinks(html, pageUrl.toString())) {
      let parsed: URL;
      try {
        parsed = new URL(link);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(parsed.protocol)) continue;
      parsed.hash = '';

      const external = isExternal(parsed);
      if (external && options.sameDomainOnly) continue;

      const extension = extensionOf(parsed.toString());
      const knownFile = extension !== '' && !['HTML', 'HTM', 'PHP', 'ASP', 'ASPX', 'JSP'].includes(extension);
      const isDownload = knownFile && (options.includeExtensions.includes(extension) || options.preset === 'mirror');

      if (isDownload) {
        if (seenFiles.has(parsed.toString())) continue;
        seenFiles.add(parsed.toString());
        const item: GrabberItem = {
          url: parsed.toString(),
          from: pageUrl.toString(),
          kind: 'file',
          extension,
          size: 0,
          external,
          depth: current.depth,
        };
        if (matchesGrabberFilters(item, options)) items.push(item);
        continue;
      }

      if (parsed.origin !== origin && current.depth + 1 > options.externalDepth) continue;
      if (parsed.origin === origin && current.depth + 1 > options.internalDepth + 1) continue;
      if (!seenPages.has(parsed.toString())) queue.push({ url: parsed.toString(), depth: current.depth + 1 });
    }
  }

  // Ask for file sizes only when a size filter is active.
  if (options.minSize > 0 || options.maxSize > 0) {
    const candidates = items.slice(0, 150);
    await Promise.all(
      candidates.map(async (item) => {
        try {
          const response = await fetchWithTimeout(fetchImpl, item.url, { method: 'HEAD' });
          const length = Number(response.headers.get('content-length') ?? '0');
          if (Number.isFinite(length) && length > 0) item.size = length;
        } catch {
          /* keep unknown size */
        }
      }),
    );
  }

  const filtered: GrabberItem[] = [];
  for (const item of items) if (matchesGrabberFilters(item, options)) filtered.push(item);

  return {
    items: filtered.sort((a, b) => a.url.localeCompare(b.url)),
    pagesScanned,
    truncated,
  };
}

export function grabberOptionsFromPreset(preset: string): string[] {
  return [...(GRABBER_PRESET_EXTENSIONS[preset] ?? [])];
}

/** Extensions offered in the capture list, used by clipboard monitoring. */
export function captureExtensions(): string[] {
  return normalizeOptions(null).fileTypes.extensions.length > 0
    ? normalizeOptions(null).fileTypes.extensions
    : DEFAULT_EXTENSIONS;
}
