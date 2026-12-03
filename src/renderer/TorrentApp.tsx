import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';

import { formatBytes, formatEta } from '../core/playlist';
import { fitWidth } from './columnFit';
import {
  closeWindow,
  minimizeWindow,
  torrentApi,
  type TorrentFile,
  type TorrentItem,
  type TorrentPeer,
  type TorrentSettings,
  type TorrentState,
  type TorrentTracker,
} from './api';

/**
 * The BitTorrent window: a uTorrent-style toolbar, filters, sortable/resizable
 * table, a five-tab inspector, add/settings dialogs and a status bar.
 *
 * Everything it shows comes from the engine's real state (`/api/torrent/state`,
 * polled once a second); nothing here is sample data.
 */

type Lang = 'ar' | 'en';
type Filter = 'all' | 'downloading' | 'seeding' | 'active' | 'stopped';
type DetailTab = 'general' | 'files' | 'peers' | 'trackers' | 'speed';
type ColumnKey = 'name' | 'size' | 'progress' | 'status' | 'peers' | 'down' | 'up' | 'eta' | 'ratio' | 'added';

const COLUMNS: { key: ColumnKey; min: number; numeric: boolean }[] = [
  { key: 'name', min: 160, numeric: false },
  { key: 'size', min: 80, numeric: true },
  { key: 'progress', min: 130, numeric: true },
  { key: 'status', min: 96, numeric: false },
  { key: 'peers', min: 90, numeric: true },
  { key: 'down', min: 88, numeric: true },
  { key: 'up', min: 88, numeric: true },
  { key: 'eta', min: 78, numeric: true },
  { key: 'ratio', min: 68, numeric: true },
  { key: 'added', min: 96, numeric: true },
];

const DEFAULT_WIDTHS: Record<ColumnKey, number> = {
  name: 340,
  size: 90,
  progress: 150,
  status: 100,
  peers: 96,
  down: 92,
  up: 92,
  eta: 84,
  ratio: 72,
  added: 104,
};

