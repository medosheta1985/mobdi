import type { CompletionOptions, SchedulerAction, SchedulerPostActions, SchedulerTask } from './types';

/* ------------------------------------------------------------- completion */

export const COMPLETION_DEFAULTS: CompletionOptions = {
  show: true,
  disconnect: false,
  exit: false,
  shutdown: false,
  sleep: false,
  hibernate: false,
  force: false,
};

export function defaultCompletion(): CompletionOptions {
  return { ...COMPLETION_DEFAULTS };
}

/** Coerce a stored/partial completion record into a complete, typed one. */
export function normalizeCompletion(input?: Partial<CompletionOptions> | null): CompletionOptions {
  const base = defaultCompletion();
  if (!input) return base;
  return {
    show: input.show === undefined ? base.show : Boolean(input.show),
    disconnect: Boolean(input.disconnect),
    exit: Boolean(input.exit),
    shutdown: Boolean(input.shutdown),
    sleep: Boolean(input.sleep),
    hibernate: Boolean(input.hibernate),
    force: Boolean(input.force),
  };
}

/** True when the record asks the host to touch the machine (not just the UI). */
export function hasSystemAction(options: CompletionOptions | undefined): boolean {
  if (!options) return false;
  return Boolean(options.disconnect || options.exit || options.shutdown || options.sleep || options.hibernate);
}

/* -------------------------------------------------------------- scheduler */

export const SCHEDULER_ACTIONS: SchedulerAction[] = ['startAll', 'stopAll', 'startQueue', 'stopQueue'];

export const SCHEDULER_DEFAULTS: SchedulerPostActions = {
  retryFailed: false,
  disconnect: false,
  exit: false,
  shutdown: false,
  sleep: false,
  hibernate: false,
  force: false,
};

export function normalizePost(input?: Partial<SchedulerPostActions> | null): SchedulerPostActions {
  return {
    retryFailed: Boolean(input?.retryFailed),
    disconnect: Boolean(input?.disconnect),
    exit: Boolean(input?.exit),
    shutdown: Boolean(input?.shutdown),
    sleep: Boolean(input?.sleep),
    hibernate: Boolean(input?.hibernate),
    force: Boolean(input?.force),
  };
}

export const SCHEDULER_ACTION_LABELS: Record<SchedulerAction, string> = {
  startAll: 'Start all downloads',
  stopAll: 'Stop all downloads',
  startQueue: 'Start the queue',
  stopQueue: 'Stop the queue',
};

export function normalizeTime(value: string): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Returns null when the time is invalid so callers can reject the task. */
export function normalizeSchedulerTask(input: Partial<SchedulerTask> | null | undefined): SchedulerTask | null {
  if (!input) return null;
  const time = normalizeTime(String(input.time ?? ''));
  if (!time) return null;
  const action: SchedulerAction = SCHEDULER_ACTIONS.includes(input.action as SchedulerAction)
    ? (input.action as SchedulerAction)
    : 'startAll';
  const days = Array.isArray(input.days)
    ? Array.from(new Set(input.days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))).sort()
    : [];
  const recurrence =
    input.recurrence === 'once' || input.recurrence === 'days'
      ? input.recurrence
      : input.recurrence === 'daily'
        ? 'daily'
        : input.date
          ? 'once'
          : days.length > 0
            ? 'days'
            : 'daily';
  const date = typeof input.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : undefined;
  const stopTime = typeof input.stopTime === 'string' ? normalizeTime(input.stopTime) ?? undefined : undefined;
  return {
    id: typeof input.id === 'string' && input.id ? input.id : crypto.randomUUID(),
    time,
    action,
    queue: typeof input.queue === 'string' && input.queue.trim() ? input.queue.trim().slice(0, 64) : undefined,
    date,
    recurrence,
    days: recurrence === 'days' ? days : [],
    stopTime,
    post: normalizePost(input.post),
    enabled: input.enabled !== false,
    lastRun: typeof input.lastRun === 'string' ? input.lastRun : undefined,
    lastStop: typeof input.lastStop === 'string' ? input.lastStop : undefined,
  };
}

/** `YYYY-MM-DD HH:MM` in local time — the unit a task can run once per. */
export function minuteKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

function matchesDay(task: SchedulerTask, now: Date): boolean {
  const dateKey = minuteKey(now).slice(0, 10);
  if (task.recurrence === 'once') return Boolean(task.date) && task.date === dateKey;
  if (task.recurrence === 'days') return task.days.includes(now.getDay());
  return true;
}

/** Tasks that must start for the minute `now` belongs to (at most once each). */
export function dueSchedulerTasks(tasks: SchedulerTask[], now: Date): SchedulerTask[] {
  const key = minuteKey(now);
  const clock = key.slice(-5);
  return tasks.filter((task) => {
    if (!task.enabled) return false;
    if (task.time !== clock) return false;
    if (!matchesDay(task, now)) return false;
    return task.lastRun !== key;
  });
}

/** Tasks whose stop time is this minute (queue stop / post-completion actions). */
export function dueSchedulerStops(tasks: SchedulerTask[], now: Date): SchedulerTask[] {
  const key = minuteKey(now);
  const clock = key.slice(-5);
  return tasks.filter((task) => {
    if (!task.enabled || !task.stopTime) return false;
    if (task.stopTime !== clock) return false;
    if (!matchesDay(task, now)) return false;
    return task.lastStop !== key;
  });
}
