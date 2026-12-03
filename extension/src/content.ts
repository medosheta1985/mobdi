/* In-page Mobdi button: "Download this video" on any page that has one —
 * YouTube, Facebook, TikTok, Instagram, X, Vimeo, … The button hands the page
 * URL to Mobdi, which resolves every quality and the audio, then asks where to
 * save; the subtitle tracks are chosen in the app's download-info window.
 * Everything lives in a shadow root so the page's own CSS cannot break it. */
declare const chrome: any;

document.documentElement.dataset.mobdiContent = '1';

const arabic = /^ar/i.test(navigator.language ?? '');
const L = (ar: string, en: string): string => (arabic ? ar : en);

const TEXT = {
  button: L('تحميل هذا الفيديو', 'Download this video'),
  heading: L('مبدع · تحميل الفيديو', 'Mobdi · download video'),
  hint: L('كل الجودات والصوت', 'Every quality and the audio'),
  failed: L('تعذّر الوصول إلى مبدع. شغّل التطبيق ثم أعد المحاولة.', 'Mobdi is not reachable. Start the app and try again.'),
  hide: L('إخفاء', 'Hide'),
  choose: L('اختر الجودة', 'Choose a quality'),
  reading: L('جارٍ قراءة الجودات…', 'Reading the qualities…'),
  noFormats: L('لا توجد جودات على هذه الصفحة', 'No qualities on this page'),
  opened: L('تم فتح مبدع بالجودة المختارة', 'Mobdi opened with the quality you picked'),
};

const VIDEO_HOSTS =
  /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|facebook\.com|fb\.watch|instagram\.com|tiktok\.com|twitter\.com|x\.com|vimeo\.com|dailymotion\.com|dai\.ly|twitch\.tv|reddit\.com|redd\.it|pinterest\.com|snapchat\.com|linkedin\.com|soundcloud\.com|rumble\.com|odysee\.com|bitchute\.com|streamable\.com|bilibili\.com|ok\.ru|vk\.com|tumblr\.com|likee\.video|kwai\.com|shahid\.net|anghami\.com|spotify\.com)$/i;

function sendToBackground(message: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (answer: any) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!answer?.ok) {
        reject(new Error(answer?.error ?? 'Mobdi is not available'));
        return;
      }
      resolve(answer.value);
    });
  });
}

/**
 * YouTube's home, search, channel and playlist pages are grids of thumbnails
 * with no single video behind them, so the button only belongs on a video page:
 * `/watch?v=…`, `/shorts/<id>`, `/live/<id>`, `/embed/<id>`, `/v/<id>` or a
 * youtu.be short link.
 */
function youtubeVideoPage(): boolean {
  const host = location.hostname.toLowerCase();
  if (host === 'youtu.be') return location.pathname.length > 1;
  if (!/(^|\.)youtube(-nocookie)?\.com$/.test(host)) return false;
  const path = location.pathname;
  if (/^\/watch\/?$/i.test(path)) return new URLSearchParams(location.search).has('v');
  return /^\/(shorts|live|embed|v|clip)\/[^/]+/i.test(path);
}

/** YouTube, Vimeo, Facebook and TikTok players embedded in another page. */
const KNOWN_EMBED = /(youtube\.com\/embed|youtu\.be\/|player\.vimeo\.com|facebook\.com\/plugins\/video|tiktok\.com\/embed)/i;

/**
 * An embedded player counts as the page's video only when it fills the viewport
 * the way a player page does. A 300px support or ad video inside an article is
 * not a video page, so the button stays off those sites.
 */
const EMBED_SHARE = 0.35;

/** The biggest player on screen: an HTML5 <video> or a known embed frame. */
function biggestPlayer(): HTMLVideoElement | HTMLIFrameElement | null {
  let best: HTMLVideoElement | HTMLIFrameElement | null = null;
  let area = 0;
  for (const node of Array.from(document.querySelectorAll<HTMLVideoElement | HTMLIFrameElement>('video, iframe[src]'))) {
    if (node.tagName === 'IFRAME' && !KNOWN_EMBED.test((node as HTMLIFrameElement).src || '')) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width < 240 || rect.height < 140) continue;
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
    if (rect.right <= 0 || rect.left >= window.innerWidth) continue;
    if (rect.width * rect.height <= area) continue;
    area = rect.width * rect.height;
    best = node;
  }
  return best;
}

