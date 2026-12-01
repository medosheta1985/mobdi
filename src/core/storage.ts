import fsp from 'node:fs/promises';
import path from 'node:path';
import type { DownloadJob, Options, QueueConfig, SchedulerTask, Settings } from './types';

export interface PersistedState {
  version: number;
  settings: Settings;
  jobs: DownloadJob[];
  scheduler?: SchedulerTask[];
  options?: Options;
  queues?: QueueConfig[];
}

export const STATE_VERSION = 1;

/** Debounced, crash-safe JSON persistence: write temp file, then rename. */
export class StateStore {
  private timer: NodeJS.Timeout | null = null;
  private pending: PersistedState | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  get path(): string {
    return this.file;
  }

  async load(): Promise<PersistedState | null> {
    try {
      const raw = await fsp.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as PersistedState;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.jobs)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  schedule(state: PersistedState, delay = 1500): void {
    this.pending = state;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    if (!this.pending) {
      await this.writing;
      return;
    }
    const state = this.pending;
    this.pending = null;
    this.writing = this.writing
      .then(async () => {
        await fsp.mkdir(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.${process.pid}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
        await fsp.rename(tmp, this.file);
      })
      .catch(() => {
        /* keep the engine alive if the disk is busy */
      });
    await this.writing;
  }

  async close(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.flush();
  }
}
