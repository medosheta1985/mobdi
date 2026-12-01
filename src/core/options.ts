import os from 'node:os';
import path from 'node:path';

import type {
  CustomCategory,
  Options,
  OptionsProxy,
  PerHostLimit,
  ProxyEntry,
  SiteLogin,
} from './types';
import { DEFAULT_UPDATE_FEED } from './updates';

/** Auto-capture extension list from the IDM-compatible defaults. */
export const DEFAULT_EXTENSIONS = [
  '3GP', '7Z', 'AAC', 'ACE', 'AIF', 'ARJ', 'ASF', 'AVI', 'BIN', 'BZ2', 'EXE', 'GZ', 'GZIP', 'IMG',
  'ISO', 'LZH', 'M4A', 'M4V', 'MKV', 'MOV', 'MP3', 'MP4', 'MPA', 'MPE', 'MPEG', 'MPG', 'MSI', 'MSU',
  'OGG', 'OGV', 'PDF', 'PLJ', 'PPS', 'PPT', 'QT', 'R00', 'RA', 'RAR', 'RM', 'RMVB', 'SEA', 'SIT',
  'SITX', 'TAR', 'TIF', 'TIFF', 'WAV', 'WMA', 'WMV', 'Z', 'ZIP',
];

export const BUILTIN_CATEGORY_IDS = ['compressed', 'documents', 'music', 'programs', 'video', 'general', 'other'];

/** Stable folder names used for the per-category download folders. */
export const CATEGORY_FOLDERS: Record<string, string> = {
  compressed: 'Compressed',
  documents: 'Documents',
  music: 'Music',
  programs: 'Programs',
  video: 'Video',
  other: 'Other',
  general: 'General',
};

/** One folder per category below `root`, so downloads never mix together. */
export function defaultCategoryDirs(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const id of BUILTIN_CATEGORY_IDS) {
    // `general` is the fallback category: keep it at the download root itself.
    result[id] = id === 'general' ? root : path.join(root, CATEGORY_FOLDERS[id] ?? id);
  }
  return result;
}

/** The temporary work folder: %LOCALAPPDATA%\mobdi instead of Temp\mobdi. */
export function defaultTempDir(): string {
  const local = process.env.LOCALAPPDATA;
  return local ? path.join(local, 'mobdi') : path.join(os.tmpdir(), 'mobdi');
}

function storedCategoryDirs(input: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) result[key] = value.trim();
    }
  }
  return result;
}

const sameDir = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function emptyProxy(): ProxyEntry {
  return { host: '', port: 0, username: '', password: '' };
}

function emptyProxyOptions(): OptionsProxy {
  return {
    mode: 'system',
    http: emptyProxy(),
    https: emptyProxy(),
    ftp: emptyProxy(),
    socks4: emptyProxy(),
    socks5: emptyProxy(),
  };
}

function proxyEntry(input: Partial<ProxyEntry> | undefined): ProxyEntry {
  return {
    host: typeof input?.host === 'string' ? input.host.trim() : '',
    port: Number.isFinite(Number(input?.port)) ? Math.max(0, Math.min(65535, Math.round(Number(input?.port)))) : 0,
    username: typeof input?.username === 'string' ? input.username : '',
    password: typeof input?.password === 'string' ? input.password : '',
  };
}

