/* Mobdi browser extension — MV3 service worker (Chromium) / event page (Firefox). */
import {
  DEFAULT_CONFIG,
  buildAddRequest,
  bypassActive,
  contextHeaders,
  mergeExtensions,
  shouldSuppressNativeDialog,
  type DownloadMetadata,
  type ExtensionConfig,
} from './protocol';

declare const chrome: any;

const NATIVE_HOST = 'com.mobdi.host';
const BYPASS_WINDOW = 2500;
const HANDLED_TTL = 12000;
const HEADER_TTL = 45000;

const dispositions = new Map<string, string>();
/** Adaptive manifests and googlevideo renditions seen on each tab. */
const streamCache = new Map<number, { url: string; kind: string; mime?: string }[]>();
/** Request headers captured before the browser could open its save dialog. */
const requestHeaders = new Map<string, { headers: Record<string, string>; at: number }>();
/** URLs already handed off, so onDeterminingFilename and onCreated never double-send. */
const handled = new Map<string, number>();
/** URLs restored in the browser after a failed handoff must not be suppressed again. */
const restoring = new Set<string>();

let config: ExtensionConfig = { ...DEFAULT_CONFIG };
let port: any = null;
let nextId = 1;
let bypassUntil = 0;
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: number }>();

/** Every intercepted event is logged so a broken handshake is visible. */
function log(...args: unknown[]): void {
  console.info('[Mobdi]', ...args);
}

function warn(...args: unknown[]): void {
  console.warn('[Mobdi]', ...args);
}

async function loadConfig(): Promise<ExtensionConfig> {
  const stored = await chrome.storage.sync.get(DEFAULT_CONFIG);
  config = { ...DEFAULT_CONFIG, ...stored };
  // An older build may have stored the list as an array; the matcher only
  // understands the comma-separated string form.
  if (Array.isArray(config.extensions)) config = { ...config, extensions: (config.extensions as unknown as string[]).join(',') };
  if (typeof config.extensions !== 'string') config = { ...config, extensions: DEFAULT_CONFIG.extensions };
  return config;
}

/** The toolbar icon says where downloads go: × means the browser keeps them. */
function paintBadge(): void {
  try {
    if (config.enabled) {
      chrome.action.setBadgeText({ text: '' });
      chrome.action.setTitle({ title: 'مبدع | Mobdi — active · click to switch off' });
    } else {
      chrome.action.setBadgeText({ text: '×' });
      chrome.action.setBadgeBackgroundColor({ color: '#ff2d55' });
      chrome.action.setTitle({ title: 'مبدع | Mobdi — off · click to switch on' });
    }
  } catch {
    /* the badge is cosmetic */
  }
}

void loadConfig().then(paintBadge);
chrome.storage.onChanged.addListener((changes: any, area: string) => {
  if (area !== 'sync') return;
  const next = { ...config } as Record<string, unknown>;
  for (const key of Object.keys(changes)) next[key] = changes[key].newValue;
  config = { ...DEFAULT_CONFIG, ...(next as unknown as Partial<ExtensionConfig>) };
  if (changes.enabled) paintBadge();
});

/** How long a browser session waits before asking the app for its list again. */
const EXTENSION_SYNC_TTL = 45000;
let extensionSyncAt = 0;

