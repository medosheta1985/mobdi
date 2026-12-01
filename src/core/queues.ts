import type { DownloadJob, QueueConfig, QueueFinishAction } from './types';

/** Queue constants and helpers shared by the engine and the UI. */

export const MAIN_QUEUE = 'main';
export const SYNC_QUEUE = 'sync';

/** Every action a queue can run once all of its tasks have finished. */
export const QUEUE_FINISH_ACTIONS: QueueFinishAction[] = ['none', 'exit', 'sleep', 'shutdown'];

export function isQueueFinishAction(value: unknown): value is QueueFinishAction {
  return QUEUE_FINISH_ACTIONS.includes(value as QueueFinishAction);
}

export function defaultQueues(): QueueConfig[] {
  return [
    { name: MAIN_QUEUE, limit: 4, enabled: true, autoResume: true, running: true, onFinish: 'none' },
    { name: SYNC_QUEUE, limit: 2, enabled: true, autoResume: true, running: true, onFinish: 'none' },
  ];
}

export function normalizeQueueConfig(input: Partial<QueueConfig> | null | undefined): QueueConfig | null {
  const name = normalizeQueueName(input?.name);
  if (!name) return null;
  const limit = Number(input?.limit);
  return {
    name,
    limit: Number.isFinite(limit) ? Math.max(1, Math.min(10, Math.round(limit))) : 4,
    enabled: input?.enabled !== false,
    autoResume: input?.autoResume !== false,
    running: input?.running !== false,
    onFinish: isQueueFinishAction(input?.onFinish) ? input?.onFinish : 'none',
  };
}

/** All queue configs, filling in newly discovered custom queue names. */
export function normalizeQueues(input: unknown, names: string[]): QueueConfig[] {
  const stored = Array.isArray(input)
    ? input.map((item) => normalizeQueueConfig(item as Partial<QueueConfig>)).filter((item): item is QueueConfig => item !== null)
    : [];
  const map = new Map<string, QueueConfig>();
  for (const queue of defaultQueues()) map.set(queue.name, queue);
  for (const queue of stored) map.set(queue.name, queue);
  for (const name of names) {
    if (!map.has(name)) map.set(name, { name, limit: 4, enabled: true, autoResume: true, running: true, onFinish: 'none' });
  }
  return [...map.values()];
}

export function queueLimit(configs: QueueConfig[], name: string): number {
  return configs.find((queue) => queue.name === name)?.limit ?? 4;
}

export function queueConfig(configs: QueueConfig[], name: string): QueueConfig | undefined {
  return configs.find((queue) => queue.name === name);
}

/** A queue is allowed to start its own items unless it was stopped. */
export function queueRunning(configs: QueueConfig[], name: string): boolean {
  const config = queueConfig(configs, name);
  return config ? config.running : true;
}

/**
 * True when the queue holds nothing left to do: no queued, connecting,
 * downloading or paused item. Failed and cancelled items are history, and a
 * completed file counts as done.
 */
export function queueFinished(jobs: Pick<DownloadJob, 'queue' | 'status'>[], name: string): boolean {
  return !jobs.some(
    (job) =>
      job.queue === name &&
      (job.status === 'queued' || job.status === 'connecting' || job.status === 'downloading' || job.status === 'paused'),
  );
}

/**
 * A completed download is history, not queue work: it stays in the main list and
 * in المكتملة, and leaves its queue's pending list the moment it finishes.
 */
export function queuePending(status: string): boolean {
  return status !== 'completed';
}

/** Items of one queue in their priority order (the engine list is the order). */
export function queueJobs<T extends { queue: string }>(jobs: T[], name: string): T[] {
  return jobs.filter((job) => job.queue === name);
}

/** The queue's working list: unfinished items only. */
export function queuePendingJobs<T extends { queue: string; status: string }>(jobs: T[], name: string): T[] {
  return jobs.filter((job) => job.queue === name && queuePending(job.status));
}

/** Trimmed, single-spaced, capped queue name — or null when unusable. */
export function normalizeQueueName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) return null;
  return name.slice(0, 64);
}

/** i18n key for the built-in queues, null for user created ones. */
export function builtinQueueKey(queue: string): string | null {
  if (queue === MAIN_QUEUE) return 'sidebar.mainQueue';
  if (queue === SYNC_QUEUE) return 'sidebar.syncQueue';
  return null;
}

/** `queue:<name>` is the sidebar selection id for a queue. */
export function queueSelectionId(queue: string): string {
  return `queue:${queue}`;
}

export function queueFromSelection(selection: string): string | null {
  return selection.startsWith('queue:') ? selection.slice('queue:'.length) : null;
}