/**
 * The button is for pages that really play a video: a known video platform, a
 * large HTML5 player, or an embed that is the page's main content. A page that
 * merely hosts a small embedded clip (a blog's support video) gets nothing.
 */
function hasVideo(): boolean {
  // Every YouTube page matches VIDEO_HOSTS, so the site is narrowed first.
  if (/(^|\.)youtube(-nocookie)?\.com$|^youtu\.be$/i.test(location.hostname)) return youtubeVideoPage();
  if (VIDEO_HOSTS.test(location.hostname)) return true;
  const player = biggestPlayer();
  if (!player) {
    const meta = document.querySelector(
      'meta[property="og:video"], meta[property="og:video:url"], meta[property="twitter:player"]',
    );
    return Boolean(meta);
  }
  if (player.tagName === 'VIDEO') return true;
  const rect = player.getBoundingClientRect();
  const viewport = window.innerWidth * window.innerHeight;
  return viewport > 0 && (rect.width * rect.height) / viewport >= EMBED_SHARE;
}

let hostEl: HTMLElement | null = null;
let statusEl: HTMLElement | null = null;
let menuEl: HTMLElement | null = null;
let timer: number | null = null;
let dismissed = false;
/** Follows the toolbar switch: off means the browser downloads by itself. */
let extensionOn = true;
/** The pill itself, measured so it can be kept inside the video frame. */
let buttonEl: HTMLButtonElement | null = null;

/** The Mobdi app mark, when the browser exposes the bundled artwork. */
function brandIcon(): string {
  try {
    return chrome?.runtime?.getURL ? chrome.runtime.getURL('icons/icon48.png') : '';
  } catch {
    return '';
  }
}

/** The dropdown under the button: the qualities, like a download manager's. */
function menu(): HTMLElement {
  if (menuEl) return menuEl;
  menuEl = document.createElement('div');
  menuEl.id = 'mobdi-video-menu';
  menuEl.style.cssText = [
    'display: none',
    'flex-direction: column',
    'gap: 3px',
    'min-width: 232px',
    'max-width: 320px',
    'max-height: 420px',
    'overflow-y: auto',
    'padding: 7px',
    'border-radius: 12px',
    'color: #eaf6ff',
    'font-family: "Segoe UI", system-ui, sans-serif',
    'font-size: 12.5px',
    'text-align: start',
    'background: rgba(6, 12, 28, 0.97)',
    'border: 1px solid rgba(0, 229, 255, 0.35)',
    'box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55)',
  ].join(';');
  return menuEl;
}

/** A line of the dropdown: a heading, a note, or the reason nothing loaded. */
function menuLine(text: string, tint: string): HTMLElement {
  const line = document.createElement('div');
  line.textContent = text;
  line.style.cssText = `font-size: 11.5px; color: ${tint}; padding: 2px 4px;`;
  return line;
}