const TEXT = {
  en: {
    title: 'Torrents',
    addFile: 'Add torrent file',
    addMagnet: 'Add magnet link',
    start: 'Start',
    pause: 'Pause',
    stopAll: 'Stop all',
    remove: 'Remove',
    up: 'Move up',
    down: 'Move down',
    settingsLabel: 'Settings',
    alt: 'Alternate speed',
    columns: 'Columns',
    filters: { all: 'All', downloading: 'Downloading', seeding: 'Seeding', active: 'Active', stopped: 'Stopped' },
    col: {
      name: 'Name',
      size: 'Size',
      progress: 'Progress',
      status: 'Status',
      peers: 'Seeds / Peers',
      down: 'Down',
      up: 'Up',
      eta: 'ETA',
      ratio: 'Ratio',
      added: 'Added',
    },
    status: {
      queued: 'Queued',
      checking: 'Checking',
      downloading: 'Downloading',
      seeding: 'Seeding',
      paused: 'Paused',
      complete: 'Completed',
      error: 'Error',
    },
    empty: 'No torrents yet. Add a .torrent file or a magnet link to start.',
    emptyFilter: 'Nothing in this filter.',
    search: 'Search by name…',
    tabs: { general: 'General', files: 'Files', peers: 'Peers', trackers: 'Trackers', speed: 'Speed' },
    general: {
      savePath: 'Save path',
      totalSize: 'Total size',
      downloaded: 'Downloaded',
      uploaded: 'Uploaded',
      hash: 'Info hash',
      created: 'Created',
      comment: 'Comment',
      pieces: 'Pieces',
      pieceSize: 'Piece size',
      connections: 'Connections',
      seeds: 'Seeds',
      speed: 'Speed',
      eta: 'ETA',
      ratio: 'Share ratio',
      magnet: 'Copy magnet link',
      error: 'Error',
      noMeta: 'Metadata arrives once a peer shares it.',
    },
    files: {
      path: 'Path',
      size: 'Size',
      progress: 'Progress',
      priority: 'Priority',
      low: 'Low',
      normal: 'Normal',
      high: 'High',
      apply: 'Apply selection',
      selected: 'selected',
    },
    peers: { address: 'IP / Client', progress: 'Progress', down: 'Down', up: 'Up', type: 'Type', seeder: 'Seed', leech: 'Peer', empty: 'No peers connected right now.' },
    trackers: { url: 'Tracker', status: 'Status', peers: 'Peers', add: 'Add tracker', remove: 'Remove', empty: 'No trackers.' },
    speed: { down: 'Download', up: 'Upload', empty: 'Collecting samples…' },
    statusBar: { down: 'Down', up: 'Up', dht: 'DHT', dhtOn: 'enabled', dhtOff: 'disabled', free: 'Free space', active: 'active' },
    add: {
      title: 'Add torrent',
      file: 'Torrent file',
      magnet: 'Magnet link',
      magnetPlaceholder: 'magnet:?xt=urn:btih:…',
      inspect: 'Read link',
      name: 'Name',
      size: 'Size',
      files: 'Files',
      dir: 'Save to',
      choose: 'Choose…',
      start: 'Start immediately',
      sequential: 'Sequential download',
      trackers: 'Trackers',
      submit: 'Add torrent',
      cancel: 'Cancel',
      needMagnet: 'Paste a magnet link first.',
      total: 'total',
      duplicate: 'This torrent is already in the list',
      duplicateNote:
        'The engine cannot download the same torrent twice at once. Continuing removes the old entry from the list (its files stay on disk) and adds a numbered copy in a folder of its own.',
      numbered: 'Add a numbered copy',
    },
    settings: {
      title: 'Torrent settings',
      sections: { general: 'General', connection: 'Connection', bandwidth: 'Bandwidth', queueing: 'Queueing', bittorrent: 'BitTorrent' },
      defaultDir: 'Default save path',
      startOnAdd: 'Start torrents as soon as they are added',
      startOnLaunch: 'Start downloading when Mobdi opens',
      startOnLaunchHint: 'Off by default: saved torrents open stopped and stay that way until you press Start or Stop all.',
      sequential: 'Sequential download by default',
      theme: 'Theme',
      dark: 'Dark',
      light: 'Light',
      listenPort: 'Listening port',
      maxPeers: 'Max peers per torrent',
      encryption: 'Protocol encryption',
      encryptionModes: { disable: 'Disabled', allow: 'Allow', prefer: 'Prefer', require: 'Require' },
      upnp: 'Port forwarding (UPnP)',
      downloadLimit: 'Global download limit (KB/s, 0 = unlimited)',
      uploadLimit: 'Global upload limit (KB/s, 0 = unlimited)',
      altDownload: 'Alternate download limit (KB/s)',
      altUpload: 'Alternate upload limit (KB/s)',
      altEnabled: 'Alternate speed mode is on',
      maxDownloads: 'Max active downloads',
      maxTorrents: 'Max active torrents',
      seedRatio: 'Stop seeding at ratio (0 = never)',
      seedTime: 'Stop seeding after minutes (0 = never)',
      dht: 'DHT',
      pex: 'Peer exchange (PEX)',
      lsd: 'Local peer discovery (LSD)',
      preallocate: 'Pre-allocate disk space',
      diskCache: 'Disk cache (MB)',
      ipFilter: 'IP filter / blocklist',
      save: 'Save',
      cancel: 'Cancel',
      saved: 'Settings saved',
    },
    dialogs: {
      removeTitle: 'Remove torrent?',
      removeBody: 'Choose whether the downloaded files are deleted too.',
      removeOnly: 'Remove torrent only',
      removeAll: 'Remove and delete files',
      cancel: 'Cancel',
      limitTitle: 'Speed limit for this torrent',
      limitDown: 'Download (KB/s, 0 = unlimited)',
      limitUp: 'Upload (KB/s, 0 = unlimited)',
      apply: 'Apply',
      recheck: 'Force recheck',
      priority: 'Priority',
      copyMagnet: 'Copy magnet link',
      openFolder: 'Open folder',
      sequential: 'Sequential download',
    },
    notices: {
      offline: 'Mobdi is not reachable — restart the app.',
      added: 'Torrent added',
      copied: 'Magnet link copied',
      removed: 'Torrent removed',
      stoppedAll: 'All torrents stopped',
      noSelection: 'Select a torrent first.',
      engine: 'Torrent engine',
      unavailable: 'unavailable',
      invalid: 'That link is not a valid magnet.',
    },
  },
  ar: {
    title: 'التورنت',
    addFile: 'إضافة ملف تورنت',
    addMagnet: 'إضافة رابط مغناطيس',
    start: 'بدء',
    pause: 'إيقاف',
    stopAll: 'إيقاف الكل',
    remove: 'إزالة',
    up: 'تحريك لأعلى',
    down: 'تحريك لأسفل',
    settingsLabel: 'الإعدادات',
    alt: 'السرعة البديلة',
    columns: 'الأعمدة',
    filters: { all: 'الكل', downloading: 'قيد التحميل', seeding: 'البذر', active: 'النشط', stopped: 'المتوقف' },
    col: {
      name: 'الاسم',
      size: 'الحجم',
      progress: 'التقدم',
      status: 'الحالة',
      peers: 'بذور / أقران',
      down: 'تنزيل',
      up: 'رفع',
      eta: 'المتبقي',
      ratio: 'النسبة',
      added: 'أضيف في',
    },
    status: {
      queued: 'في الانتظار',
      checking: 'جارٍ الفحص',
      downloading: 'جارٍ التحميل',
      seeding: 'جارٍ البذر',
      paused: 'متوقف',
      complete: 'مكتمل',
      error: 'خطأ',
    },
    empty: 'لا توجد تورنتات بعد. أضف ملف .torrent أو رابط مغناطيس للبدء.',
    emptyFilter: 'لا يوجد شيء في هذا التصنيف.',
    search: 'ابحث بالاسم…',
    tabs: { general: 'عام', files: 'الملفات', peers: 'الأقران', trackers: 'المتعقّبات', speed: 'السرعة' },
    general: {
      savePath: 'مسار الحفظ',
      totalSize: 'الحجم الكلي',
      downloaded: 'تم تنزيله',
      uploaded: 'تم رفعه',
      hash: 'بصمة المعلومات',
      created: 'تاريخ الإنشاء',
      comment: 'تعليق',
      pieces: 'الأجزاء',
      pieceSize: 'حجم الجزء',
      connections: 'الاتصالات',
      seeds: 'البذور',
      speed: 'السرعة',
      eta: 'المتبقي',
      ratio: 'نسبة المشاركة',
      magnet: 'نسخ رابط magnet',
      error: 'سبب الخطأ',
      noMeta: 'تصل البيانات الوصفية عندما يشاركها أحد الأقران.',
    },
    files: {
      path: 'المسار',
      size: 'الحجم',
      progress: 'التقدم',
      priority: 'الأولوية',
      low: 'منخفضة',
      normal: 'عادية',
      high: 'عالية',
      apply: 'تطبيق التحديد',
      selected: 'محدد',
    },
    peers: { address: 'العنوان / العميل', progress: 'التقدم', down: 'تنزيل', up: 'رفع', type: 'النوع', seeder: 'بذرة', leech: 'قرين', empty: 'لا يوجد أقران متصلون الآن.' },
    trackers: { url: 'المتعقّب', status: 'الحالة', peers: 'الأقران', add: 'إضافة متعقّب', remove: 'حذف', empty: 'لا توجد متعقّبات.' },
    speed: { down: 'تنزيل', up: 'رفع', empty: 'جارٍ جمع القياسات…' },
    statusBar: { down: 'تنزيل', up: 'رفع', dht: 'DHT', dhtOn: 'مفعّل', dhtOff: 'معطّل', free: 'مساحة حرة', active: 'نشط' },
    add: {
      title: 'إضافة تورنت',
      file: 'ملف تورنت',
      magnet: 'رابط مغناطيس',
      magnetPlaceholder: 'magnet:?xt=urn:btih:…',
      inspect: 'قراءة الرابط',
      name: 'الاسم',
      size: 'الحجم',
      files: 'الملفات',
      dir: 'الحفظ في',
      choose: 'اختيار…',
      start: 'البدء فورًا',
      sequential: 'تحميل متسلسل',
      trackers: 'المتعقّبات',
      submit: 'إضافة',
      cancel: 'إلغاء',
      needMagnet: 'الصق رابط مغناطيس أولًا.',
      total: 'الإجمالي',
      duplicate: 'الملف موجود من قبل',
      duplicateNote:
        'لا يمكن تحميل نفس التورنت مرتين في الوقت نفسه. عند المتابعة تُزال النسخة القديمة من القائمة (تبقى ملفاتها المنزّلة) وتُضاف نسخة جديدة في مجلد مرقّم خاص بها.',
      numbered: 'إضافة نسخة مرقّمة',
    },
    settings: {
      title: 'إعدادات التورنت',
      sections: { general: 'عام', connection: 'الاتصال', bandwidth: 'النطاق', queueing: 'الطابور', bittorrent: 'BitTorrent' },
      defaultDir: 'مسار الحفظ الافتراضي',
      startOnAdd: 'بدء التورنت فور إضافته',
      startOnLaunch: 'بدء التحميل عند فتح البرنامج',
      startOnLaunchHint: 'معطّل افتراضيًا: التورنتات المحفوظة تُفتح متوقفة وتبقى كذلك حتى تضغط «بدء» أو «إيقاف الكل».',
      sequential: 'التحميل المتسلسل افتراضيًا',
      theme: 'المظهر',
      dark: 'داكن',
      light: 'فاتح',
      listenPort: 'منفذ الاستماع',
      maxPeers: 'أقصى أقران لكل تورنت',
      encryption: 'تشفير البروتوكول',
      encryptionModes: { disable: 'معطّل', allow: 'سماح', prefer: 'تفضيل', require: 'إلزامي' },
      upnp: 'تحويل المنفذ (UPnP)',
      downloadLimit: 'حد التنزيل العام (ك.ب/ث، 0 = بلا حد)',
      uploadLimit: 'حد الرفع العام (ك.ب/ث، 0 = بلا حد)',
      altDownload: 'حد التنزيل البديل (ك.ب/ث)',
      altUpload: 'حد الرفع البديل (ك.ب/ث)',
      altEnabled: 'وضع السرعة البديلة مفعّل',
      maxDownloads: 'أقصى تحميلات نشطة',
      maxTorrents: 'أقصى تورنتات نشطة',
      seedRatio: 'إيقاف البذر عند نسبة (0 = أبدًا)',
      seedTime: 'إيقاف البذر بعد دقائق (0 = أبدًا)',
      dht: 'DHT',
      pex: 'تبادل الأقران (PEX)',
      lsd: 'الاكتشاف المحلي (LSD)',
      preallocate: 'حجز مساحة القرص مسبقًا',
      diskCache: 'ذاكرة القرص (م.ب)',
      ipFilter: 'فلتر عناوين IP / قائمة الحجب',
      save: 'حفظ',
      cancel: 'إلغاء',
      saved: 'تم حفظ الإعدادات',
    },
    dialogs: {
      removeTitle: 'إزالة التورنت؟',
      removeBody: 'اختر هل تُحذف الملفات المنزّلة كذلك.',
      removeOnly: 'إزالة التورنت فقط',
      removeAll: 'إزالة وحذف الملفات',
      cancel: 'إلغاء',
      limitTitle: 'حد السرعة لهذا التورنت',
      limitDown: 'التنزيل (ك.ب/ث، 0 = بلا حد)',
      limitUp: 'الرفع (ك.ب/ث، 0 = بلا حد)',
      apply: 'تطبيق',
      recheck: 'إعادة فحص',
      priority: 'الأولوية',
      copyMagnet: 'نسخ رابط magnet',
      openFolder: 'فتح المجلد',
      sequential: 'تحميل متسلسل',
    },
    notices: {
      offline: 'لا يمكن الوصول إلى مبدع — أعد تشغيل التطبيق.',
      added: 'تمت إضافة التورنت',
      copied: 'تم نسخ رابط magnet',
      removed: 'تمت إزالة التورنت',
      stoppedAll: 'تم إيقاف كل التورنتات',
      noSelection: 'اختر تورنتًا أولًا.',
      engine: 'محرك التورنت',
      unavailable: 'غير متاح',
      invalid: 'هذا الرابط ليس magnet صالحًا.',
    },
  },
};

