import type { DownloadJob, Options } from './types';

export type DuplicateChoice = 'rename' | 'overwrite' | 'open';
export type DuplicateRule = Options['downloads']['duplicate'];

/**
 * Query parameters that change on every click of the same download link
 * (signed CDN links, session tokens). They are ignored when matching links.
 */
const VOLATILE_PARAMS = new Set([
  'token',
  'auth',
  'auth_token',
  'access_token',
  'download_token',
  'session',
  'sessionid',
  'session_id',
  'expire',
  'expires',
  'expiry',
  'exp',
  'signature',
  'sig',
  'policy',
  'key',
  'timestamp',
  'ts',
  '_',
  'nocache',
  'cachebust',
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-date',
  'x-amz-expires',
  'x-amz-security-token',
  'hdnts',
]);

/**
 * Stable identity of a download link: lowercase scheme/host, no default port,
 * no fragment and no volatile session parameters. A `?token=` that changes on
 * every click therefore still matches the same file.
 */
export function normalizeUrlKey(value: string): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    url.hash = '';
    url.protocol = url.protocol.toLowerCase();
    url.hostname = url.hostname.toLowerCase();
    if ((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')) url.port = '';
    for (const name of [...url.searchParams.keys()]) {
      if (VOLATILE_PARAMS.has(name.toLowerCase())) url.searchParams.delete(name);
    }
    return url.toString();
  } catch {
    return raw;
  }
}

/** True when two links point at the same download, ignoring volatile params. */
export function sameDownloadUrl(a: string, b: string): boolean {
  const left = normalizeUrlKey(a);
  return left !== '' && left === normalizeUrlKey(b);
}

/** Case- and separator-insensitive identity for a Windows/macOS/Linux path. */
export function normalizePathKey(value: string): string {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '')
    .toLowerCase();
}

export function sameTargetPath(a: string, b: string): boolean {
  const left = normalizePathKey(a);
  return left !== '' && left === normalizePathKey(b);
}

/** Statuses that count as an in-flight download. */
export function isLiveStatus(status: DownloadJob['status']): boolean {
  return status === 'queued' || status === 'connecting' || status === 'downloading';
}

export interface DuplicateMatch {
  /** Queued/connecting/downloading job for the same link or file. */
  active?: DownloadJob;
  /** Finished job for the same link or file. */
  completed?: DownloadJob;
  /** Paused/failed/canceled job for the same link or file. */
  recorded?: DownloadJob;
  /** What matched: the link or the target file name/path. */
  match: 'url' | 'path';
}

/**
 * Finds a download that collides with an incoming link either by normalized
 * URL or by target file name + folder. A mirror link that produces the same
 * file name in the same folder therefore collides by path.
 */
export function findDuplicateJob(
  jobs: DownloadJob[],
  target: { url?: string; dir: string; filename: string },
): DuplicateMatch | null {
  const urlKey = target.url ? normalizeUrlKey(target.url) : '';
  const dirKey = normalizePathKey(target.dir);
  const nameKey = String(target.filename ?? '').toLowerCase();
  const pathKey = `${dirKey}/${nameKey}`;
  if (!urlKey && !nameKey) return null;

  const byUrl = (job: DownloadJob): boolean => urlKey !== '' && normalizeUrlKey(job.url) === urlKey;
  const byPath = (job: DownloadJob): boolean => {
    if (normalizePathKey(job.savePath) === pathKey) return true;
    if (normalizePathKey(job.dir) !== dirKey) return false;
    return String(job.filename ?? '').toLowerCase() === nameKey;
  };

  let active: DownloadJob | undefined;
  let completed: DownloadJob | undefined;
  let recorded: DownloadJob | undefined;
  let urlMatched = false;

  for (const job of jobs) {
    const urlHit = byUrl(job);
    const pathHit = !urlHit && byPath(job);
    if (!urlHit && !pathHit) continue;
    if (urlHit) urlMatched = true;
    if (isLiveStatus(job.status)) {
      if (!active) active = job;
    } else if (job.status === 'completed') {
      if (!completed) completed = job;
    } else if (!recorded) {
      recorded = job;
    }
  }

  if (!active && !completed && !recorded) return null;
  return { active, completed, recorded, match: urlMatched ? 'url' : 'path' };
}

/**
 * The remembered duplicate rule, or `'ask'` when the dialog must be shown.
 * `prompt` is the default so the user is asked unless they opted out.
 */
export function resolveDuplicateRule(rule: DuplicateRule | undefined): DuplicateChoice | 'ask' {
  if (rule === 'rename' || rule === 'overwrite' || rule === 'open') return rule;
  return 'ask';
}

/** The rule a download engine can apply itself. Opening a file is UI-only. */
export type DuplicateAction = 'rename' | 'overwrite';

/** What the user did with "ملف مكرر": pick an option or dismiss it. */
export type DuplicateAnswer = DuplicateChoice | 'cancel';

export interface DuplicateTarget {
  dir: string;
  filename: string;
  savePath: string;
  /** File to open for `open`, when the match lives outside the current folder. */
  openPath?: string;
  /**
   * An unfinished download of this very file (paused/failed/canceled).
   * "overwrite" resumes it instead of queuing a second job for the same bytes.
   */
  resumeJobId?: string;
}

/**
 * What clicking "موافق"/"إلغاء الأمر" must actually do. Kept pure so every
 * dialog and the remembered-rule shortcut resolve a duplicate identically.
 *  - `rename`   → queue a download at a numbered file name (never the colliding one)
 *  - `overwrite`→ resume the unfinished download of that file, or queue a new
 *                 download at the exact existing path when there is none
 *  - `open`     → open the existing file, queue nothing
 *  - `cancel`   → do nothing at all
 */
export type DuplicatePlan =
  | { kind: 'add'; action: DuplicateAction; dir: string; filename: string }
  | { kind: 'resume'; jobId: string }
  | { kind: 'open'; path: string }
  | { kind: 'none' };

export function planDuplicateAnswer(answer: DuplicateAnswer, target: DuplicateTarget): DuplicatePlan {
  // The matching copy is already partly on disk: carry on with the same job
  // rather than starting the file over under the same name.
  if (answer === 'overwrite' && target.resumeJobId) return { kind: 'resume', jobId: target.resumeJobId };
  if (answer === 'rename' || answer === 'overwrite') {
    return { kind: 'add', action: answer, dir: target.dir, filename: target.filename };
  }
  if (answer === 'open') return { kind: 'open', path: target.openPath || target.savePath };
  return { kind: 'none' };
}
