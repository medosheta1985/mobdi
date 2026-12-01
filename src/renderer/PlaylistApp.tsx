import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AUDIO_FORMATS,
  MAX_PLAYLIST_RETRIES,
  MAX_PLAYLIST_WORKERS,
  PLAYLIST_FORMATS,
  PLAYLIST_QUALITIES,
  VIDEO_FORMATS,
  formatBytes,
  formatEta,
  overallProgress,
  type PlaylistFormat,
  type PlaylistItemState,
  type PlaylistPrefs,
  type PlaylistPreview,
  type PlaylistQuality,
  type PlaylistState,
} from '../core/playlist';
import { formatDuration } from '../core/video-page';
import { api, closeWindow, minimizeWindow, onPlaylistUrl, subscribe } from './api';

type Tab = 'queue' | 'completed' | 'settings';
type Lang = 'ar' | 'en';

const TEXT = {
  en: {
    windowTitle: 'YouTube playlists',
    tabs: { queue: 'Playlist & Queue', completed: 'Completed', settings: 'Settings' },
    urlLabel: 'YouTube playlist link',
    urlPlaceholder: 'https://www.youtube.com/playlist?list=…',
    fetch: 'Fetch playlist',
    fetching: 'Reading the playlist…',
    preview: 'Playlist preview',
    videos: 'videos',
    selectAll: 'Select all',
    deselectAll: 'Deselect all',
    selected: 'selected',
    skippedNotice: 'skipped (private, deleted or unavailable)',
    format: 'Format',
    quality: 'Quality',
    subtitles: 'Subtitles (when available)',
    subfolder: 'Create a folder named after the playlist',
    folder: 'Save to',
    choose: 'Choose…',
    workers: 'Parallel downloads',
    retries: 'Retries per video',
    start: 'Start playlist download',
    starting: 'Starting…',
    best: 'Best available',
    queue: 'Download queue',
    overall: 'Playlist progress',
    pauseAll: 'Pause all',
    resumeAll: 'Resume all',
    newPlaylist: 'New playlist',
    cancelPlaylist: 'Cancel playlist',
    emptyQueue: 'No playlist in the queue yet. Paste a link above to start.',
    emptyCompleted: 'Nothing completed yet.',
    clearHistory: 'Clear history',
    openFile: 'Open file',
    openFolder: 'Open folder',
    pause: 'Pause',
    resume: 'Resume',
    retry: 'Retry',
    remove: 'Remove',
    status: {
      queued: 'Queued',
      downloading: 'Downloading',
      processing: 'Merging',
      completed: 'Completed',
      paused: 'Paused',
      error: 'Error',
      canceled: 'Canceled',
    } as Record<string, string>,
    settingsTitle: 'Playlist settings',
    defaultFolder: 'Default download folder',
    defaultFormat: 'Default format',
    defaultQuality: 'Default quality',
    theme: 'Theme',
    dark: 'Dark',
    light: 'Light',
    saved: 'Saved',
    completedAt: 'Completed',
    active: 'active',
    queuedCount: 'queued',
    failedCount: 'failed',
    offline: 'Mobdi is not reachable — restart the app.',
    needSelection: 'Tick at least one video first.',
    addUrl: 'Playlist link',
  },
  ar: {
    windowTitle: 'بلايليست يوتيوب',
    tabs: { queue: 'البلايليست والطابور', completed: 'المكتملة', settings: 'الإعدادات' },
    urlLabel: 'رابط بلايليست يوتيوب',
    urlPlaceholder: 'https://www.youtube.com/playlist?list=…',
    fetch: 'جلب البلايليست',
    fetching: 'جارٍ قراءة البلايليست…',
    preview: 'معاينة البلايليست',
    videos: 'فيديو',
    selectAll: 'تحديد الكل',
    deselectAll: 'إلغاء التحديد',
    selected: 'محدد',
    skippedNotice: 'تم تخطيها (خاصة أو محذوفة أو غير متاحة)',
    format: 'الصيغة',
    quality: 'الجودة',
    subtitles: 'الترجمة (عند توفرها)',
    subfolder: 'إنشاء مجلد باسم البلايليست',
    folder: 'الحفظ في',
    choose: 'اختيار…',
    workers: 'التحميلات المتوازية',
    retries: 'إعادة المحاولة لكل فيديو',
    start: 'بدء تحميل البلايليست',
    starting: 'جارٍ البدء…',
    best: 'أفضل جودة متاحة',
    queue: 'طابور التحميل',
    overall: 'تقدم البلايليست',
    pauseAll: 'إيقاف الكل',
    resumeAll: 'استكمال الكل',
    newPlaylist: 'بلايليست جديد',
    cancelPlaylist: 'إلغاء البلايليست',
    emptyQueue: 'لا يوجد بلايليست في الطابور. الصق رابطًا بالأعلى للبدء.',
    emptyCompleted: 'لا يوجد شيء مكتمل بعد.',
    clearHistory: 'مسح السجل',
    openFile: 'فتح الملف',
    openFolder: 'فتح المجلد',
    pause: 'إيقاف',
    resume: 'استكمال',
    retry: 'إعادة',
    remove: 'إزالة',
    status: {
      queued: 'في الانتظار',
      downloading: 'جارٍ التحميل',
      processing: 'جارٍ الدمج',
      completed: 'مكتمل',
      paused: 'متوقف',
      error: 'خطأ',
      canceled: 'ملغى',
    } as Record<string, string>,
    settingsTitle: 'إعدادات البلايليست',
    defaultFolder: 'مجلد التحميل الافتراضي',
    defaultFormat: 'الصيغة الافتراضية',
    defaultQuality: 'الجودة الافتراضية',
    theme: 'المظهر',
    dark: 'داكن',
    light: 'فاتح',
    saved: 'تم الحفظ',
    completedAt: 'اكتمل',
    active: 'نشط',
    queuedCount: 'في الانتظار',
    failedCount: 'فاشل',
    offline: 'تعذّر الوصول إلى مبدع — أعد تشغيل البرنامج.',
    needSelection: 'حدّد فيديو واحدًا على الأقل.',
    addUrl: 'رابط البلايليست',
  },
} as const;