export function normalizeExtensions(input: unknown): string[] {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[\s,;]+/) : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of list) {
    const value = String(item ?? '')
      .trim()
      .replace(/^\.+/, '')
      .toUpperCase();
    if (!value || !/^[A-Z0-9]{1,12}$/.test(value) || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function normalizeHosts(input: unknown): string[] {
  const list = Array.isArray(input) ? input : [];
  return Array.from(
    new Set(
      list
        .map((item) => String(item ?? '').trim().toLowerCase())
        .filter((item) => item.length > 0)
        .slice(0, 200),
    ),
  );
}

function normalizeCategories(input: unknown): CustomCategory[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set(BUILTIN_CATEGORY_IDS);
  const result: CustomCategory[] = [];
  for (const raw of input.slice(0, 40)) {
    const record = raw as Partial<CustomCategory> | null;
    const name = String(record?.name ?? '').trim().slice(0, 40);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    result.push({
      name,
      extensions: normalizeExtensions(record?.extensions),
      dir: typeof record?.dir === 'string' ? record.dir : '',
    });
  }
  return result;
}

function normalizePerHost(input: unknown): PerHostLimit[] {
  if (!Array.isArray(input)) return [];
  const result: PerHostLimit[] = [];
  for (const raw of input.slice(0, 100)) {
    const record = raw as Partial<PerHostLimit> | null;
    const host = String(record?.host ?? '').trim().toLowerCase();
    if (!host) continue;
    const max = Number(record?.max);
    result.push({ host, max: Number.isFinite(max) ? Math.max(1, Math.min(32, Math.round(max))) : 8 });
  }
  return result;
}

function normalizeLogins(input: unknown): SiteLogin[] {
  if (!Array.isArray(input)) return [];
  const result: SiteLogin[] = [];
  for (const raw of input.slice(0, 100)) {
    const record = raw as Partial<SiteLogin> | null;
    const host = String(record?.host ?? '').trim();
    if (!host) continue;
    result.push({
      host,
      username: typeof record?.username === 'string' ? record.username : '',
      password: typeof record?.password === 'string' ? record.password : '',
    });
  }
  return result;
}

export function defaultOptions(downloadDir = path.join(os.homedir(), 'Downloads')): Options {
  return {
    general: {
      launchOnStartup: false,
      browserIntegration: true,
      monitorClipboard: false,
      browsers: ['chrome', 'edge', 'firefox'],
      suppressKey: 'alt',
      forceKey: 'none',
      startMinimized: false,
      extensionToken: '',
      updateUrl: DEFAULT_UPDATE_FEED,
      updateAuto: true,
    },
    fileTypes: {
      extensions: [...DEFAULT_EXTENSIONS],
      excludedUrls: [],
    },
    saveTo: {
      categoryDirs: defaultCategoryDirs(downloadDir),
      categories: [],
      tempDir: defaultTempDir(),
    },
    downloads: {
      showStartDialog: true,
      showCompleteDialog: true,
      backgroundStart: false,
      antivirusEnabled: false,
      antivirusPath: '',
      duplicate: 'prompt',
      duplicateSet: false,
      streamFormat: 'mp4',
    },
    connection: {
      preset: 'cable',
      maxConnections: 8,
      perHost: [],
    },
    proxy: emptyProxyOptions(),
    siteLogins: [],
    dialup: {
      autoConnect: false,
      reconnect: false,
      connectionName: '',
      retries: 3,
    },
    sounds: {
      enabled: false,
      started: '',
      completed: '',
      failed: '',
      queueDone: '',
    },
  };
}

/** Deep, defensive merge so stored/hand-edited option blobs cannot break the app. */
export function normalizeOptions(input: Partial<Options> | undefined | null, downloadDir?: string): Options {
  const base = defaultOptions(downloadDir);
  if (!input || typeof input !== 'object') return base;

  const general = (input.general ?? {}) as Partial<Options['general']>;
  const fileTypes = (input.fileTypes ?? {}) as Partial<Options['fileTypes']>;
  const saveTo = (input.saveTo ?? {}) as Partial<Options['saveTo']>;
  const downloads = (input.downloads ?? {}) as Partial<Options['downloads']>;
  const connection = (input.connection ?? {}) as Partial<Options['connection']>;
  const proxy = (input.proxy ?? {}) as Partial<OptionsProxy>;
  const dialup = (input.dialup ?? {}) as Partial<Options['dialup']>;
  const sounds = (input.sounds ?? {}) as Partial<Options['sounds']>;

  const key = (value: unknown): Options['general']['suppressKey'] =>
    value === 'alt' || value === 'ctrl' || value === 'shift' ? value : 'none';
  const preset =
    connection.preset === 'dialup' ||
    connection.preset === 'dsl' ||
    connection.preset === 'cable' ||
    connection.preset === 'fiber'
      ? connection.preset
      : 'custom';
  // Older builds defaulted to auto-rename without the user ever choosing it.
  const duplicateSet = downloads.duplicateSet === true;
  const legacyRename = !duplicateSet && downloads.duplicate === 'rename';
  const duplicate: Options['downloads']['duplicate'] = legacyRename
    ? 'prompt'
    : downloads.duplicate === 'overwrite' ||
        downloads.duplicate === 'prompt' ||
        downloads.duplicate === 'open' ||
        downloads.duplicate === 'rename'
      ? downloads.duplicate
      : 'prompt';

  const explicitDirs = storedCategoryDirs(saveTo.categoryDirs);
  const hasGeneral = typeof explicitDirs.general === 'string';
  const categoryEntries = Object.entries(explicitDirs).filter(([id]) => id !== 'general');
  const allBuiltinPresent = BUILTIN_CATEGORY_IDS.every((id) => id === 'general' || typeof explicitDirs[id] === 'string');
  const uniform = categoryEntries.length > 0 && categoryEntries.every(([, dir]) => sameDir(dir, categoryEntries[0][1]));
  // Older builds stored every category in one flat folder: split it once into
  // one folder per category. Explicit mixed folders are kept as they are.
  const splitFlat = hasGeneral
    ? categoryEntries.every(([, dir]) => sameDir(dir, explicitDirs.general as string))
    : allBuiltinPresent && uniform;
  const root = splitFlat
    ? ((hasGeneral ? explicitDirs.general : categoryEntries[0]?.[1]) as string)
    : downloadDir ?? base.saveTo.categoryDirs.general;
  const categoryDirs = splitFlat ? defaultCategoryDirs(root) : { ...defaultCategoryDirs(root), ...explicitDirs };
  const legacyTemp = path.join(os.tmpdir(), 'mobdi');
  const storedTemp = typeof saveTo.tempDir === 'string' ? saveTo.tempDir.trim() : '';
  const tempDir = !storedTemp || sameDir(storedTemp, legacyTemp) ? base.saveTo.tempDir : storedTemp;

  return {
    general: {
      launchOnStartup: Boolean(general.launchOnStartup),
      browserIntegration: general.browserIntegration !== false,
      monitorClipboard: Boolean(general.monitorClipboard),
      browsers: normalizeHosts(general.browsers),
      suppressKey: key(general.suppressKey),
      forceKey: key(general.forceKey),
      startMinimized: Boolean(general.startMinimized),
      extensionToken: typeof general.extensionToken === 'string' ? general.extensionToken.trim().slice(0, 128) : '',
      updateUrl:
        general.updateUrl === undefined
          ? base.general.updateUrl
          : /^https?:\/\//i.test(String(general.updateUrl).trim())
            ? String(general.updateUrl).trim().slice(0, 512)
            : '',
      updateAuto: general.updateAuto === undefined ? base.general.updateAuto : Boolean(general.updateAuto),
    },
    fileTypes: {
      extensions: fileTypes.extensions === undefined ? [...DEFAULT_EXTENSIONS] : normalizeExtensions(fileTypes.extensions),
      excludedUrls: normalizeHosts(fileTypes.excludedUrls).length
        ? normalizeHosts(fileTypes.excludedUrls)
        : (Array.isArray(fileTypes.excludedUrls) ? fileTypes.excludedUrls.map(String).filter(Boolean) : []),
    },
    saveTo: {
      categoryDirs,
      categories: normalizeCategories(saveTo.categories),
      tempDir,
    },
    downloads: {
      showStartDialog: downloads.showStartDialog !== false,
      showCompleteDialog: downloads.showCompleteDialog !== false,
      backgroundStart: Boolean(downloads.backgroundStart),
      antivirusEnabled: Boolean(downloads.antivirusEnabled),
      antivirusPath: typeof downloads.antivirusPath === 'string' ? downloads.antivirusPath : '',
      duplicate,
      duplicateSet,
      streamFormat: downloads.streamFormat === 'mkv' ? 'mkv' : 'mp4',
    },
    connection: {
      preset,
      maxConnections: Number.isFinite(Number(connection.maxConnections))
        ? Math.max(1, Math.min(32, Math.round(Number(connection.maxConnections))))
        : base.connection.maxConnections,
      perHost: normalizePerHost(connection.perHost),
    },
    proxy: {
      mode: proxy.mode === 'none' || proxy.mode === 'custom' ? proxy.mode : 'system',
      http: proxyEntry(proxy.http),
      https: proxyEntry(proxy.https),
      ftp: proxyEntry(proxy.ftp),
      socks4: proxyEntry(proxy.socks4),
      socks5: proxyEntry(proxy.socks5),
    },
    siteLogins: normalizeLogins(input.siteLogins),
    dialup: {
      autoConnect: Boolean(dialup.autoConnect),
      reconnect: Boolean(dialup.reconnect),
      connectionName: typeof dialup.connectionName === 'string' ? dialup.connectionName.trim() : '',
      retries: Number.isFinite(Number(dialup.retries)) ? Math.max(0, Math.min(20, Math.round(Number(dialup.retries)))) : 3,
    },
    sounds: {
      enabled: Boolean(sounds.enabled),
      started: typeof sounds.started === 'string' ? sounds.started : '',
      completed: typeof sounds.completed === 'string' ? sounds.completed : '',
      failed: typeof sounds.failed === 'string' ? sounds.failed : '',
      queueDone: typeof sounds.queueDone === 'string' ? sounds.queueDone : '',
    },
  };
}

/** True when the URL ends in one of the auto-capture extensions. */
export function urlHasExtension(url: string, extensions: string[]): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  const match = /\.([a-z0-9]{1,12})$/i.exec(pathname);
  if (!match) return false;
  return extensions.includes(match[1].toUpperCase());
}

/** True when the address matches one of the excluded domains/prefixes. */
export function isExcludedUrl(url: string, excluded: string[]): boolean {
  const value = url.trim().toLowerCase();
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    host = '';
  }
  return excluded.some((entry) => {
    const rule = entry.trim().toLowerCase();
    if (!rule) return false;
    return host === rule || host.endsWith(`.${rule}`) || value.startsWith(rule);
  });
}

export function categoryForExtension(extension: string, categories: CustomCategory[]): string | null {
  const ext = extension.replace(/^\./, '').toUpperCase();
  for (const category of categories) {
    if (category.extensions.includes(ext)) return category.name;
  }
  return null;
}