/** The app's auto-capture list, through the native host or the loopback bridge. */
async function appExtensions(): Promise<string[]> {
  try {
    // `quiet` keeps the host from starting the app just to read this list.
    const answer = await nativeCall({ type: 'extensions', quiet: true }, 6000);
    if (Array.isArray(answer?.extensions)) return answer.extensions.map(String);
  } catch (error) {
    warn('reading the app extensions over native messaging failed:', error instanceof Error ? error.message : String(error));
  }
  const current = config.token ? config : await loadConfig();
  if (!current.token) return [];
  const base = (current.bridgeUrl || DEFAULT_CONFIG.bridgeUrl).replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(`${base}/api/options`, {
      headers: { 'X-Mobdi-Token': current.token },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const options = (await response.json()) as { fileTypes?: { extensions?: unknown } };
    const list = options.fileTypes?.extensions;
    return Array.isArray(list) ? list.map(String) : [];
  } catch (error) {
    warn('reading the app extensions over the bridge failed:', error instanceof Error ? error.message : String(error));
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A file type saved in مبدع → Options → File types must be downloadable from the
 * browser too, so the app's list is merged into this extension's list. Types the
 * extension has of its own are kept.
 */
async function syncExtensions(force = false): Promise<void> {
  if (!force && Date.now() - extensionSyncAt < EXTENSION_SYNC_TTL) return;
  extensionSyncAt = Date.now();
  const added = await appExtensions();
  if (added.length === 0) return;
  await loadConfig();
  const merged = mergeExtensions(config.extensions, added);
  if (merged === config.extensions) return;
  config = { ...config, extensions: merged };
  await chrome.storage.sync.set({ extensions: merged });
  log('merged the app extensions into the browser list', { extensions: merged });
}

const MENU_LINK = 'mobdi-download-link';
const MENU_MEDIA = 'mobdi-download-media';
const MENU_PAGE = 'mobdi-download-page';

/**
 * “تحميل باستخدام مبدع” in the page's right-click menu, the way a download
 * manager offers a single link or a media element to itself.
 */
function buildContextMenus(): void {
  const menus = chrome.contextMenus;
  if (!menus) return;
  try {
    menus.removeAll(() => {
      menus.create({ id: MENU_LINK, title: 'تحميل باستخدام مبدع', contexts: ['link'] });
      menus.create({ id: MENU_MEDIA, title: 'تحميل باستخدام مبدع', contexts: ['image', 'video', 'audio'] });
      // The item is on the page itself (a plain link, an image link, a selection),
      // so it stays available everywhere instead of only on explicit anchors.
      menus.create({ id: MENU_PAGE, title: 'تحميل باستخدام مبدع', contexts: ['page', 'selection', 'frame', 'editable'] });
    });
  } catch (error) {
    warn('the browser refused the context menu', error);
  }
}

function failBadge(tabId: number | undefined): void {
  if (typeof tabId !== 'number') return;
  try {
    chrome.action.setBadgeText({ tabId, text: '!' });
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#ff2d55' });
    setTimeout(() => chrome.action.setBadgeText({ tabId, text: '' }), 3000);
  } catch {
    /* badge is cosmetic */
  }
}

/** First http(s) candidate of the clicked element, then of the page itself. */
function menuUrl(info: any, tab: any): string | undefined {
  const selected = typeof info?.selectionText === 'string' ? info.selectionText.trim() : '';
  const candidates = [selected, info?.linkUrl, info?.srcUrl, info?.frameUrl, tab?.url];
  for (const value of candidates) if (isHttp(value)) return value;
  return undefined;
}

/**
 * Sends the right-clicked link, media file or page to Mobdi and starts it at
 * once, the way a download manager's menu entry behaves.
 */
async function downloadFromMenu(info: any, tab: any): Promise<void> {
  // The link goes through the app's normal hand-off, so "معلومات ملف التحميل"
  // opens first: the user checks the address, the folder and the file size
  // (a gated link that has already expired shows its error there) and then
  // presses "بدء التحميل".
  const url = menuUrl(info, tab);
  const tabId = typeof tab?.id === 'number' ? tab.id : undefined;
  if (!url) {
    warn('the right-click menu found no downloadable URL', { menu: info?.menuItemId });
    failBadge(tabId);
    return;
  }
  const pageUrl = typeof tab?.url === 'string' ? tab.url : undefined;
  const enriched = await contextualMeta({ url, referer: pageUrl, pageUrl }, tabId);
  const cookie = (await cookiesFor(enriched.url)) || cachedHeaders(enriched.url).cookie;
  try {
    const result = await addDownload(enriched, cookie, navigator.userAgent);
    flash(tabId);
    log('context-menu download opened the file info dialog', {
      url,
      prompted: result?.prompted === true,
      duplicate: result?.duplicate === true,
    });
  } catch (error) {
    warn('context-menu download failed', error);
    failBadge(tabId);
  }
}

try {
  chrome.contextMenus?.onClicked.addListener((info: any, tab: any) => {
    if (info?.menuItemId !== MENU_LINK && info?.menuItemId !== MENU_MEDIA && info?.menuItemId !== MENU_PAGE) return;
    // The worker is torn down as soon as the listener returns, so the hand-off is
    // kept in flight by the native port the call opens.
    void downloadFromMenu(info, tab);
  });
} catch {
  /* builds without the contextMenus permission still work through the panel */
}

/**
 * Clicking the toolbar icon switches Mobdi off for every download (the browser
 * takes them again) and on again, so the icon is the one switch for the tool.
 */
chrome.action.onClicked.addListener(async () => {
  const current = await loadConfig();
  const enabled = !current.enabled;
  await chrome.storage.sync.set({ enabled });
  config = { ...current, enabled };
  paintBadge();
  log(enabled ? 'Mobdi switched on from the toolbar' : 'Mobdi switched off from the toolbar — the browser downloads again');
});

/**
 * Throws away the cached native port so the next call launches a fresh host
 * process. A port that outlived the app answers every send with a "disconnected
 * port" error, which is not a transport error the retry loop would recognise.
 */
function dropPort(): void {
  const stale = port;
  port = null;
  if (!stale) return;
  try {
    stale.disconnect();
  } catch {
    /* the process is already gone */
  }
}

function nativePort(): any {
  if (port) return port;
  try {
    const connection = chrome.runtime.connectNative(NATIVE_HOST);
    port = connection;
    connection.onMessage.addListener((message: any) => {
      const entry = pending.get(message?.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(message.id);
      if (message.ok) entry.resolve(message);
      else entry.reject(new Error(message.error ?? 'Mobdi rejected the request'));
    });
    connection.onDisconnect.addListener(() => {
      if (port === connection) port = null;
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.reject(new Error('native host disconnected'));
      }
    });
  } catch {
    port = null;
  }
  return port;
}

function nativeCall(message: Record<string, unknown>, timeout = 10000): Promise<any> {
  const connection = nativePort();
  if (!connection) return Promise.reject(new Error('native host unavailable'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      dropPort();
      reject(new Error('native host timeout'));
    }, timeout) as unknown as number;
    pending.set(id, { resolve, reject, timer });
    try {
      connection.postMessage({ ...message, id });
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      dropPort();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

async function bridgeCall(path: string, body: Record<string, unknown>): Promise<any> {
  const current = config.token ? config : await loadConfig();
  const base = (current.bridgeUrl || DEFAULT_CONFIG.bridgeUrl).replace(/\/$/, '');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (current.token) headers['X-Mobdi-Token'] = current.token;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, token: current.token }),
      signal: controller.signal,
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

const PORT_ERROR =
  /disconnected port|port (is )?closed|message channel|receiving end does not exist|specified native messaging host not found|native messaging host|native host/i;
const TRANSPORT_ERROR =
  /native host (unavailable|disconnected|timeout)|mobdi is not running|fetch failed|failed to fetch|econnrefused|econnreset|enotfound|etimedout|network ?error|socket hang up|address space|permission was denied|disconnected port|port (is )?closed|message channel/i;
function isTransportError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return TRANSPORT_ERROR.test(message);
}

/** One native → bridge attempt pair; both transports log their outcome. */
async function deliverOnce(
  nativeType: string,
  bridgePath: string,
  payload: Record<string, unknown>,
  timeout = 4000,
): Promise<any> {
  await loadConfig();
  if (!config.enabled) throw new Error('Mobdi extension is disabled');
  // The native host starts the desktop app when it is closed and waits for its
  // bridge to answer, so a download handed over to a stopped app still lands
  // there instead of falling back to the browser's save dialog.
  try {
    const result = await nativeCall({ ...payload, type: nativeType }, timeout);
    log(`delivered ${nativeType} via native messaging`, { url: payload.url, ok: result?.ok !== false });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warn(`${nativeType} over native messaging failed:`, message);
    // A registered host can answer with a transport error of its own when the app
    // is not on the port it recorded; the loopback bridge may still be reachable.
    if (!isTransportError(error)) throw error;
    try {
      const result = await bridgeCall(bridgePath, payload);
      log(`delivered ${nativeType} via loopback bridge`, { url: payload.url, bridge: config.bridgeUrl, ok: true });
      return result;
    } catch (bridgeError) {
      const detail = bridgeError instanceof Error ? bridgeError.message : String(bridgeError);
      warn(`${nativeType} over the loopback bridge failed:`, detail, config.bridgeUrl);
      if (/invalid extension token|unauthori[sz]ed|401/i.test(detail)) {
        throw new Error('Mobdi rejected the request — copy the extension token from Mobdi → Options → General into the extension options');
      }
      if (/address space|permission was denied|failed to fetch|networkerror/i.test(detail)) {
        throw new Error('Mobdi could not be reached — start Mobdi once so it registers the browser host, then try again');
      }
      throw bridgeError;
    }
  }
}

/**
 * Native messaging first, authenticated loopback bridge as the fallback.  If the
 * desktop app was still starting up, both transports fail with a connection
 * error; retrying a few times covers that window instead of restoring the
 * download into the browser.
 */
async function deliver(
  nativeType: string,
  bridgePath: string,
  payload: Record<string, unknown>,
  timeout = 4000,
): Promise<any> {
  const delays = [0, 700, 1600, 2600];
  let lastError: unknown = new Error('Mobdi did not answer');
  for (const delay of delays) {
    if (delay > 0) {
      log(`retrying ${nativeType} in ${delay}ms (the desktop app may still be starting)`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      return await deliverOnce(nativeType, bridgePath, payload, timeout);
    } catch (error) {
      lastError = error;
      if (!isTransportError(error)) throw error;
      // A dead port must be reopened, otherwise every retry fails the same way
      // and the browser is handed the download (with its save dialog) instead.
      const message = error instanceof Error ? error.message : String(error);
      if (PORT_ERROR.test(message)) {
        log('native port is dead — opening a fresh native host connection');
        dropPort();
      }
    }
  }
  throw lastError;
}

/** Read-only reachability probe used by the options page badge and the popup. */
async function healthCheck(): Promise<{ ok: boolean; transport?: string; app?: string; error?: string }> {
  const current = config.token ? config : await loadConfig();
  const base = (current.bridgeUrl || DEFAULT_CONFIG.bridgeUrl).replace(/\/$/, '');
  const headers: Record<string, string> = {};
  if (current.token) headers['X-Mobdi-Token'] = current.token;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${base}/api/health`, { headers, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    log('health ok', { bridge: base, app: data.app, version: data.version });
    return { ok: true, transport: 'bridge', app: data.app ?? 'Mobdi' };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    warn('health check failed', base, detail);
    return { ok: false, error: detail };
  } finally {
    clearTimeout(timer);
  }
}

/** The browser headers the extension saw for this exact URL, while still fresh. */
function capturedContext(url: string | undefined): {
  cookie?: string;
  userAgent?: string;
  referer?: string;
  authorization?: string;
  origin?: string;
} {
  const hit = cachedHeaders(url);
  return {
    cookie: hit.cookie,
    userAgent: hit['user-agent'],
    referer: hit.referer,
    authorization: hit.authorization,
    origin: hit.origin,
  };
}

/**
 * The header set the desktop engine replays on every range request. Values the
 * browser actually sent for this URL win over the generic session defaults, so a
 * signed googlevideo link is fetched exactly like the page fetched it.
 */
function downloadHeaders(meta: DownloadMetadata, cookie?: string, userAgent?: string): Record<string, string> {
  const captured = capturedContext(meta.url);
  return contextHeaders(
    cookie || captured.cookie,
    userAgent || captured.userAgent,
    meta.referer || captured.referer,
    meta.authorization || captured.authorization,
    captured.origin,
  );
}

async function addDownload(meta: DownloadMetadata, cookie?: string, userAgent?: string): Promise<any> {
  const payload = buildAddRequest(meta, cookie, userAgent);
  payload.headers = downloadHeaders(meta, cookie, userAgent);
  // One hand-off starts the app when it is closed, which takes a few seconds.
  return deliver('add', '/api/handoff', payload, 70000);
}

async function addStream(
  url: string,
  variantUrl?: string,
  cookie?: string,
  userAgent?: string,
  referer?: string,
): Promise<any> {
  const agent = userAgent || navigator.userAgent;
  return deliver(
    'addStream',
    '/api/handoff/stream',
    {
      url,
      variantUrl,
      referer,
      cookie,
      userAgent: agent,
      headers: downloadHeaders({ url, referer }, cookie, agent),
    },
    70000,
  );
}

async function probeStream(url: string, cookie?: string, referer?: string): Promise<any> {
  return deliver('probeStream', '/api/streams/probe', {
    url,
    referer,
    headers: downloadHeaders({ url, referer }, cookie, navigator.userAgent),
  });
}

async function cookiesFor(url: string): Promise<string | undefined> {
  try {
    const list = await chrome.cookies.getAll({ url });
    if (!list?.length) return undefined;
    return list.map((cookie: any) => `${cookie.name}=${cookie.value}`).join('; ');
  } catch {
    return undefined;
  }
}

function flash(tabId: number | undefined): void {
  if (typeof tabId !== 'number') return;
  try {
    chrome.action.setBadgeText({ tabId, text: '↓' });
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#00e5ff' });
    setTimeout(() => chrome.action.setBadgeText({ tabId, text: '' }), 2500);
  } catch {
    /* badge is cosmetic */
  }
}

/* ------------------------------------------------------------------ capture */

function rememberHeaders(details: any): void {
  const headers: Record<string, string> = {};
  for (const header of details.requestHeaders ?? []) {
    const name = String(header.name ?? '').toLowerCase();
    if (name === 'cookie' || name === 'referer' || name === 'authorization' || name === 'user-agent' || name === 'origin') {
      headers[name] = String(header.value ?? '');
    }
  }
  if (!Object.keys(headers).length) return;
  requestHeaders.set(details.url, { headers, at: Date.now() });
  if (requestHeaders.size > 500) {
    const oldest = requestHeaders.keys().next().value;
    if (oldest) requestHeaders.delete(oldest);
  }
}

function cachedHeaders(url: string | undefined): Record<string, string> {
  if (!url) return {};
  const hit = requestHeaders.get(url);
  if (!hit) return {};
  if (Date.now() - hit.at > HEADER_TTL) {
    requestHeaders.delete(url);
    return {};
  }
  return hit.headers;
}

function rememberStream(tabId: number, url: string, kind: string, mime?: string): void {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const list = streamCache.get(tabId) ?? [];
  if (!list.some((entry) => entry.url === url)) list.push({ url, kind, mime });
  streamCache.set(tabId, list.slice(-40));
}

try {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details: any) => rememberHeaders(details),
    { urls: ['<all_urls>'] },
    ['requestHeaders', 'extraHeaders'],
  );
} catch {
  /* Firefox builds without extraHeaders still get Referer and User-Agent */
  try {
    chrome.webRequest.onBeforeSendHeaders.addListener(
      (details: any) => rememberHeaders(details),
      { urls: ['<all_urls>'] },
      ['requestHeaders'],
    );
  } catch {
    /* header capture is best-effort */
  }
}

/* Capture Content-Disposition and adaptive manifests. */
chrome.webRequest.onHeadersReceived.addListener(
  (details: any) => {
    const headers = details.responseHeaders ?? [];
    let mime = '';
    for (const header of headers) {
      const name = String(header.name ?? '').toLowerCase();
      if (name === 'content-disposition') dispositions.set(details.url, String(header.value ?? ''));
      if (name === 'content-type') mime = String(header.value ?? '');
    }
    if (dispositions.size > 400) {
      const oldest = dispositions.keys().next().value;
      if (oldest) dispositions.delete(oldest);
    }

    const manifest = /\.(m3u8|mpd)(\?|$)/i.test(details.url);
    if (!manifest) return;
    const kind = /\.mpd(\?|$)/i.test(details.url) ? 'dash' : 'hls';
    rememberStream(details.tabId, details.url, kind, mime);
    if (typeof details.tabId === 'number' && details.tabId >= 0) {
      chrome.tabs
        .sendMessage(details.tabId, { type: 'mobdi:stream-detected', url: details.url, kind, mime })
        .catch(() => undefined);
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders', 'extraHeaders'],
);

chrome.tabs.onRemoved.addListener((tabId: number) => streamCache.delete(tabId));

/* ------------------------------------------------------- download suppression */

function isBypassed(): boolean {
  return bypassActive(bypassUntil, Date.now());
}

function markHandled(url: string): void {
  handled.set(url, Date.now());
  if (handled.size > 200) {
    const oldest = handled.keys().next().value;
    if (oldest) handled.delete(oldest);
  }
}

function wasHandled(url: string): boolean {
  const at = handled.get(url);
  if (!at) return false;
  if (Date.now() - at > HANDLED_TTL) {
    handled.delete(url);
    return false;
  }
  return true;
}

function metaFor(item: any): DownloadMetadata {
  const url = item.finalUrl || item.url;
  return {
    url,
    filename: String(item.filename ?? '').split(/[\\/]/).pop() || undefined,
    mime: item.mime,
    disposition: dispositions.get(url) ?? dispositions.get(item.url),
    referer: typeof item.referrer === 'string' && item.referrer ? item.referrer : cachedHeaders(url).referer,
  };
}

function isHttp(url: string | undefined): boolean {
  return typeof url === 'string' && /^https?:/i.test(url);
}

async function eraseItem(id: number | undefined): Promise<void> {
  if (typeof id !== 'number') return;
  try {
    await chrome.downloads.cancel(id);
  } catch {
    /* already cancelled or finished */
  }
  try {
    await chrome.downloads.erase({ id });
  } catch {
    /* erased by the browser already */
  }
}

async function contextualMeta(meta: DownloadMetadata, tabId?: number): Promise<DownloadMetadata> {
  const cached = cachedHeaders(meta.url);
  let referer: string | undefined = meta.referer || cached.referer;
  if (!referer && typeof tabId === 'number' && tabId >= 0) {
    try {
      referer = (await chrome.tabs.get(tabId)).url ?? undefined;
    } catch {
      referer = undefined;
    }
  }
  return {
    ...meta,
    referer,
    pageUrl: meta.pageUrl ?? referer,
    authorization: meta.authorization ?? cached.authorization,
  };
}

/**
 * Hand the download to Mobdi. The browser copy is already cancelled when this
 * runs, so any transport failure restores a normal browser download instead of
 * leaving the user with nothing.
 */
async function handoff(meta: DownloadMetadata, item: any): Promise<void> {
  const tabId = typeof item?.tabId === 'number' && item.tabId >= 0 ? item.tabId : undefined;
  const enriched = await contextualMeta(meta, tabId);
  const cookie = (await cookiesFor(enriched.url)) || cachedHeaders(enriched.url).cookie;
  const userAgent = navigator.userAgent;
  try {
    const result = await addDownload(enriched, cookie, userAgent);
    log('handoff accepted', { url: enriched.url, prompted: result?.prompted === true, queued: result?.queued });
    flash(tabId);
  } catch (error) {
    warn('handoff failed, restoring the browser download', error);
    restoring.add(enriched.url);
    setTimeout(() => restoring.delete(enriched.url), 15000);
    try {
      await chrome.downloads.download({ url: enriched.url, saveAs: false });
    } catch {
      restoring.delete(enriched.url);
      /* the URL may no longer be reachable; nothing else to try */
    }
  } finally {
    await eraseItem(item?.id);
  }
}

/**
 * Earliest hook: Chrome asks for a filename before the browser picks a target or
 * shows its save UI. Returning `true` holds the suggestion, and the item is
 * cancelled without ever suggesting a name, so no browser download (and no
 * native dialog) gets created while the file travels to Mobdi.
 */
try {
  chrome.downloads.onDeterminingFilename.addListener((item: any) => {
    // Refresh the app's file-type list in the background; the decision below
    // uses whatever is known now and the next download sees the merged list.
    void syncExtensions().catch(() => undefined);
    const meta = metaFor(item);
    if (!isHttp(meta.url) || restoring.has(meta.url)) return undefined;
    if (!shouldSuppressNativeDialog(meta, config, isBypassed())) {
      log('download left to the browser', { url: meta.url, filename: meta.filename });
      return undefined;
    }
    log('intercepted download', { url: meta.url, filename: meta.filename, mime: meta.mime });
    if (wasHandled(meta.url)) {
      void eraseItem(item.id);
      return true;
    }
    markHandled(meta.url);
    void (async () => {
      await eraseItem(item.id);
      await handoff(meta, item);
    })();
    return true;
  });
} catch {
  /* Firefox has no filename stage; onCreated below still suppresses the dialog */
}

/* Fallback for builds (and paths) where only onCreated fires. */
chrome.downloads.onCreated.addListener(async (item: any) => {
  // A type saved in the app after the last sync is picked up here before the
  // download is judged, so a brand-new extension is captured on first use.
  await syncExtensions().catch(() => undefined);
  await loadConfig();
  const meta = metaFor(item);
  if (!isHttp(meta.url) || restoring.has(meta.url)) return;
  if (!shouldSuppressNativeDialog(meta, config, isBypassed())) return;
  log('intercepted download (onCreated)', { url: meta.url, filename: meta.filename });
  if (wasHandled(meta.url)) {
    await eraseItem(item.id);
    return;
  }
  markHandled(meta.url);
  await eraseItem(item.id);
  await handoff(meta, item);
});

/* -------------------------------------------------------------- video pages */

/**
 * A page with a video (YouTube, Facebook, TikTok, Instagram, X, …): the desktop
 * app resolves every quality, the audio and the subtitles through yt-dlp. The
 * extension only asks it to open that page's video dialog.
 */
/**
 * The qualities, the audio and the subtitles of a video page, for the button's
 * own dropdown menu so the user picks a quality before any dialog opens.
 */
async function probeVideoPage(message: any): Promise<any> {
  if (typeof message?.url !== 'string' || !/^https?:/i.test(message.url)) {
    throw new Error('url is required');
  }
  try {
    const result = await nativeCall({ type: 'probeVideo', url: message.url }, 70000);
    log('read the video qualities through native messaging', { url: message.url });
    return result?.probe;
  } catch (error) {
    warn('reading the video qualities over native messaging failed:', error instanceof Error ? error.message : String(error));
    const probe = await bridgeCall('/api/video/probe', { url: message.url });
    log('read the video qualities through the bridge', { url: message.url });
    return probe;
  }
}

async function openVideoPage(message: any): Promise<any> {
  if (typeof message?.url !== 'string' || !/^https?:/i.test(message.url)) {
    throw new Error('url is required');
  }
  const payload: Record<string, unknown> = { url: message.url };
  // The quality chosen in the page's own menu; the dialog opens on it.
  if (typeof message.formatId === 'string' && message.formatId) payload.formatId = message.formatId;
  // The desktop app binds a random loopback port, so the native host — which
  // knows the real port and token from bridge.json — is asked first. The bridge
  // URL from the options stays as the fallback for a manually configured port.
  try {
    const result = await nativeCall({ type: 'openVideo', ...payload }, 70000);
    log('opened the video dialog through native messaging', { url: message.url, formatId: payload.formatId });
    return result?.opened ?? { opened: true };
  } catch (error) {
    warn('opening the video dialog over native messaging failed:', error instanceof Error ? error.message : String(error));
    const result = await bridgeCall('/api/video/handoff', payload);
    log('opened the video dialog through the bridge', { url: message.url, formatId: payload.formatId });
    return result;
  }
}

/**
 * The subtitle rows of the button's menu: the chosen caption track is saved as
 * an `.srt` next to the video downloads (no dialog, no player round-trip).
 */
async function downloadSubtitleTrack(message: any): Promise<any> {
  if (typeof message?.url !== 'string' || !/^https?:/i.test(message.url)) {
    throw new Error('url is required');
  }
  if (typeof message?.lang !== 'string' || !message.lang) {
    throw new Error('lang is required');
  }
  const payload = { url: message.url, lang: message.lang, title: message.title };
  try {
    const result = await nativeCall({ type: 'downloadSubs', ...payload }, 160000);
    log('saved the subtitle through native messaging', { url: message.url, lang: message.lang });
    return result?.saved ?? result;
  } catch (error) {
    warn('saving the subtitle over native messaging failed:', error instanceof Error ? error.message : String(error));
    const saved = await bridgeCall('/api/video/subtitles', payload);
    log('saved the subtitle through the bridge', { url: message.url, lang: message.lang });
    return saved;
  }
}

/* Messages from the in-page media panel and the options page. */
chrome.runtime.onMessage.addListener((message: any, sender: any, sendResponse: any) => {
  if (!message || typeof message.type !== 'string') return false;
  const run = async (): Promise<any> => {
    switch (message.type) {
      case 'mobdi:add': {
        const meta: DownloadMetadata = {
          url: message.url,
          filename: message.filename,
          mime: message.mime,
          referer: message.referer,
          pageUrl: message.pageUrl,
        };
        const enriched = await contextualMeta(meta, sender?.tab?.id);
        const cookie = (await cookiesFor(enriched.url)) || cachedHeaders(enriched.url).cookie;
        return addDownload(enriched, cookie, navigator.userAgent);
      }
      case 'mobdi:add-stream':
        return addStream(message.url, message.variantUrl, message.cookie, message.userAgent, message.referer);
      case 'mobdi:probe':
        return probeStream(message.url, message.cookie, message.referer);
      case 'mobdi:video-probe':
        return probeVideoPage(message);
      case 'mobdi:video-page':
        return openVideoPage(message);
      case 'mobdi:video-subs':
        return downloadSubtitleTrack(message);
      case 'mobdi:streams': {
        const tabId = typeof sender?.tab?.id === 'number' ? sender.tab.id : -1;
        return streamCache.get(tabId) ?? [];
      }
      case 'mobdi:bypass':
        bypassUntil = Date.now() + BYPASS_WINDOW;
        return { until: bypassUntil };
      case 'mobdi:config':
        void syncExtensions();
        return loadConfig();
      case 'mobdi:sync-extensions':
        await syncExtensions(true);
        return loadConfig();
      case 'mobdi:status':
        return healthCheck();
      default:
        return { ok: false, error: 'unknown message' };
    }
  };
  void run()
    .then((value) => sendResponse({ ok: true, value }))
    .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.sync.get(DEFAULT_CONFIG);
  await chrome.storage.sync.set({ ...DEFAULT_CONFIG, ...stored });
  await loadConfig();
  paintBadge();
  buildContextMenus();
  await syncExtensions(true);
});

chrome.runtime.onStartup?.addListener(() => {
  void loadConfig().then(paintBadge);
  buildContextMenus();
  void syncExtensions(true);
});

// The service worker is suspended between events: a minute alarm keeps asking
// the app for a list it may have saved since the last hand-off, and the menus
// are rebuilt because a reloaded worker loses nothing but a clear is harmless.
buildContextMenus();
void syncExtensions(true);
try {
  chrome.alarms?.create('mobdi-extension-sync', { periodInMinutes: 1 });
  chrome.alarms?.onAlarm.addListener((alarm: any) => {
    if (alarm?.name === 'mobdi-extension-sync') void syncExtensions(true);
  });
} catch {
  /* alarms unavailable: the sync still runs when the worker wakes up */
}
