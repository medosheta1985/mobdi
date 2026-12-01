export type JobStatus =
  | 'queued'
  | 'connecting'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'canceled';

export type SegmentStatus = 'pending' | 'active' | 'done' | 'error';

/** One HTTP range connection of a download. `end` is inclusive; -1 means "open ended". */
export interface SegmentState {
  index: number;
  start: number;
  end: number;
  downloaded: number;
  status: SegmentStatus;
}

/** Per-download actions performed by the desktop host when the job finishes. */
export interface CompletionOptions {
  show: boolean;
  disconnect: boolean;
  exit: boolean;
  shutdown: boolean;
  sleep: boolean;
  hibernate: boolean;
  force: boolean;
}

export type SchedulerAction = 'startAll' | 'stopAll' | 'startQueue' | 'stopQueue';
export type SchedulerRecurrence = 'once' | 'daily' | 'days';

/** Actions the scheduler can run after it stops a queue. */
export interface SchedulerPostActions {
  retryFailed: boolean;
  disconnect: boolean;
  exit: boolean;
  shutdown: boolean;
  sleep: boolean;
  hibernate: boolean;
  force: boolean;
}

/** One scheduled queue command with optional stop time and post actions. */
export interface SchedulerTask {
  id: string;
  /** Local time in 24h `HH:MM`. */
  time: string;
  action: SchedulerAction;
  /** Queue name for start/stop queue actions (empty = main queue). */
  queue?: string;
  /** `YYYY-MM-DD` for one-off tasks. */
  date?: string;
  recurrence: SchedulerRecurrence;
  /** 0 = Sunday … 6 = Saturday, used when recurrence is `days`. */
  days: number[];
  /** Local time in 24h `HH:MM` at which the queue is stopped. */
  stopTime?: string;
  post?: SchedulerPostActions;
  enabled: boolean;
  /** Minute key (`YYYY-MM-DD HH:MM`) of the last run, to avoid duplicates. */
  lastRun?: string;
  /** Minute key of the last stop run, to avoid duplicates. */
  lastStop?: string;
}

/* ------------------------------------------------------------------ options */