function percentOf(item: TorrentItem): number {
  if (item.totalLength <= 0) return 0;
  return Math.min(1, item.completedLength / item.totalLength);
}

function formatDate(value: number | undefined, lang: Lang): string {
  if (!value) return '—';
  try {
    return new Date(value).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return new Date(value).toLocaleDateString();
  }
}

function speed(value: number): string {
  return value > 0 ? `${formatBytes(value)}/s` : '—';
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`tr-switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

function NumberField({
  label,
  value,
  min = 0,
  max = 999999,
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="tr-field">
      <span>{label}</span>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const next = Number(event.target.value);
          onChange(Number.isFinite(next) ? Math.min(max, Math.max(min, next)) : 0);
        }}
      />
    </label>
  );
}

function ProgressBar({ value }: { value: number }) {
  return (
    <span className="tr-bar" aria-hidden>
      <span style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} />
    </span>
  );
}

/** Live line chart of the last minute of transfer samples. */
function SpeedChart({ history, lang }: { history: { at: number; down: number; up: number }[]; lang: Lang }) {
  const t = TEXT[lang].speed;
  const samples = history.slice(-60);
  if (samples.length < 2) return <p className="tr-muted">{t.empty}</p>;
  const max = Math.max(1024, ...samples.map((sample) => Math.max(sample.down, sample.up)));
  const width = 640;
  const height = 180;
  const point = (index: number, value: number) => {
    const x = (index / (samples.length - 1)) * width;
    const y = height - (value / max) * (height - 12) - 2;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  };
  const line = (key: 'down' | 'up') => samples.map((sample, index) => point(index, sample[key])).join(' ');
  return (
    <div className="tr-chart">
      <div className="tr-chart-legend">
        <span className="down">{t.down}</span>
        <span className="up">{t.up}</span>
        <span className="max">{formatBytes(max)}/s</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img">
        {[0.25, 0.5, 0.75].map((fraction) => (
          <line key={fraction} x1={0} x2={width} y1={height * fraction} y2={height * fraction} className="grid" />
        ))}
        <polyline points={line('down')} className="area down" />
        <polyline points={line('up')} className="area up" />
      </svg>
    </div>
  );
}

export function TorrentApp() {
  const [state, setState] = useState<TorrentState | null>(null);
  const [lang, setLang] = useState<Lang>('ar');
  const [appTheme, setAppTheme] = useState<'dark' | 'light'>('dark');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [tab, setTab] = useState<DetailTab>('general');
  const [panelHeight, setPanelHeight] = useState(260);
  const [panelOpen, setPanelOpen] = useState(true);
  const [sort, setSort] = useState<{ key: ColumnKey; dir: 1 | -1 }>({ key: 'added', dir: 1 });
  const [widths, setWidths] = useState<Record<ColumnKey, number>>(() => {
    try {
      const raw = localStorage.getItem('mobdi.torrent.columns');
      if (raw) {
        const parsed = JSON.parse(raw) as { widths?: Partial<Record<ColumnKey, number>>; hidden?: ColumnKey[] };
        return { ...DEFAULT_WIDTHS, ...(parsed.widths ?? {}) };
      }
    } catch {
      /* defaults are fine */
    }
    return DEFAULT_WIDTHS;
  });
  const [hidden, setHidden] = useState<ColumnKey[]>(() => {
    try {
      const raw = localStorage.getItem('mobdi.torrent.columns');
      if (raw) return (JSON.parse(raw) as { hidden?: ColumnKey[] }).hidden ?? [];
    } catch {
      /* defaults are fine */
    }
    return [];
  });
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [addOpen, setAddOpen] = useState<null | { source: 'file' | 'magnet'; data?: string; magnet?: string }>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [removeFor, setRemoveFor] = useState<TorrentItem | null>(null);
  const [limitFor, setLimitFor] = useState<TorrentItem | null>(null);
  const [context, setContext] = useState<{ x: number; y: number; item: TorrentItem } | null>(null);
  const [details, setDetails] = useState<{ id: string; peers: TorrentPeer[]; trackers: TorrentTracker[] } | null>(null);
  const [fileSelection, setFileSelection] = useState<number[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);

  // A .torrent from Explorer (double click) or a drop opens this window with
  // its add dialog, so the file list, folder and duplicate notice are seen
  // before anything is added.
  useEffect(() => {
    const host = window.mobdi;
    if (!host?.takeTorrentFile) return;
    let alive = true;
    const take = async () => {
      const payload = await (host.takeTorrentFile?.() ?? Promise.resolve(null)).catch(() => null);
      if (alive && payload) setAddOpen({ source: 'file', data: payload.data });
    };
    void take();
    const off = host.onTorrentIncoming?.(() => void take());
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  const t = TEXT[lang];
  const settings = state?.settings;

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  // The torrent window follows the same light/dark theme as the main app.
  useEffect(() => {
    document.documentElement.dataset.theme = appTheme;
  }, [appTheme]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'mobdi.theme' && (event.newValue === 'light' || event.newValue === 'dark')) {
        setAppTheme(event.newValue);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    // The language and theme follow the app's own settings, read from the engine.
    void import('./api').then((api) => {
      api
        .api.state()
        .then((snapshot) => {
          setLang(snapshot.settings.language === 'en' ? 'en' : 'ar');
          setAppTheme(snapshot.settings.theme === 'light' ? 'light' : 'dark');
        })
        .catch(() => undefined);
    });
  }, []);

  useEffect(() => {
    localStorage.setItem('mobdi.torrent.columns', JSON.stringify({ widths, hidden }));
  }, [widths, hidden]);

  const load = useCallback(async () => {
    try {
      const next = await torrentApi.state();
      setState(next);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'torrent-unavailable');
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 700);
    return () => clearInterval(timer);
  }, [load]);

  const items = state?.items ?? [];
  const selected = useMemo(() => items.find((item) => item.id === selectedId) ?? null, [items, selectedId]);

  // Peers and trackers are heavier: they are fetched only for the inspector.
  useEffect(() => {
    if (!selected) {
      setDetails(null);
      return;
    }
    let cancelled = false;
    const fetchDetails = async () => {
      try {
        const next = await torrentApi.details(selected.id);
        if (!cancelled) setDetails({ id: selected.id, peers: next.peers, trackers: next.trackers });
      } catch {
        /* the engine may be busy; the next tick retries */
      }
    };
    void fetchDetails();
    const timer = setInterval(() => void fetchDetails(), 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selected?.id]);

  useEffect(() => {
    if (!selected) {
      setFileSelection([]);
      return;
    }
    setFileSelection(selected.files.filter((file) => file.selected).map((file) => file.index));
  }, [selected?.id, selected?.files.length]);

  const flash = useCallback((message: string) => {
    setNotice(message);
    setTimeout(() => setNotice((current) => (current === message ? null : current)), 2600);
  }, []);

  const act = useCallback(
    async (payload: Parameters<typeof torrentApi.action>[0], message?: string) => {
      try {
        const next = await torrentApi.action(payload);
        setState(next);
        if (message) flash(message);
      } catch (cause) {
        flash(cause instanceof Error ? cause.message : 'error');
      }
    },
    [flash],
  );

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    return items.filter((item) => {
      if (text && !`${item.name} ${item.infoHash}`.toLowerCase().includes(text)) return false;
      switch (filter) {
        case 'downloading':
          return item.status === 'downloading' || item.status === 'queued' || item.status === 'checking';
        case 'seeding':
          return item.status === 'seeding' || item.status === 'complete';
        case 'active':
          return item.status === 'downloading' || item.status === 'seeding' || item.status === 'checking';
        case 'stopped':
          return item.status === 'paused' || item.status === 'error';
        default:
          return true;
      }
    });
  }, [items, filter, query]);

  const sorted = useMemo(() => {
    const value = (item: TorrentItem): number | string => {
      switch (sort.key) {
        case 'name':
          return item.name.toLowerCase();
        case 'size':
          return item.totalLength;
        case 'progress':
          return percentOf(item);
        case 'status':
          return item.status;
        case 'peers':
          return item.connections;
        case 'down':
          return item.downloadSpeed;
        case 'up':
          return item.uploadSpeed;
        case 'eta':
          return item.eta;
        case 'ratio':
          return item.ratio;
        case 'added':
          return item.addedAt;
        default:
          return item.addedAt;
      }
    };
    return [...filtered].sort((left, right) => {
      const a = value(left);
      const b = value(right);
      if (typeof a === 'string' || typeof b === 'string') return String(a).localeCompare(String(b)) * sort.dir;
      return (a - b) * sort.dir;
    });
  }, [filtered, sort]);

  const visible = COLUMNS.filter((column) => !hidden.includes(column.key));
  const template = visible.map((column) => `${widths[column.key]}px`).join(' ');
  const counts = {
    all: items.length,
    downloading: items.filter((item) => item.status === 'downloading' || item.status === 'queued' || item.status === 'checking').length,
    seeding: items.filter((item) => item.status === 'seeding' || item.status === 'complete').length,
    stopped: items.filter((item) => item.status === 'paused' || item.status === 'error').length,
  };

  /** The column's widest cell (torrent name, size, …) sets its width. */
  const fitColumn = (key: ColumnKey, index: number) => {
    const head = headRef.current?.children[index] ?? null;
    const rows = rowsRef.current?.querySelectorAll<HTMLElement>('.tr-row') ?? [];
    const cells: HTMLElement[] = [];
    rows.forEach((row) => {
      const cell = row.children[index];
      if (cell instanceof HTMLElement) cells.push(cell);
    });
    const chrome = key === 'name' ? 40 : key === 'progress' ? 80 : 28;
    const min = key === 'name' ? 140 : key === 'progress' ? 130 : 70;
    setWidths((current) => ({ ...current, [key]: fitWidth(head, cells, { chrome, min }) }));
  };

  /** Drag changes the width; a click without dragging fits it to the content. */
  const startResize = (event: ReactMouseEvent, key: ColumnKey) => {
    event.preventDefault();
    event.stopPropagation();
    const index = visible.findIndex((column) => column.key === key);
    const startX = event.clientX;
    const startWidth = widths[key];
    let moved = false;
    const move = (moveEvent: MouseEvent) => {
      const delta = (moveEvent.clientX - startX) * (document.documentElement.dir === 'rtl' ? -1 : 1);
      if (Math.abs(delta) >= 3) moved = true;
      if (!moved) return;
      setWidths((current) => ({ ...current, [key]: Math.max(60, Math.round(startWidth + delta)) }));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (!moved) fitColumn(key, index);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const startPanelResize = (event: ReactMouseEvent) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = panelHeight;
    const move = (moveEvent: MouseEvent) => {
      setPanelHeight(Math.min(560, Math.max(140, Math.round(startHeight + (startY - moveEvent.clientY)))));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const openFilePicker = () => fileInput.current?.click();

  const readFile = async (file: File) => {
    const buffer = await file.arrayBuffer();
    let binary = '';
    const bytes = new Uint8Array(buffer);
    for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
    setAddOpen({ source: 'file', data: btoa(binary) });
  };

  const toggleChecked = (id: string, additive: boolean) => {
    setSelectedId(id);
    setChecked((current) => {
      if (!additive) return [id];
      return current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id];
    });
  };

  const activeSelection = checked.length > 0 ? checked : selectedId ? [selectedId] : [];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /INPUT|TEXTAREA|SELECT/.test(target.tagName)) return;
      if (event.ctrlKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        openFilePicker();
        return;
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'm') {
        event.preventDefault();
        setAddOpen({ source: 'magnet' });
        return;
      }
      if (event.ctrlKey && event.key === ',') {
        event.preventDefault();
        setSettingsOpen(true);
        return;
      }
      if (!selected) return;
      if (event.key === ' ') {
        event.preventDefault();
        const running = selected.status === 'downloading' || selected.status === 'checking' || selected.status === 'seeding';
        void act({ action: running ? 'pause' : 'resume', id: selected.id });
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        setRemoveFor(selected);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, act]);

  const totalDown = state?.stats?.downloadSpeed ?? 0;
  const totalUp = state?.stats?.uploadSpeed ?? 0;

  return (
    <div className={`tr-app tr-${appTheme}`} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <header className="tr-titlebar" onDoubleClick={() => undefined}>
        <div className="tr-title">
          <img className="tr-logo" src="./icons/mobdi-64.png" alt="" aria-hidden draggable={false} />
          <span className="tr-title-text">{t.title}</span>
          <span className={`tr-engine${state?.ready ? ' on' : ''}`} title={state?.ready ? '' : state?.error ?? t.notices.unavailable}>
            {t.notices.engine}: {state?.ready ? '✓' : t.notices.unavailable}
          </span>
        </div>
        <div className="tr-window-buttons">
          <button type="button" className="tr-win" aria-label="minimize" onClick={() => minimizeWindow()}>
            <svg viewBox="0 0 10 10" width="10" height="10"><path d="M2 5h6" stroke="currentColor" strokeWidth="1.2" /></svg>
          </button>
          <button type="button" className="tr-win close" aria-label="close" onClick={() => closeWindow()}>
            <svg viewBox="0 0 10 10" width="10" height="10"><path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1.2" /></svg>
          </button>
        </div>
      </header>

      <div className="tr-toolbar">
        <button type="button" className="tr-btn primary" onClick={openFilePicker} title="Ctrl+O">
          <span className="tr-ico">＋</span> {t.addFile}
        </button>
        <button type="button" className="tr-btn" onClick={() => setAddOpen({ source: 'magnet' })} title="Ctrl+M">
          <span className="tr-ico">🔗</span> {t.addMagnet}
        </button>
        <span className="tr-sep" />
        <button type="button" className="tr-btn" disabled={activeSelection.length === 0} onClick={() => void Promise.all(activeSelection.map((id) => act({ action: 'resume', id })))}>
          <span className="tr-ico">▶</span> {t.start}
        </button>
        <button type="button" className="tr-btn" disabled={activeSelection.length === 0} onClick={() => void Promise.all(activeSelection.map((id) => act({ action: 'pause', id })))}>
          <span className="tr-ico">⏸</span> {t.pause}
        </button>
        <button type="button" className="tr-btn" onClick={() => void act({ action: 'pauseAll' }, t.notices.stoppedAll)}>
          <span className="tr-ico">⏹</span> {t.stopAll}
        </button>
        <button type="button" className="tr-btn" disabled={activeSelection.length === 0} onClick={() => setRemoveFor(selected)}>
          <span className="tr-ico">🗑</span> {t.remove}
        </button>
        <span className="tr-sep" />
        <button type="button" className="tr-btn icon" disabled={!selected} title={t.up} onClick={() => selected && void act({ action: 'moveUp', id: selected.id })}>↑</button>
        <button type="button" className="tr-btn icon" disabled={!selected} title={t.down} onClick={() => selected && void act({ action: 'moveDown', id: selected.id })}>↓</button>
        <span className="tr-sep" />
        <button
          type="button"
          className={`tr-btn${settings?.altEnabled ? ' active' : ''}`}
          onClick={() => settings && void act({ action: 'settings', patch: { altEnabled: !settings.altEnabled } })}
          title={t.alt}
        >
          🐢 {t.alt}
        </button>
        <div className="tr-columns">
          <button type="button" className="tr-btn" onClick={() => setColumnsOpen((open) => !open)}>{t.columns} ▾</button>
          {columnsOpen && (
            <div className="tr-menu columns">
              {COLUMNS.map((column) => (
                <label key={column.key}>
                  <input
                    type="checkbox"
                    checked={!hidden.includes(column.key)}
                    onChange={() =>
                      setHidden((current) =>
                        current.includes(column.key) ? current.filter((key) => key !== column.key) : [...current, column.key],
                      )
                    }
                  />
                  {t.col[column.key]}
                </label>
              ))}
            </div>
          )}
        </div>
        <span className="tr-grow" />
        <input className="tr-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.search} />
        <button type="button" className="tr-btn" onClick={() => setSettingsOpen(true)}>⚙ {t.settingsLabel}</button>
      </div>

      <div className="tr-filters">
        {(['all', 'downloading', 'seeding', 'active', 'stopped'] as Filter[]).map((entry) => (
          <button key={entry} type="button" className={`tr-filter${filter === entry ? ' active' : ''}`} onClick={() => setFilter(entry)}>
            {t.filters[entry]}
            <span className="count">
              {entry === 'all' ? counts.all : entry === 'downloading' ? counts.downloading : entry === 'seeding' ? counts.seeding : entry === 'stopped' ? counts.stopped : items.filter((item) => ['downloading', 'seeding', 'checking'].includes(item.status)).length}
            </span>
          </button>
        ))}
      </div>

      <div className="tr-body">
        <div className="tr-table-wrap">
          <div className="tr-head" style={{ gridTemplateColumns: template }} ref={headRef}>
            {visible.map((column) => (
              <div
                key={column.key}
                className={`tr-th${column.numeric ? ' num' : ''}`}
                onClick={() => setSort((current) => ({ key: column.key, dir: current.key === column.key ? (current.dir === 1 ? -1 : 1) : 1 }))}
              >
                {t.col[column.key]}
                {sort.key === column.key ? <span className="tr-sort">{sort.dir === 1 ? '▲' : '▼'}</span> : null}
                <span
                  className="tr-resize"
                  role="separator"
                  aria-orientation="vertical"
                  onMouseDown={(event) => startResize(event, column.key)}
                  onClick={(event) => event.stopPropagation()}
                />
              </div>
            ))}
          </div>

          <div className="tr-rows" ref={rowsRef}>
            {sorted.map((item) => {
              const progress = percentOf(item);
              const isSelected = item.id === selectedId;
              return (
                <div
                  key={item.id}
                  className={`tr-row${isSelected ? ' selected' : ''}${checked.includes(item.id) ? ' checked' : ''}`}
                  style={{ gridTemplateColumns: template }}
                  onClick={(event) => toggleChecked(item.id, event.ctrlKey || event.metaKey)}
                  onDoubleClick={() => {
                    const running = item.status === 'downloading' || item.status === 'seeding' || item.status === 'checking';
                    void act({ action: running ? 'pause' : 'resume', id: item.id });
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setSelectedId(item.id);
                    setContext({ x: event.clientX, y: event.clientY, item });
                  }}
                >
                  {visible.map((column) => {
                    switch (column.key) {
                      case 'name':
                        return (
                          <div key={column.key} className="tr-td name" title={item.name}>
                            <span className={`tr-dot ${item.status}`} />
                            <span className="tr-name">{item.name}</span>
                          </div>
                        );
                      case 'size':
                        return <div key={column.key} className="tr-td num">{formatBytes(item.totalLength)}</div>;
                      case 'progress':
                        return (
                          <div key={column.key} className="tr-td num progress">
                            <ProgressBar value={progress} />
                            <span>{item.status === 'checking' ? `${Math.round((item.verifyProgress ?? 0) * 100)}%` : `${(progress * 100).toFixed(1)}%`}</span>
                          </div>
                        );
                      case 'status':
                        return (
                          <div key={column.key} className={`tr-td status ${item.status}`} title={item.error ?? ''}>
                            {t.status[item.status] ?? item.status}
                          </div>
                        );
                      case 'peers':
                        return <div key={column.key} className="tr-td num">{item.seeders} ({item.connections})</div>;
                      case 'down':
                        return <div key={column.key} className="tr-td num">{speed(item.downloadSpeed)}</div>;
                      case 'up':
                        return <div key={column.key} className="tr-td num">{speed(item.uploadSpeed)}</div>;
                      case 'eta':
                        return <div key={column.key} className="tr-td num">{item.status === 'seeding' || item.status === 'complete' ? '—' : item.eta > 0 ? formatEta(item.eta) : '—'}</div>;
                      case 'ratio':
                        return <div key={column.key} className="tr-td num">{item.ratio.toFixed(2)}</div>;
                      case 'added':
                        return <div key={column.key} className="tr-td num">{formatDate(item.addedAt, lang)}</div>;
                      default:
                        return <div key={column.key} className="tr-td" />;
                    }
                  })}
                </div>
              );
            })}
            {sorted.length === 0 && <p className="tr-empty">{items.length === 0 ? t.empty : t.emptyFilter}</p>}
          </div>
        </div>

        <section className={`tr-panel${panelOpen ? '' : ' collapsed'}`} style={{ height: panelOpen ? panelHeight : 44 }}>
          <div className="tr-panel-grip" onMouseDown={startPanelResize} />
          <div className="tr-tabs">
            {(['general', 'files', 'peers', 'trackers', 'speed'] as DetailTab[]).map((entry) => (
              <button key={entry} type="button" className={`tr-tab${tab === entry ? ' active' : ''}`} onClick={() => { setTab(entry); setPanelOpen(true); }}>
                {t.tabs[entry]}
              </button>
            ))}
            <span className="tr-grow" />
            <button type="button" className="tr-btn icon" onClick={() => setPanelOpen((open) => !open)}>{panelOpen ? '▾' : '▸'}</button>
          </div>

          {panelOpen && (
            <div className="tr-panel-body">
              {!selected ? (
                <p className="tr-muted">{t.notices.noSelection}</p>
              ) : tab === 'general' ? (
                <div className="tr-general">
                  <dl>
                    <dt>{t.general.savePath}</dt><dd title={selected.dir}>{selected.dir || '—'}</dd>
                    <dt>{t.general.totalSize}</dt><dd>{formatBytes(selected.totalLength)}</dd>
                    <dt>{t.general.downloaded}</dt><dd>{formatBytes(selected.completedLength)}</dd>
                    <dt>{t.general.uploaded}</dt><dd>{formatBytes(selected.uploadedLength)}</dd>
                    <dt>{t.general.speed}</dt><dd>↓ {speed(selected.downloadSpeed)} · ↑ {speed(selected.uploadSpeed)}</dd>
                    <dt>{t.general.connections}</dt><dd>{selected.connections} · {t.general.seeds}: {selected.seeders}</dd>
                    <dt>{t.general.ratio}</dt><dd>{selected.ratio.toFixed(2)}</dd>
                    <dt>{t.general.eta}</dt><dd>{selected.eta > 0 ? formatEta(selected.eta) : '—'}</dd>
                    <dt>{t.general.hash}</dt><dd className="mono" title={selected.infoHash}>{selected.infoHash || '—'}</dd>
                    <dt>{t.general.created}</dt><dd>{formatDate(selected.meta?.creationDate, lang)}</dd>
                    <dt>{t.general.comment}</dt><dd>{selected.meta?.comment ?? (selected.meta ? '—' : t.general.noMeta)}</dd>
                    <dt>{t.general.pieces}</dt><dd>{selected.meta ? `${selected.meta.pieces} × ${formatBytes(selected.meta.pieceLength)}` : '—'}</dd>
                    {selected.error ? (<><dt>{t.general.error}</dt><dd className="tr-error-text">{selected.error}</dd></>) : null}
                  </dl>
                  <div className="tr-general-actions">
                    <button type="button" className="tr-btn" onClick={() => void copyMagnet(selected.id, flash, t.notices.copied)}>{t.general.magnet}</button>
                    <button type="button" className="tr-btn" onClick={() => void torrentApi.pickDirectory(selected.dir).then(() => undefined)}>📂 {t.dialogs.openFolder}</button>
                  </div>
                </div>
              ) : tab === 'files' ? (
                <div className="tr-files">
                  <div className="tr-files-head">
                    <span>{t.files.path}</span>
                    <span>{t.files.size}</span>
                    <span>{t.files.progress}</span>
                    <span>{t.files.priority}</span>
                  </div>
                  <div className="tr-files-list">
                    {selected.files.length === 0 && <p className="tr-muted">{t.general.noMeta}</p>}
                    {selected.files.map((file: TorrentFile) => (
                      <div key={file.index} className="tr-file">
                        <label title={file.path}>
                          <input
                            type="checkbox"
                            checked={fileSelection.includes(file.index)}
                            onChange={() =>
                              setFileSelection((current) =>
                                current.includes(file.index) ? current.filter((entry) => entry !== file.index) : [...current, file.index],
                              )
                            }
                          />
                          <span>{file.path}</span>
                        </label>
                        <span>{formatBytes(file.length)}</span>
                        <span className="tr-file-progress">
                          <ProgressBar value={file.length > 0 ? file.completedLength / file.length : 0} />
                          {file.length > 0 ? `${Math.round((file.completedLength / file.length) * 100)}%` : '0%'}
                        </span>
                        <select
                          value={file.priority}
                          onChange={(event) => void act({ action: 'priority', id: selected.id, index: file.index, priority: event.target.value as 'low' | 'normal' | 'high' })}
                        >
                          <option value="low">{t.files.low}</option>
                          <option value="normal">{t.files.normal}</option>
                          <option value="high">{t.files.high}</option>
                        </select>
                      </div>
                    ))}
                  </div>
                  <div className="tr-files-actions">
                    <button type="button" className="tr-btn primary" onClick={() => void act({ action: 'files', id: selected.id, files: fileSelection }, t.files.apply)}>
                      {t.files.apply}
                    </button>
                    <span className="tr-muted">{fileSelection.length} {t.files.selected}</span>
                  </div>
                </div>
              ) : tab === 'peers' ? (
                <div className="tr-peers">
                  <div className="tr-peers-head">
                    <span>{t.peers.address}</span><span>{t.peers.progress}</span><span>{t.peers.down}</span><span>{t.peers.up}</span><span>{t.peers.type}</span>
                  </div>
                  {(details?.id === selected.id ? details.peers : selected.peers).length === 0 && <p className="tr-muted">{t.peers.empty}</p>}
                  {(details?.id === selected.id ? details.peers : selected.peers).map((peer, index) => (
                    <div key={`${peer.address}-${index}`} className="tr-peer">
                      <span className="mono">{peer.address}</span>
                      <span>{peer.client || '—'}</span>
                      <span>{speed(peer.downloadSpeed)}</span>
                      <span>{speed(peer.uploadSpeed)}</span>
                      <span className={peer.seeder ? 'seed' : ''}>{peer.seeder ? t.peers.seeder : t.peers.leech}</span>
                    </div>
                  ))}
                </div>
              ) : tab === 'trackers' ? (
                <TrackersTab
                  item={selected}
                  trackers={details?.id === selected.id ? details.trackers : selected.trackers}
                  t={t}
                  onAdd={(url) => void act({ action: 'addTracker', id: selected.id, url })}
                  onRemove={(url) => void act({ action: 'removeTracker', id: selected.id, url })}
                />
              ) : (
                <SpeedChart history={selected.history ?? []} lang={lang} />
              )}
            </div>
          )}
        </section>
      </div>

      <footer className="tr-statusbar">
        <span>↓ {speed(totalDown)}</span>
        <span>↑ {speed(totalUp)}</span>
        <span>{t.statusBar.dht}: {settings?.dht ? t.statusBar.dhtOn : t.statusBar.dhtOff}</span>
        <span>{state?.stats?.active ?? 0} {t.statusBar.active}</span>
        <span className="tr-grow" />
        <span>{t.statusBar.free}: {formatBytes(state?.stats?.freeSpace ?? 0)}</span>
      </footer>

      {notice && <div className="tr-notice">{notice}</div>}
      {error && <div className="tr-offline">{t.notices.offline}</div>}

      <input
        ref={fileInput}
        type="file"
        accept=".torrent,application/x-bittorrent"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void readFile(file);
        }}
      />

      {addOpen && settings && (
        <AddDialog
          t={t}
          settings={settings}
          items={items}
          initial={addOpen}
          onClose={() => setAddOpen(null)}
          onAdded={() => {
            setAddOpen(null);
            flash(t.notices.added);
            void load();
          }}
          onError={(message) => flash(message)}
        />
      )}

      {settingsOpen && settings && (
        <SettingsDialog
          t={t}
          settings={settings}
          onClose={() => setSettingsOpen(false)}
          onSave={async (patch) => {
            const next = await torrentApi.action({ action: 'settings', patch });
            setState(next);
            setSettingsOpen(false);
            flash(t.settings.saved);
          }}
          onPickDirectory={(initial) => torrentApi.pickDirectory(initial)}
        />
      )}

      {removeFor && (
        <div className="tr-modal-backdrop" onClick={() => setRemoveFor(null)}>
          <div className="tr-modal small" onClick={(event) => event.stopPropagation()}>
            <h3>{t.dialogs.removeTitle}</h3>
            <p className="tr-muted">{removeFor.name}</p>
            <p className="tr-muted">{t.dialogs.removeBody}</p>
            <div className="tr-modal-actions">
              <button type="button" className="tr-btn" onClick={() => setRemoveFor(null)}>{t.dialogs.cancel}</button>
              <button
                type="button"
                className="tr-btn"
                onClick={() => {
                  void act({ action: 'remove', id: removeFor.id }, t.notices.removed);
                  setRemoveFor(null);
                }}
              >
                {t.dialogs.removeOnly}
              </button>
              <button
                type="button"
                className="tr-btn danger"
                onClick={() => {
                  void act({ action: 'remove', id: removeFor.id, deleteData: true }, t.notices.removed);
                  setRemoveFor(null);
                }}
              >
                {t.dialogs.removeAll}
              </button>
            </div>
          </div>
        </div>
      )}

      {limitFor && (
        <LimitDialog
          t={t}
          item={limitFor}
          onClose={() => setLimitFor(null)}
          onApply={(download, upload) => {
            void act({ action: 'limit', id: limitFor.id, download, upload });
            setLimitFor(null);
          }}
        />
      )}

      {context && (
        <div className="tr-menu context" style={{ left: context.x, top: context.y }} onMouseLeave={() => setContext(null)}>
          <button type="button" onClick={() => { void act({ action: context.item.status === 'paused' ? 'resume' : 'pause', id: context.item.id }); setContext(null); }}>
            {context.item.status === 'paused' ? t.start : t.pause}
          </button>
          <button type="button" onClick={() => { void act({ action: 'recheck', id: context.item.id }); setContext(null); }}>{t.dialogs.recheck}</button>
          <button type="button" onClick={() => { void act({ action: 'sequential', id: context.item.id, sequential: !context.item.sequential }); setContext(null); }}>
            {t.dialogs.sequential}{context.item.sequential ? ' ✓' : ''}
          </button>
          <div className="tr-menu-sub">
            <span>{t.dialogs.priority}</span>
            {(['high', 'normal', 'low'] as const).map((level) => (
              <button
                key={level}
                type="button"
                onClick={() => {
                  void act({ action: 'priorityAll', id: context.item.id, priority: level });
                  setContext(null);
                }}
              >
                {t.files[level]}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => { void copyMagnet(context.item.id, flash, t.notices.copied); setContext(null); }}>{t.dialogs.copyMagnet}</button>
          <button type="button" onClick={() => { setLimitFor(context.item); setContext(null); }}>{t.dialogs.limitTitle}</button>
          <button type="button" onClick={() => { void torrentApi.pickDirectory(context.item.dir); setContext(null); }}>{t.dialogs.openFolder}</button>
          <button type="button" className="danger" onClick={() => { setRemoveFor(context.item); setContext(null); }}>{t.remove}</button>
        </div>
      )}
    </div>
  );
}

async function copyMagnet(id: string, flash: (message: string) => void, message: string): Promise<void> {
  try {
    const { magnet } = await torrentApi.magnet(id);
    await navigator.clipboard.writeText(magnet);
    flash(message);
  } catch {
    flash('clipboard unavailable');
  }
}

function TrackersTab({
  item,
  trackers,
  t,
  onAdd,
  onRemove,
}: {
  item: TorrentItem;
  trackers: TorrentTracker[];
  t: (typeof TEXT)['en'];
  onAdd: (url: string) => void;
  onRemove: (url: string) => void;
}) {
  const [draft, setDraft] = useState('');
  return (
    <div className="tr-trackers">
      <div className="tr-trackers-head">
        <span>{t.trackers.url}</span><span>{t.trackers.status}</span><span>{t.trackers.peers}</span><span />
      </div>
      {trackers.length === 0 && <p className="tr-muted">{t.trackers.empty}</p>}
      {trackers.map((tracker) => (
        <div key={tracker.url} className="tr-tracker">
          <span className="mono" title={tracker.url}>{tracker.url}</span>
          <span className={`tr-tracker-status ${tracker.status}`}>{tracker.status === 'unknown' ? '—' : tracker.status}</span>
          <span>{tracker.peers || '—'}</span>
          <button type="button" className="tr-btn tiny" onClick={() => onRemove(tracker.url)}>{t.trackers.remove}</button>
        </div>
      ))}
      <div className="tr-tracker-add">
        <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="udp://tracker.example:6969/announce" />
        <button
          type="button"
          className="tr-btn"
          disabled={!/^(https?|udp):\/\//i.test(draft.trim())}
          onClick={() => {
            onAdd(draft.trim());
            setDraft('');
          }}
        >
          {t.trackers.add}
        </button>
      </div>
      <p className="tr-muted mono">{item.infoHash}</p>
    </div>
  );
}

function AddDialog({
  t,
  settings,
  items,
  initial,
  onClose,
  onAdded,
  onError,
}: {
  t: (typeof TEXT)['en'];
  settings: TorrentSettings;
  items: TorrentItem[];
  initial: { source: 'file' | 'magnet'; data?: string; magnet?: string };
  onClose: () => void;
  onAdded: () => void;
  onError: (message: string) => void;
}) {
  const [magnet, setMagnet] = useState(initial.magnet ?? '');
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof torrentApi.inspect>> | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [dir, setDir] = useState(settings.defaultDir);
  const [start, setStart] = useState(settings.startOnAdd);
  const [sequential, setSequential] = useState(settings.sequential);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  // The same file is already in the list: say so before adding anything.
  const existing = useMemo(
    () =>
      initial.source === 'file' && preview
        ? items.find((item) => item.infoHash.toLowerCase() === preview.infoHash.toLowerCase()) ?? null
        : null,
    [initial.source, items, preview],
  );

  const inspect = useCallback(
    async (payload: { data?: string; magnet?: string }) => {
      try {
        setBusy(true);
        setError(null);
        const result = await torrentApi.inspect(payload);
        setPreview(result);
        setSelected(result.files.filter((file) => file.selected).map((file) => file.index));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (initial.source === 'file' && initial.data) void inspect({ data: initial.data });
    // Reading the pasted link is what the "Read link" button does for magnets.
  }, [initial, inspect]);

  const submit = async () => {
    try {
      setBusy(true);
      setError(null);
      const files = preview && preview.files.length > 0 ? selected : undefined;
      const host = window.mobdi?.addTorrentRequest;
      if (initial.source === 'file' && initial.data && host) {
        // The main process adds it, checks for a duplicate and makes a numbered
        // copy when one is asked for.
        const result = await host({ data: initial.data, name: preview?.name, dir, start, sequential, files, replace: Boolean(existing) || confirmed });
        if (result.status === 'duplicate') {
          setConfirmed(true);
          setError(`${t.add.duplicate}: «${result.name ?? ''}»`);
          return;
        }
        if (result.status === 'error') throw new Error(result.error ?? 'add failed');
      } else {
        await torrentApi.add({
          magnet: initial.source === 'magnet' ? magnet.trim() : undefined,
          data: initial.source === 'file' ? initial.data : undefined,
          name: preview?.name,
          dir,
          start,
          sequential,
          files,
        });
      }
      onAdded();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      onError(message);
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = initial.source === 'file' ? Boolean(initial.data) : preview !== null && magnet.trim().length > 0;

  return (
    <div className="tr-modal-backdrop" onClick={onClose}>
      <div className="tr-modal" onClick={(event) => event.stopPropagation()}>
        <h3>{t.add.title}</h3>
        <p className="tr-chip">{initial.source === 'file' ? t.add.file : t.add.magnet}</p>

        {initial.source === 'magnet' && (
          <div className="tr-inline">
            <input
              autoFocus
              value={magnet}
              onChange={(event) => {
                setMagnet(event.target.value);
                setPreview(null);
              }}
              placeholder={t.add.magnetPlaceholder}
              spellCheck={false}
            />
            <button type="button" className="tr-btn" disabled={!magnet.trim() || busy} onClick={() => void inspect({ magnet: magnet.trim() })}>
              {t.add.inspect}
            </button>
          </div>
        )}

        {preview && (
          <div className="tr-preview">
            <div className="tr-preview-head">
              <strong>{preview.name}</strong>
              <span>{preview.totalLength > 0 ? formatBytes(preview.totalLength) : `${preview.files.length} ${t.add.total}`}</span>
            </div>
            <p className="tr-muted mono">{preview.infoHash}</p>
            {preview.files.length > 0 && (
              <div className="tr-preview-files">
                <div className="tr-preview-files-head">
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.length === preview.files.length}
                      onChange={() => setSelected(selected.length === preview.files.length ? [] : preview.files.map((file) => file.index))}
                    />
                    {t.add.files}
                  </label>
                  <span>{selected.length}/{preview.files.length}</span>
                </div>
                <div className="tr-preview-file-list">
                  {preview.files.map((file) => (
                    <label key={file.index} title={file.path}>
                      <input
                        type="checkbox"
                        checked={selected.includes(file.index)}
                        onChange={() =>
                          setSelected((current) =>
                            current.includes(file.index) ? current.filter((entry) => entry !== file.index) : [...current, file.index],
                          )
                        }
                      />
                      <span>{file.path}</span>
                      <span>{formatBytes(file.length)}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {preview.trackers.length > 0 && (
              <details>
                <summary>{t.add.trackers} ({preview.trackers.length})</summary>
                <ul className="tr-tracker-list mono">
                  {preview.trackers.map((tracker) => <li key={tracker}>{tracker}</li>)}
                </ul>
              </details>
            )}
          </div>
        )}

        {existing && (
          <div className="tr-dup">
            <p>{t.add.duplicate}: «{existing.name}»</p>
            <p className="tr-muted">{t.add.duplicateNote}</p>
          </div>
        )}

        <label className="tr-field">
          <span>{t.add.dir}</span>
          <div className="tr-inline">
            <input value={dir} onChange={(event) => setDir(event.target.value)} dir="ltr" />
            <button
              type="button"
              className="tr-btn"
              onClick={async () => {
                const picked = await torrentApi.pickDirectory(dir);
                if (picked.path) setDir(picked.path);
              }}
            >
              {t.add.choose}
            </button>
          </div>
        </label>

        <div className="tr-inline toggles">
          <label className="tr-check"><Toggle checked={start} onChange={setStart} label={t.add.start} /> {t.add.start}</label>
          <label className="tr-check"><Toggle checked={sequential} onChange={setSequential} label={t.add.sequential} /> {t.add.sequential}</label>
        </div>

        {error && <p className="tr-error">{error}</p>}

        <div className="tr-modal-actions">
          <button type="button" className="tr-btn" onClick={onClose}>{t.add.cancel}</button>
          <button type="button" className="tr-btn primary" disabled={!canSubmit || busy} onClick={() => void submit()}>
            {existing || confirmed ? t.add.numbered : t.add.submit}
          </button>
        </div>
      </div>
    </div>
  );
}

function SettingsDialog({
  t,
  settings,
  onClose,
  onSave,
  onPickDirectory,
}: {
  t: (typeof TEXT)['en'];
  settings: TorrentSettings;
  onClose: () => void;
  onSave: (patch: Partial<TorrentSettings>) => Promise<void>;
  onPickDirectory: (initial: string) => Promise<{ path: string | null }>;
}) {
  const [draft, setDraft] = useState<TorrentSettings>(settings);
  const [section, setSection] = useState<'general' | 'connection' | 'bandwidth' | 'queueing' | 'bittorrent'>('general');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const patch = (values: Partial<TorrentSettings>) => setDraft((current) => ({ ...current, ...values }));
  const kb = (bytes: number) => Math.round(bytes / 1024);
  const bytes = (value: number) => Math.max(0, Math.round(value)) * 1024;

  return (
    <div className="tr-modal-backdrop" onClick={onClose}>
      <div className="tr-modal settings" onClick={(event) => event.stopPropagation()}>
        <h3>{t.settings.title}</h3>
        <div className="tr-settings">
          <nav>
            {(['general', 'connection', 'bandwidth', 'queueing', 'bittorrent'] as const).map((entry) => (
              <button key={entry} type="button" className={section === entry ? 'active' : ''} onClick={() => setSection(entry)}>
                {t.settings.sections[entry]}
              </button>
            ))}
          </nav>
          <div className="tr-settings-body">
            {section === 'general' && (
              <>
                <label className="tr-field">
                  <span>{t.settings.defaultDir}</span>
                  <div className="tr-inline">
                    <input value={draft.defaultDir} onChange={(event) => patch({ defaultDir: event.target.value })} dir="ltr" />
                    <button
                      type="button"
                      className="tr-btn"
                      onClick={async () => {
                        const picked = await onPickDirectory(draft.defaultDir);
                        if (picked.path) patch({ defaultDir: picked.path });
                      }}
                    >
                      {t.add.choose}
                    </button>
                  </div>
                </label>
                <label className="tr-check"><Toggle checked={draft.startOnAdd} onChange={(value) => patch({ startOnAdd: value })} /> {t.settings.startOnAdd}</label>
                <label className="tr-check"><Toggle checked={draft.startOnLaunch} onChange={(value) => patch({ startOnLaunch: value })} /> {t.settings.startOnLaunch}</label>
                <p className="tr-muted">{t.settings.startOnLaunchHint}</p>
                <label className="tr-check"><Toggle checked={draft.sequential} onChange={(value) => patch({ sequential: value })} /> {t.settings.sequential}</label>
              </>
            )}
            {section === 'connection' && (
              <>
                <NumberField label={t.settings.listenPort} value={draft.listenPort} min={1024} max={65535} onChange={(value) => patch({ listenPort: value })} />
                <NumberField label={t.settings.maxPeers} value={draft.maxPeersPerTorrent} min={4} max={200} onChange={(value) => patch({ maxPeersPerTorrent: value })} />
                <div className="tr-field">
                  <span>{t.settings.encryption}</span>
                  <div className="tr-segment">
                    {(['disable', 'allow', 'prefer', 'require'] as const).map((mode) => (
                      <button key={mode} type="button" className={draft.encryption === mode ? 'active' : ''} onClick={() => patch({ encryption: mode })}>
                        {t.settings.encryptionModes[mode]}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="tr-check"><Toggle checked={draft.upnp} onChange={(value) => patch({ upnp: value })} /> {t.settings.upnp}</label>
              </>
            )}
            {section === 'bandwidth' && (
              <>
                <NumberField label={t.settings.downloadLimit} value={kb(draft.downloadLimit)} onChange={(value) => patch({ downloadLimit: bytes(value) })} />
                <NumberField label={t.settings.uploadLimit} value={kb(draft.uploadLimit)} onChange={(value) => patch({ uploadLimit: bytes(value) })} />
                <NumberField label={t.settings.altDownload} value={kb(draft.altDownloadLimit)} onChange={(value) => patch({ altDownloadLimit: bytes(value) })} />
                <NumberField label={t.settings.altUpload} value={kb(draft.altUploadLimit)} onChange={(value) => patch({ altUploadLimit: bytes(value) })} />
                <label className="tr-check"><Toggle checked={draft.altEnabled} onChange={(value) => patch({ altEnabled: value })} /> {t.settings.altEnabled}</label>
              </>
            )}
            {section === 'queueing' && (
              <>
                <NumberField label={t.settings.maxDownloads} value={draft.maxActiveDownloads} min={1} max={50} onChange={(value) => patch({ maxActiveDownloads: value })} />
                <NumberField label={t.settings.maxTorrents} value={draft.maxActiveTorrents} min={1} max={100} onChange={(value) => patch({ maxActiveTorrents: value })} />
                <NumberField label={t.settings.seedRatio} value={draft.seedRatio} min={0} max={100} step={0.1} onChange={(value) => patch({ seedRatio: value })} />
                <NumberField label={t.settings.seedTime} value={draft.seedTimeMinutes} min={0} max={100000} step={5} onChange={(value) => patch({ seedTimeMinutes: value })} />
              </>
            )}
            {section === 'bittorrent' && (
              <>
                <label className="tr-check"><Toggle checked={draft.dht} onChange={(value) => patch({ dht: value })} /> {t.settings.dht}</label>
                <label className="tr-check"><Toggle checked={draft.pex} onChange={(value) => patch({ pex: value })} /> {t.settings.pex}</label>
                <label className="tr-check"><Toggle checked={draft.lsd} onChange={(value) => patch({ lsd: value })} /> {t.settings.lsd}</label>
                <label className="tr-check"><Toggle checked={draft.preallocate} onChange={(value) => patch({ preallocate: value })} /> {t.settings.preallocate}</label>
                <NumberField label={t.settings.diskCache} value={draft.diskCacheMb} min={0} max={4096} step={16} onChange={(value) => patch({ diskCacheMb: value })} />
                <label className="tr-check"><Toggle checked={draft.ipFilterEnabled} onChange={(value) => patch({ ipFilterEnabled: value })} /> {t.settings.ipFilter}</label>
              </>
            )}
          </div>
        </div>
        {error ? <p className="tr-error">{error}</p> : null}

        <div className="tr-modal-actions">
          <button type="button" className="tr-btn" onClick={onClose}>{t.settings.cancel}</button>
          <button
            type="button"
            className="tr-btn primary"
            disabled={busy}
            onClick={async () => {
              try {
                setBusy(true);
                setError('');
                await onSave(draft);
              } catch (issue) {
                setError(issue instanceof Error ? issue.message : String(issue));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t.settings.save}
          </button>
        </div>
      </div>
    </div>
  );
}

function LimitDialog({
  t,
  item,
  onClose,
  onApply,
}: {
  t: (typeof TEXT)['en'];
  item: TorrentItem;
  onClose: () => void;
  onApply: (download: number, upload: number) => void;
}) {
  // Opened on the limits already saved for this torrent, so applying them again
  // shows the same values instead of resetting the box to zero.
  const [download, setDownload] = useState(() => Math.round((item.downloadLimit ?? 0) / 1024));
  const [upload, setUpload] = useState(() => Math.round((item.uploadLimit ?? 0) / 1024));
  return (
    <div className="tr-modal-backdrop" onClick={onClose}>
      <div className="tr-modal small" onClick={(event) => event.stopPropagation()}>
        <h3>{t.dialogs.limitTitle}</h3>
        <p className="tr-muted">{item.name}</p>
        <NumberField label={t.dialogs.limitDown} value={download} max={1024 * 100} onChange={setDownload} />
        <NumberField label={t.dialogs.limitUp} value={upload} max={1024 * 100} onChange={setUpload} />
        <div className="tr-modal-actions">
          <button type="button" className="tr-btn" onClick={onClose}>{t.dialogs.cancel}</button>
          <button type="button" className="tr-btn primary" onClick={() => onApply(download * 1024, upload * 1024)}>{t.dialogs.apply}</button>
        </div>
      </div>
    </div>
  );
}