/** Reads a byte count as a short size line (`128 MB`, `1.20 GB`). */
function bytesText(bytes: number, estimated = false): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  const mark = estimated ? '~' : '';
  if (mb >= 1024) return `${mark}${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 100) return `${mark}${Math.round(mb)} MB`;
  return `${mark}${mb.toFixed(1)} MB`;
}

/** One quality: the rendition on the left, its size on the right. */
function qualityRow(label: string, size: string, note: string, onPick: () => void): HTMLButtonElement {
  const row = document.createElement('button');
  row.type = 'button';
  row.title = note || label;
  row.style.cssText = [
    'all: unset',
    'cursor: pointer',
    'display: flex',
    'align-items: center',
    'gap: 10px',
    'padding: 6px 9px',
    'border-radius: 8px',
    'color: #eaf6ff',
    'font-size: 12.5px',
    'text-align: start',
    'background: rgba(9, 24, 46, 0.9)',
    'border: 1px solid rgba(0, 229, 255, 0.18)',
    'white-space: nowrap',
    'overflow: hidden',
  ].join(';');
  const name = document.createElement('span');
  name.textContent = label;
  name.style.cssText = 'flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis;';
  const amount = document.createElement('span');
  amount.textContent = size || '—';
  amount.style.cssText = 'flex: none; color: #8fd8f5; font-size: 11.5px; font-variant-numeric: tabular-nums;';
  row.append(name, amount);
  row.addEventListener('mouseenter', () => {
    row.style.borderColor = 'rgba(0, 229, 255, 0.6)';
    row.style.background = 'rgba(0, 229, 255, 0.16)';
  });
  row.addEventListener('mouseleave', () => {
    row.style.borderColor = 'rgba(0, 229, 255, 0.18)';
    row.style.background = 'rgba(9, 24, 46, 0.9)';
  });
  row.addEventListener('click', onPick);
  return row;
}

function closeMenu(): void {
  if (menuEl) menuEl.style.display = 'none';
}

function menuShown(): boolean {
  return Boolean(menuEl && menuEl.style.display === 'flex');
}

/** Fills the dropdown with the qualities the app resolved for this page. */
function fillMenu(probe: any): void {
  const panel = menu();
  panel.replaceChildren();
  const title = String(probe?.title ?? '').trim();
  if (title) panel.append(menuLine(title.slice(0, 80), '#8fd8f5'));
  const formats = Array.isArray(probe?.formats) ? probe.formats : [];
  if (formats.length === 0) {
    panel.append(menuLine(TEXT.noFormats, '#ffb4c4'));
    return;
  }
  for (const format of formats) {
    const id = String(format?.id ?? '');
    if (!id) continue;
    // The app already labelled the size (with `~` when it is an estimate);
    // older payloads only carry the byte count.
    const size = String(format?.sizeLabel ?? '').trim() || bytesText(Number(format?.size ?? 0));
    panel.append(
      qualityRow(String(format?.label ?? id), size, String(format?.note ?? ''), () => {
        void chooseQuality(id);
      }),
    );
  }
}


/** Hands the chosen quality to Mobdi, which opens its dialog already on it. */
async function chooseQuality(formatId: string): Promise<void> {
  closeMenu();
  try {
    await sendToBackground({ type: 'mobdi:video-page', url: location.href, formatId });
    showStatus(TEXT.opened, true);
  } catch {
    showStatus(TEXT.failed, false);
  }
}

/** Opens the dropdown and reads the page's qualities through the app. */
async function toggleMenu(): Promise<void> {
  if (menuShown()) {
    closeMenu();
    return;
  }
  const panel = menu();
  panel.replaceChildren(menuLine(TEXT.reading, '#bfe9ff'));
  panel.style.display = 'flex';
  try {
    const probe = await sendToBackground({ type: 'mobdi:video-probe', url: location.href });
    if (menuShown()) fillMenu(probe);
  } catch (error) {
    if (!menuShown()) return;
    const detail = error instanceof Error ? error.message : String(error);
    panel.replaceChildren(menuLine(detail || TEXT.failed, '#ffb4c4'));
  }
}

function ensureButton(): void {
  if (hostEl && document.documentElement.contains(hostEl)) return;
  hostEl = document.createElement('div');
  hostEl.id = 'mobdi-video-button';
  hostEl.style.cssText = 'all: initial; position: fixed; z-index: 2147483000; inset-inline-end: 14px; top: 10px;';
  const root = hostEl.attachShadow({ mode: 'open' });
  const wrap = document.createElement('div');
  wrap.style.cssText = [
    'font-family: "Segoe UI", system-ui, sans-serif',
    'display: flex',
    'flex-direction: column',
    'align-items: flex-end',
    'gap: 6px',
    'direction: ' + (arabic ? 'rtl' : 'ltr'),
  ].join(';');

  const button = document.createElement('button');
  button.type = 'button';
  buttonEl = button;
  button.style.cssText = [
    'all: unset',
    'cursor: pointer',
    'display: inline-flex',
    'align-items: center',
    'gap: 8px',
    'padding: 8px 14px',
    'border-radius: 999px',
    'color: #eaf6ff',
    'font-size: 13px',
    'font-weight: 600',
    'background: rgba(6, 12, 28, 0.88)',
    'border: 1px solid rgba(0, 229, 255, 0.45)',
    'box-shadow: 0 10px 30px rgba(0, 229, 255, 0.22), 0 0 0 1px rgba(0, 229, 255, 0.12) inset',
    'backdrop-filter: blur(6px)',
    'transition: transform .15s ease, box-shadow .15s ease',
  ].join(';');
  // The button wears the app's own mark instead of a generic arrow.
  const markSrc = brandIcon();
  if (markSrc) {
    const mark = document.createElement('img');
    mark.src = markSrc;
    mark.alt = '';
    mark.draggable = false;
    mark.style.cssText =
      'width: 20px; height: 20px; display: block; object-fit: contain; filter: drop-shadow(0 0 6px rgba(0, 229, 255, 0.55));';
    mark.addEventListener('error', () => mark.remove());
    button.append(mark);
  }
  const label = document.createElement('span');
  label.textContent = TEXT.button;
  button.append(label);
  button.title = `${TEXT.heading} — ${TEXT.hint}`;
  button.addEventListener('mouseenter', () => {
    button.style.transform = 'translateY(-1px)';
  });
  button.addEventListener('mouseleave', () => {
    button.style.transform = 'none';
  });

  statusEl = document.createElement('div');
  statusEl.style.cssText = [
    'font-size: 11.5px',
    'color: #bfe9ff',
    'background: rgba(6, 12, 28, 0.82)',
    'border: 1px solid rgba(0, 229, 255, 0.3)',
    'border-radius: 10px',
    'padding: 6px 10px',
    'max-width: 260px',
    'display: none',
    'box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35)',
  ].join(';');

  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.title = TEXT.hide;
  close.style.cssText = [
    'all: unset',
    'cursor: pointer',
    'position: absolute',
    'top: -8px',
    'inset-inline-start: -8px',
    'width: 18px',
    'height: 18px',
    'border-radius: 50%',
    'display: grid',
    'place-items: center',
    'font-size: 12px',
    'color: #9fd9ff',
    'background: rgba(6, 12, 28, 0.9)',
    'border: 1px solid rgba(0, 229, 255, 0.35)',
  ].join(';');
  close.addEventListener('click', () => {
    dismissed = true;
    hideButton();
  });

  const holder = document.createElement('div');
  holder.style.cssText = 'position: relative; display: flex;';
  holder.append(button, close);
  wrap.append(statusEl, holder, menu());
  root.append(wrap);
  document.documentElement.append(hostEl);

  // The button opens the quality list itself: no dialog, no guessing, and the
  // download window appears already on the rendition the user clicked.
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    void toggleMenu();
  });
}

function showStatus(message: string, ok: boolean): void {
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.style.display = 'block';
  statusEl.style.color = ok ? '#bfe9ff' : '#ffb4c4';
  statusEl.style.borderColor = ok ? 'rgba(0, 229, 255, 0.3)' : 'rgba(255, 90, 120, 0.45)';
  if (timer) window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (statusEl) statusEl.style.display = 'none';
  }, 5000);
}

function hideButton(): void {
  closeMenu();
  if (hostEl) hostEl.style.display = 'none';
}

/** The rectangle of the player on screen: the biggest visible <video>, else a
 * known embed frame. The button belongs inside that rectangle, not floating at
 * the page's edge where it covers a site's own header. */
function playerRect(): DOMRect | null {
  const player = biggestPlayer();
  return player ? player.getBoundingClientRect() : null;
}

/**
 * Keeps the button inside the player's rectangle: pinned to its top-right
 * corner, then clamped to the frame's edges and to the part of it that is on
 * screen, so it never spills over the page's own header or outside the video.
 * With no player to sit in it falls back to the page's top-right corner.
 */
function positionButton(): void {
  if (!hostEl || !buttonEl) return;
  const rect = playerRect();
  if (!rect) {
    // A page that does have a player but has scrolled it away gets no button at
    // all: anchoring it to the page corner would put it outside the video.
    if (document.querySelector('video, iframe[src]')) {
      hostEl.style.visibility = 'hidden';
      return;
    }
    hostEl.style.visibility = 'visible';
    hostEl.style.top = '10px';
    hostEl.style.insetInlineEnd = '14px';
    return;
  }
  const pad = 10;
  const width = buttonEl.offsetWidth || 180;
  const height = buttonEl.offsetHeight || 38;
  // Only the on-screen part of the frame can hold the button.
  const left = Math.max(rect.left, 0);
  const top = Math.max(rect.top, 0);
  const right = Math.min(rect.right, window.innerWidth);
  const bottom = Math.min(rect.bottom, window.innerHeight);
  if (right - left < width + pad * 2 || bottom - top < height + pad * 2) {
    // The player is scrolled away or too small: stay hidden instead of spilling.
    hostEl.style.visibility = 'hidden';
    return;
  }
  hostEl.style.visibility = 'visible';
  const topEdge = Math.min(top + pad, bottom - height - pad);
  // Both edges of the pill stay inside the frame, not only its corner.
  const rightEdge = Math.max(left + pad + width, right - pad);
  hostEl.style.top = `${Math.round(topEdge)}px`;
  hostEl.style.insetInlineEnd = `${Math.round(window.innerWidth - rightEdge)}px`;
  // The quality list unfolds inside the frame as well, never past its bottom.
  if (menuEl) menuEl.style.maxHeight = `${Math.max(140, Math.round(bottom - topEdge - height - 24))}px`;
}

function refresh(): void {
  if (!extensionOn) {
    hideButton();
    return;
  }
  if (dismissed) return;
  if (hasVideo()) {
    ensureButton();
    positionButton();
    if (hostEl) hostEl.style.display = 'block';
  } else {
    hideButton();
  }
}

let scrollFrame = 0;
const reposition = (): void => {
  if (scrollFrame) return;
  scrollFrame = window.requestAnimationFrame(() => {
    scrollFrame = 0;
    positionButton();
  });
};
window.addEventListener('scroll', reposition, { passive: true, capture: true });
window.addEventListener('resize', reposition);
document.addEventListener('fullscreenchange', reposition);

// The dropdown closes like a native menu: a click elsewhere or Escape.
document.addEventListener(
  'click',
  (event) => {
    if (!menuShown()) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (hostEl && path.includes(hostEl)) return;
    closeMenu();
  },
  true,
);
document.addEventListener(
  'keydown',
  (event) => {
    if (event.key === 'Escape') closeMenu();
  },
  true,
);

refresh();
// Players appear after the page loads and single-page apps swap pages without a
// reload, so the button is re-evaluated whenever the DOM changes.
const observer = new MutationObserver(() => {
  if (observer.timer) return;
  observer.timer = window.setTimeout(() => {
    observer.timer = 0;
    refresh();
  }, 900);
}) as MutationObserver & { timer?: number };
observer.observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener('popstate', () => refresh());

// The toolbar icon is the one switch: when Mobdi is off the page button goes
// with it and the browser takes every download again.
try {
  chrome.storage.sync.get({ enabled: true }, (value: any) => {
    extensionOn = value?.enabled !== false;
    refresh();
  });
  chrome.storage.onChanged.addListener((changes: any, area: string) => {
    if (area !== 'sync' || !changes?.enabled) return;
    extensionOn = changes.enabled.newValue !== false;
    if (extensionOn) dismissed = false;
    refresh();
  });
} catch {
  /* storage is unavailable on some builds; the button stays as it is */
}
window.setInterval(() => refresh(), 4000);