function text(lang: Lang) {
  return TEXT[lang];
}

function percentOf(item: PlaylistItemState): number {
  if (item.status === 'completed') return 100;
  if (item.size <= 0) return item.status === 'downloading' || item.status === 'processing' ? 6 : 0;
  return Math.min(100, Math.max(2, (item.downloaded / item.size) * 100));
}

export function PlaylistApp() {
  const [lang, setLang] = useState<Lang>('en');
  const [tab, setTab] = useState<Tab>('queue');
  const [state, setState] = useState<PlaylistState | null>(null);
  const [preview, setPreview] = useState<PlaylistPreview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [options, setOptions] = useState<{
    format: PlaylistFormat;
    quality: PlaylistQuality;
    subtitles: boolean;
    subfolder: boolean;
    dir: string;
    workers: number;
    retries: number;
  }>({ format: 'mp4', quality: '1080', subtitles: false, subfolder: true, dir: '', workers: 3, retries: 2 });
  const primed = useRef(false);
  const t = text(lang);

  /** Loads the queue and then follows every engine push. */
  useEffect(() => {
    let alive = true;
    const apply = (next: PlaylistState) => {
      if (!alive) return;
      setState(next);
      if (!primed.current) {
        primed.current = true;
        const prefs = next.prefs;
        setOptions({
          format: prefs.format,
          quality: prefs.quality,
          subtitles: prefs.subtitles,
          subfolder: prefs.subfolder,
          dir: prefs.dir,
          workers: prefs.workers,
          retries: prefs.retries,
        });
      }
    };
    api
      .playlistState()
      .then(apply)
      .catch(() => setError(text(lang).offline));
    api
      .state()
      .then((snapshot) => {
        if (!alive) return;
        setLang(snapshot.settings.language === 'ar' ? 'ar' : 'en');
      })
      .catch(() => undefined);
    const unsubscribe = subscribe({
      onSnapshot: () => undefined,
      onCompleted: () => undefined,
      onConnection: () => undefined,
      onPlaylist: apply,
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [lang]);

  const fetchPlaylist = useCallback(
    async (link: string) => {
      const value = link.trim();
      if (!value || busy) return;
      setBusy(true);
      setError('');
      try {
        const result = await api.playlistFetch(value);
        setPreview(result);
        setSelected(result.items.map((item) => item.videoId));
        setTab('queue');
      } catch (failure) {
        setPreview(null);
        setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  /** A playlist link handed over by the app or the browser fills the form. */
  useEffect(() => {
    const fromQuery = new URLSearchParams(window.location.search).get('url') ?? '';
    if (fromQuery) {
      setUrl(fromQuery);
      void fetchPlaylist(fromQuery);
    }
    return onPlaylistUrl((incoming) => {
      setUrl(incoming);
      void fetchPlaylist(incoming);
    });
  }, [fetchPlaylist]);

  useEffect(() => {
    document.title = `${text(lang).windowTitle} — Mobdi`;
  }, [lang]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2200);
    return () => clearTimeout(timer);
  }, [notice]);

  const session = state?.session ?? null;
  const items = session?.items ?? [];
  const overall = useMemo(() => overallProgress(items), [items]);
  const running = items.some((item) => item.status === 'downloading' || item.status === 'processing');
  const queued = items.some((item) => item.status === 'queued');

  const savePrefs = useCallback(async (patch: Partial<PlaylistPrefs>) => {
    try {
      const prefs = await api.playlistPrefs(patch);
      setNotice(text(lang).saved);
      setState((current) => (current ? { ...current, prefs } : current));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [lang]);

  const act = useCallback(
    async (body: { type: 'pauseAll' | 'resumeAll' | 'cancel' | 'item'; id?: string; action?: string }) => {
      try {
        setState(await api.playlistAction(body));
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    },
    [],
  );

  const start = useCallback(async () => {
    if (!preview) return;
    const chosen = preview.items.filter((item) => selected.includes(item.videoId));
    if (chosen.length === 0) {
      setError(text(lang).needSelection);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.playlistStart({
        url: preview.url,
        title: preview.title,
        uploader: preview.uploader,
        items: chosen,
        format: options.format,
        quality: options.quality,
        subtitles: options.subtitles,
        subfolder: options.subfolder,
        dir: options.dir,
        workers: options.workers,
        retries: options.retries,
      });
      setPreview(null);
      setSelected([]);
      setTab('queue');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, [preview, selected, options, lang]);

  const chooseFolder = useCallback(async () => {
    try {
      const result = await api.pick('dir', options.dir);
      if (!result.path) return;
      setOptions((current) => ({ ...current, dir: result.path as string }));
      await savePrefs({ dir: result.path });
    } catch {
      /* the picker is desktop-only */
    }
  }, [options.dir, savePrefs]);

  const theme = state?.prefs.theme ?? 'dark';

  return (
    <div className={`pl-app pl-theme-${theme}`} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <header className="pl-titlebar">
        <div className="pl-drag">
          <span className="pl-logo" aria-hidden="true">
            ▶
          </span>
          <strong>{t.windowTitle}</strong>
          {session ? <span className="pl-title-hint">{session.title}</span> : null}
        </div>
        <div className="pl-window-actions">
          <button type="button" className="pl-win" onClick={minimizeWindow} title="Minimize" aria-label="Minimize">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <rect x="1" y="5.4" width="10" height="1.2" rx="0.6" fill="currentColor" />
            </svg>
          </button>
          <button type="button" className="pl-win pl-win-close" onClick={closeWindow} title="Close" aria-label="Close">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M1.6 1.6 10.4 10.4M10.4 1.6 1.6 10.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      <nav className="pl-tabs" role="tablist">
        {(['queue', 'completed', 'settings'] as Tab[]).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`pl-tab${tab === key ? ' active' : ''}`}
            onClick={() => setTab(key)}
          >
            {t.tabs[key]}
            {key === 'queue' && overall.active > 0 ? <span className="pl-dot" /> : null}
          </button>
        ))}
      </nav>

      <div className="pl-body">
        {error ? (
          <div className="pl-alert" role="alert">
            {error}
            <button type="button" onClick={() => setError('')} aria-label="Dismiss">
              ✕
            </button>
          </div>
        ) : null}

        {tab === 'queue' ? (
          <>
            <section className="pl-card pl-fetch">
              <label className="pl-label" htmlFor="pl-url">
                {t.urlLabel}
              </label>
              <div className="pl-fetch-row">
                <input
                  id="pl-url"
                  type="url"
                  className="pl-input"
                  placeholder={t.urlPlaceholder}
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void fetchPlaylist(url);
                  }}
                  spellCheck={false}
                />
                <button type="button" className="pl-btn primary" onClick={() => void fetchPlaylist(url)} disabled={busy || !url.trim()}>
                  {busy ? t.fetching : t.fetch}
                </button>
              </div>
            </section>

            {preview ? (
              <section className="pl-card pl-preview">
                <header className="pl-preview-head">
                  <div>
                    <h2>{preview.title}</h2>
                    <p>
                      {preview.items.length} {t.videos}
                      {preview.uploader ? ` · ${preview.uploader}` : ''} · {selected.length} {t.selected}
                      {preview.skipped.length > 0 ? ` · ${preview.skipped.length} ${t.skippedNotice}` : ''}
                    </p>
                  </div>
                  <div className="pl-preview-actions">
                    <button type="button" className="pl-btn ghost" onClick={() => setSelected(preview.items.map((item) => item.videoId))}>
                      {t.selectAll}
                    </button>
                    <button type="button" className="pl-btn ghost" onClick={() => setSelected([])}>
                      {t.deselectAll}
                    </button>
                  </div>
                </header>

                <div className="pl-checklist">
                  {preview.items.map((item) => (
                    <label key={item.videoId} className={`pl-check-row${selected.includes(item.videoId) ? ' checked' : ''}`}>
                      <input
                        type="checkbox"
                        checked={selected.includes(item.videoId)}
                        onChange={(event) =>
                          setSelected((current) =>
                            event.target.checked
                              ? [...new Set([...current, item.videoId])]
                              : current.filter((id) => id !== item.videoId),
                          )
                        }
                      />
                      <span className="pl-index">{item.index}</span>
                      {item.thumbnail ? (
                        <img src={item.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" />
                      ) : (
                        <span className="pl-thumb-fallback" />
                      )}
                      <span className="pl-check-title">{item.title}</span>
                      <span className="pl-duration">{item.duration > 0 ? formatDuration(item.duration) : '—'}</span>
                    </label>
                  ))}
                </div>

                {preview.skipped.length > 0 ? (
                  <ul className="pl-skipped">
                    {preview.skipped.map((skip) => (
                      <li key={`${skip.index}-${skip.title}`}>
                        <span className="pl-index">{skip.index}</span>
                        {skip.title} — {skip.reason}
                      </li>
                    ))}
                  </ul>
                ) : null}

                <div className="pl-options">
                  <label className="pl-field">
                    <span>{t.format}</span>
                    <select
                      value={options.format}
                      onChange={(event) => {
                        const format = event.target.value as PlaylistFormat;
                        setOptions((current) => ({ ...current, format }));
                        void savePrefs({ format });
                      }}
                    >
                      {PLAYLIST_FORMATS.map((format) => (
                        <option key={format} value={format}>
                          {format.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="pl-field">
                    <span>{t.quality}</span>
                    <select
                      value={options.quality}
                      disabled={AUDIO_FORMATS.includes(options.format)}
                      onChange={(event) => {
                        const quality = event.target.value as PlaylistQuality;
                        setOptions((current) => ({ ...current, quality }));
                        void savePrefs({ quality });
                      }}
                    >
                      {PLAYLIST_QUALITIES.map((quality) => (
                        <option key={quality} value={quality}>
                          {quality === 'best' ? t.best : `${quality}p`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="pl-field">
                    <span>{t.workers}</span>
                    <select
                      value={options.workers}
                      onChange={(event) => {
                        const workers = Number(event.target.value);
                        setOptions((current) => ({ ...current, workers }));
                        void savePrefs({ workers });
                      }}
                    >
                      {Array.from({ length: MAX_PLAYLIST_WORKERS }, (_, index) => index + 1).map((count) => (
                        <option key={count} value={count}>
                          {count}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="pl-switch">
                    <input
                      type="checkbox"
                      checked={options.subtitles}
                      onChange={(event) => {
                        const subtitles = event.target.checked;
                        setOptions((current) => ({ ...current, subtitles }));
                        void savePrefs({ subtitles });
                      }}
                    />
                    <span>{t.subtitles}</span>
                  </label>
                  <label className="pl-switch">
                    <input
                      type="checkbox"
                      checked={options.subfolder}
                      onChange={(event) => {
                        const subfolder = event.target.checked;
                        setOptions((current) => ({ ...current, subfolder }));
                        void savePrefs({ subfolder });
                      }}
                    />
                    <span>{t.subfolder}</span>
                  </label>
                  <div className="pl-folder">
                    <span>{t.folder}</span>
                    <code title={options.dir}>{options.dir || '—'}</code>
                    <button type="button" className="pl-btn ghost" onClick={() => void chooseFolder()}>
                      {t.choose}
                    </button>
                  </div>
                </div>

                <div className="pl-start-row">
                  <button type="button" className="pl-btn primary big" onClick={() => void start()} disabled={busy || running}>
                    {busy ? t.starting : t.start}
                  </button>
                </div>
              </section>
            ) : null}

            <section className="pl-card pl-queue">
              <header className="pl-queue-head">
                <h2>{t.queue}</h2>
                {session ? (
                  <div className="pl-queue-actions">
                    <button type="button" className="pl-btn ghost" onClick={() => void act({ type: 'pauseAll' })} disabled={!running && !queued}>
                      {t.pauseAll}
                    </button>
                    <button type="button" className="pl-btn ghost" onClick={() => void act({ type: 'resumeAll' })} disabled={running || !items.some((item) => item.status === 'paused' || item.status === 'error' || item.status === 'canceled')}>
                      {t.resumeAll}
                    </button>
                    <button type="button" className="pl-btn ghost danger" onClick={() => void act({ type: 'cancel' })}>
                      {t.cancelPlaylist}
                    </button>
                  </div>
                ) : null}
              </header>

              {!session ? (
                <p className="pl-empty">{t.emptyQueue}</p>
              ) : (
                <>
                  <div className="pl-overall">
                    <div className="pl-overall-text">
                      <strong>{session.title}</strong>
                      <span>
                        {overall.completed}/{overall.total} · {formatBytes(overall.speed)}/s · {formatEta(overall.eta)}
                      </span>
                    </div>
                    <div className="pl-bar">
                      <span style={{ width: `${overall.percent}%` }} />
                    </div>
                    <div className="pl-overall-meta">
                      <span>{Math.round(overall.percent)}%</span>
                      <span>
                        {overall.active} {t.active} · {overall.queued} {t.queuedCount} · {overall.failed} {t.failedCount}
                      </span>
                    </div>
                  </div>

                  <ul className="pl-items">
                    {items.map((item) => (
                      <li key={item.videoId} className={`pl-item st-${item.status}`}>
                        {item.thumbnail ? (
                          <img src={item.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" />
                        ) : (
                          <span className="pl-thumb-fallback" />
                        )}
                        <div className="pl-item-main">
                          <div className="pl-item-top">
                            <span className="pl-index">{item.index}</span>
                            <span className="pl-item-title" title={item.title}>
                              {item.title}
                            </span>
                            <span className={`pl-badge st-${item.status}`}>{t.status[item.status] ?? item.status}</span>
                          </div>
                          <div className="pl-bar small">
                            <span style={{ width: `${percentOf(item)}%` }} />
                          </div>
                          <div className="pl-item-meta">
                            <span>
                              {formatBytes(item.downloaded)}
                              {item.size > 0 ? ` / ${formatBytes(item.size)}` : ''}
                            </span>
                            {item.status === 'downloading' ? (
                              <>
                                <span>{formatBytes(item.speed)}/s</span>
                                <span>{formatEta(item.eta)}</span>
                              </>
                            ) : null}
                            {item.error && item.status === 'error' ? <span className="pl-item-error">{item.error}</span> : null}
                          </div>
                        </div>
                        <div className="pl-item-actions">
                          {item.status === 'downloading' || item.status === 'processing' || item.status === 'queued' ? (
                            <button type="button" className="pl-icon-btn" title={t.pause} onClick={() => void act({ type: 'item', id: item.videoId, action: 'pause' })}>
                              ❚❚
                            </button>
                          ) : null}
                          {item.status === 'paused' || item.status === 'canceled' ? (
                            <button type="button" className="pl-icon-btn" title={t.resume} onClick={() => void act({ type: 'item', id: item.videoId, action: 'resume' })}>
                              ▶
                            </button>
                          ) : null}
                          {item.status === 'error' ? (
                            <button type="button" className="pl-icon-btn" title={t.retry} onClick={() => void act({ type: 'item', id: item.videoId, action: 'retry' })}>
                              ⟳
                            </button>
                          ) : null}
                          {item.status === 'completed' && item.savePath ? (
                            <button
                              type="button"
                              className="pl-icon-btn"
                              title={t.openFolder}
                              onClick={() => void api.reveal(item.savePath as string, 'folder')}
                            >
                              ▤
                            </button>
                          ) : null}
                          <button type="button" className="pl-icon-btn danger" title={t.remove} onClick={() => void act({ type: 'item', id: item.videoId, action: 'remove' })}>
                            ✕
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          </>
        ) : null}

        {tab === 'completed' ? (
          <section className="pl-card">
            <header className="pl-queue-head">
              <h2>{t.tabs.completed}</h2>
              <button
                type="button"
                className="pl-btn ghost"
                disabled={!state || state.history.length === 0}
                onClick={async () => {
                  try {
                    const result = await api.playlistClearHistory();
                    setState((current) => (current ? { ...current, history: result.history } : current));
                  } catch (failure) {
                    setError(failure instanceof Error ? failure.message : String(failure));
                  }
                }}
              >
                {t.clearHistory}
              </button>
            </header>
            {!state || state.history.length === 0 ? (
              <p className="pl-empty">{t.emptyCompleted}</p>
            ) : (
              <ul className="pl-history">
                {state.history.map((entry) => (
                  <li key={entry.key}>
                    <div className="pl-history-main">
                      <strong title={entry.title}>{entry.title}</strong>
                      <span>
                        {entry.playlistTitle} · {entry.format.toUpperCase()}
                        {VIDEO_FORMATS.includes(entry.format)
                          ? ` ${entry.quality === 'best' ? t.best : `${entry.quality}p`}`
                          : ''}{' '}
                        · {formatBytes(entry.size)} · {new Date(entry.completedAt).toLocaleString()}
                      </span>
                    </div>
                    <div className="pl-item-actions">
                      <button type="button" className="pl-btn ghost" onClick={() => void api.reveal(entry.savePath, 'open')}>
                        {t.openFile}
                      </button>
                      <button type="button" className="pl-btn ghost" onClick={() => void api.reveal(entry.savePath, 'folder')}>
                        {t.openFolder}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {tab === 'settings' ? (
          <section className="pl-card pl-settings">
            <h2>{t.settingsTitle}</h2>

            <div className="pl-setting-row">
              <span>{t.defaultFolder}</span>
              <div className="pl-folder">
                <code title={options.dir}>{options.dir || '—'}</code>
                <button type="button" className="pl-btn ghost" onClick={() => void chooseFolder()}>
                  {t.choose}
                </button>
              </div>
            </div>

            <label className="pl-setting-row">
              <span>{t.defaultFormat}</span>
              <select
                value={options.format}
                onChange={(event) => {
                  const format = event.target.value as PlaylistFormat;
                  setOptions((current) => ({ ...current, format }));
                  void savePrefs({ format });
                }}
              >
                {PLAYLIST_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    {format.toUpperCase()}
                    {VIDEO_FORMATS.includes(format) ? '' : ` (${AUDIO_FORMATS.includes(format) ? 'audio' : ''})`}
                  </option>
                ))}
              </select>
            </label>

            <label className="pl-setting-row">
              <span>{t.defaultQuality}</span>
              <select
                value={options.quality}
                disabled={AUDIO_FORMATS.includes(options.format)}
                onChange={(event) => {
                  const quality = event.target.value as PlaylistQuality;
                  setOptions((current) => ({ ...current, quality }));
                  void savePrefs({ quality });
                }}
              >
                {PLAYLIST_QUALITIES.map((quality) => (
                  <option key={quality} value={quality}>
                    {quality === 'best' ? t.best : `${quality}p`}
                  </option>
                ))}
              </select>
            </label>

            <label className="pl-setting-row">
              <span>{t.workers}</span>
              <select
                value={options.workers}
                onChange={(event) => {
                  const workers = Number(event.target.value);
                  setOptions((current) => ({ ...current, workers }));
                  void savePrefs({ workers });
                }}
              >
                {Array.from({ length: MAX_PLAYLIST_WORKERS }, (_, index) => index + 1).map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </select>
            </label>

            <label className="pl-setting-row">
              <span>{t.retries}</span>
              <select
                value={options.retries}
                onChange={(event) => {
                  const retries = Number(event.target.value);
                  setOptions((current) => ({ ...current, retries }));
                  void savePrefs({ retries });
                }}
              >
                {Array.from({ length: MAX_PLAYLIST_RETRIES + 1 }, (_, index) => index).map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </select>
            </label>

            <div className="pl-setting-row">
              <span>{t.theme}</span>
              <div className="pl-segment">
                <button
                  type="button"
                  className={theme === 'dark' ? 'active' : ''}
                  onClick={() => void savePrefs({ theme: 'dark' })}
                >
                  {t.dark}
                </button>
                <button
                  type="button"
                  className={theme === 'light' ? 'active' : ''}
                  onClick={() => void savePrefs({ theme: 'light' })}
                >
                  {t.light}
                </button>
              </div>
            </div>
          </section>
        ) : null}
      </div>

      {notice ? <div className="pl-toast">{notice}</div> : null}
    </div>
  );
}