/** One proxy endpoint for a URL scheme. */
export interface ProxyEntry {
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface SiteLogin {
  host: string;
  username: string;
  password: string;
}

export interface PerHostLimit {
  host: string;
  max: number;
}

export interface CustomCategory {
  name: string;
  extensions: string[];
  dir: string;
}

export interface OptionsGeneral {
  launchOnStartup: boolean;
  browserIntegration: boolean;
  monitorClipboard: boolean;
  browsers: string[];
  suppressKey: 'none' | 'alt' | 'ctrl' | 'shift';
  forceKey: 'none' | 'alt' | 'ctrl' | 'shift';
  startMinimized: boolean;
  /** Shared secret the browser extension uses for the local bridge fallback. */
  extensionToken: string;
  /** URL of a `latest.json` manifest used by the in-app update checker. */
  updateUrl: string;
  /** Ask the feed for a newer build on every launch. */
  updateAuto: boolean;
}

export interface OptionsFileTypes {
  extensions: string[];
  excludedUrls: string[];
}

export interface OptionsSaveTo {
  categoryDirs: Record<string, string>;
  categories: CustomCategory[];
  tempDir: string;
}

export interface OptionsDownloads {
  showStartDialog: boolean;
  showCompleteDialog: boolean;
  backgroundStart: boolean;
  antivirusEnabled: boolean;
  antivirusPath: string;
  /** Remembered answer for the "ملف مكرر" dialog; `prompt` asks every time. */
  duplicate: 'rename' | 'overwrite' | 'prompt' | 'open';
  /** True once the user chose a rule, so the legacy default is not mistaken for a choice. */
  duplicateSet: boolean;
  /** Container used when muxing HLS/DASH streams. */
  streamFormat: 'mp4' | 'mkv';
}

export interface OptionsConnection {
  preset: 'dialup' | 'dsl' | 'cable' | 'fiber' | 'custom';
  maxConnections: number;
  perHost: PerHostLimit[];
}

export interface OptionsProxy {
  mode: 'none' | 'system' | 'custom';
  http: ProxyEntry;
  https: ProxyEntry;
  ftp: ProxyEntry;
  socks4: ProxyEntry;
  socks5: ProxyEntry;
}

export interface OptionsDialup {
  autoConnect: boolean;
  reconnect: boolean;
  connectionName: string;
  retries: number;
}

export interface OptionsSounds {
  enabled: boolean;
  started: string;
  completed: string;
  failed: string;
  queueDone: string;
}

export interface Options {
  general: OptionsGeneral;
  fileTypes: OptionsFileTypes;
  saveTo: OptionsSaveTo;
  downloads: OptionsDownloads;
  connection: OptionsConnection;
  proxy: OptionsProxy;
  siteLogins: SiteLogin[];
  dialup: OptionsDialup;
  sounds: OptionsSounds;
}

/** What a queue does once every task in it has finished. */
export type QueueFinishAction = 'none' | 'exit' | 'sleep' | 'shutdown';

/** Per-queue settings managed by the Scheduler window. */
export interface QueueConfig {
  name: string;
  /** Concurrent downloads allowed for this queue (1–10). */
  limit: number;
  enabled: boolean;
  /** Resume paused/unfinished downloads when the queue starts. */
  autoResume: boolean;
  /** The queue may start its own items (start/stop per queue). */
  running: boolean;
  /** Optional action once every task in the queue has finished. */
  onFinish: QueueFinishAction;
}

/* ---------------------------------------------------------------- grabber */

export type GrabberPreset = 'images' | 'mirror' | 'media' | 'custom';

export interface GrabberOptions {
  startUrl: string;
  projectName: string;
  preset: GrabberPreset;
  saveMode: 'flat' | 'mirror';
  rewriteLinks: boolean;
  internalDepth: number;
  externalDepth: number;
  ignorePopups: boolean;
  sameDomainOnly: boolean;
  includeExtensions: string[];
  excludeExtensions: string[];
  includeWildcards: string;
  excludeWildcards: string;
  minSize: number;
  maxSize: number;
  queue: string;
}

export interface GrabberItem {
  url: string;
  /** Page that linked to this item. */
  from: string;
  kind: 'file' | 'page';
  extension: string;
  size: number;
  external: boolean;
  depth: number;
}

export interface GrabberResult {
  items: GrabberItem[];
  pagesScanned: number;
  truncated: boolean;
}

export type StreamKind = 'hls' | 'dash';

/** Adaptive stream metadata attached to a download job. */
/** `direct` = two ready media URLs (video + optional audio) muxed by FFmpeg. */
export type StreamJobKind = StreamKind | 'direct';

export interface StreamJobInfo {
  kind: StreamJobKind;
  format: 'mp4' | 'mkv';
  /** Chosen rendition URL (empty = best available). */
  variantUrl?: string;
  /** Separate audio URL muxed into a video-only rendition (YouTube adaptive). */
  audioUrl?: string;
  label?: string;
}

/** A download resolved from a video page by yt-dlp (quality + subtitles). */
export interface VideoJobInfo {
  /** yt-dlp format selector, e.g. `137+140` or `bestaudio/best`. */
  formatId: string;
  kind: 'video' | 'audio';
  /** Written container: `mp4`, `mkv` or `mp3`. */
  ext: string;
  /** Label shown in the list (e.g. `1080p · MP4`). */
  label?: string;
  /** Subtitle language codes embedded into the file. */
  subtitles: string[];
}

export interface VideoInit {
  url: string;
  formatId: string;
  kind?: 'video' | 'audio';
  /** Chosen container (`mp4`/`mkv`) or `mp3` for audio-only. */
  ext?: string;
  /** Page title, used for the suggested file name. */
  title?: string;
  label?: string;
  subtitles?: string[];
  /** Estimated size of the chosen rendition. */
  size?: number;
  dir?: string;
  filename?: string;
  queue?: string;
  startNow?: boolean;
  /** Keep the new job paused even while its queue is running. */
  defer?: boolean;
  allowDuplicate?: boolean;
  duplicateAction?: 'rename' | 'overwrite';
}

export interface DownloadJob {
  id: string;
  url: string;
  resolvedUrl?: string;
  filename: string;
  dir: string;
  savePath: string;
  category: string;
  description: string;
  headers: Record<string, string>;
  queue: string;
  status: JobStatus;
  size: number;
  downloaded: number;
  resumable: boolean;
  contentType: string;
  segments: SegmentState[];
  maxConnections: number;
  /** Per-file speed limit in KB/s. 0 = use the global setting. */
  speedLimit: number;
  speed: number;
  eta: number;
  connections: number;
  error?: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  /** Internal flags kept for persistence (filename/category inferred from the server). */
  autoName?: boolean;
  autoCategory?: boolean;
  needsProbe?: boolean;
  /** What the desktop host should do when this job completes. */
  completion?: CompletionOptions;
  /**
   * Started by its queue (queue start, scheduled start or "تنزيل الآن"): its
   * progress window stays hidden behind its tray icon and it finishes silently,
   * without the "تم التحميل" dialog.
   */
  queueStarted?: boolean;
  /** Present when this job downloads an HLS/DASH stream through FFmpeg. */
  stream?: StreamJobInfo;
  /** Present when this job downloads a video page through yt-dlp. */
  video?: VideoJobInfo;
}

export interface StreamInit {
  url: string;
  kind?: StreamJobKind;
  /** Second URL holding the audio of a video-only rendition. */
  audioUrl?: string;
  format?: 'mp4' | 'mkv';
  dir?: string;
  filename?: string;
  headers?: Record<string, string>;
  queue?: string;
  startNow?: boolean;
  variantUrl?: string;
  label?: string;
  /** Keep the new job paused even while its queue is running. */
  defer?: boolean;
  /** Skip the duplicate-link guard and always create a new job. */
  allowDuplicate?: boolean;
  /** Per-download duplicate rule chosen in the "ملف مكرر" dialog. */
  duplicateAction?: 'rename' | 'overwrite';
}

export interface JobInit {
  url: string;
  filename?: string;
  dir?: string;
  category?: string;
  description?: string;
  headers?: Record<string, string>;
  maxConnections?: number;
  startNow?: boolean;
  queue?: string;
  /** Keep the new job paused even while its queue is running. */
  defer?: boolean;
  /** Skip the duplicate-link guard and always create a new job. */
  allowDuplicate?: boolean;
  /** Per-download duplicate rule chosen in the "ملف مكرر" dialog. */
  duplicateAction?: 'rename' | 'overwrite';
}

/** What an incoming link collides with: a live job, finished history or a file on disk. */
export interface DuplicateCheck {
  url: string;
  filename: string;
  dir: string;
  savePath: string;
  /** The target path already exists on disk. */
  existing: boolean;
  /**
   * The file "فتح الملف الحالي" opens. Equal to `savePath` when the target
   * exists; for a link match it is the completed job's file, or a numbered copy
   * in the save folder, which may live in another folder than the dialog shows.
   * When nothing of it is on disk it is the save folder itself.
   */
  openPath?: string;
  /**
   * An unfinished job for this file (same target path). "الكتابة على الملف
   * الحالي" resumes it instead of adding a second download of the same file.
   */
  resumeJobId?: string;
  /** Whether the link or the target file name/path matched. */
  match: 'url' | 'path';
  /** A queued/connecting/downloading job for the same link or file. */
  active?: DownloadJob;
  /** A completed job for the same link or file. */
  completed?: DownloadJob;
  /** A paused/failed/canceled job for the same link or file. */
  recorded?: DownloadJob;
}

/**
 * What a new address for a paused/failed download points at, compared with the
 * file and bytes already on disk. "تحديث عنوان التحميل" checks this before it
 * touches the job, so the user can confirm a different file explicitly.
 */
export interface RefreshCheck {
  url: string;
  resolvedUrl: string;
  filename: string;
  size: number;
  contentType: string;
  resumable: boolean;
  /** The job as it stands now. */
  currentFilename: string;
  currentSize: number;
  downloaded: number;
  /** False when both sizes are known and differ: the link is another file. */
  sizeMatches: boolean;
  /** False when the new link names the file differently. */
  nameMatches: boolean;
  /** A clear mismatch that needs confirmation before anything changes. */
  mismatch: 'size' | 'name' | null;
}

export interface Settings {
  maxConnections: number;
  maxConcurrent: number;
  limitEnabled: boolean;
  limitKbps: number;
  rememberPath: boolean;
  lastDir: string;
  language: 'en' | 'ar';
  showCompleteDialog: boolean;
  queueRunning: boolean;
  startOnAdd: boolean;
  /** How glassy the theme is: 0 = flat panels, 100 = most see-through. */
  glass: number;
  /** Panel palette: the dark cyber theme or the white glass one. */
  theme: 'dark' | 'light';
  /** What a double-click on a grid row does: open the file or its properties. */
  doubleClickAction: 'open' | 'properties';
}

export interface GlobalStats {
  active: number;
  queued: number;
  paused: number;
  done: number;
  total: number;
  speed: number;
  limitEnabled: boolean;
  limitKbps: number;
  queueRunning: boolean;
}

export interface ProbeResult {
  url: string;
  resolvedUrl: string;
  filename: string;
  size: number;
  contentType: string;
  resumable: boolean;
  category: string;
}

export interface EngineSnapshot {
  jobs: DownloadJob[];
  stats: GlobalStats;
  settings: Settings;
  scheduler: SchedulerTask[];
  options: Options;
  queues: QueueConfig[];
}
