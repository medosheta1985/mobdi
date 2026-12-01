import type { DownloadJob, Settings } from './types';

/** Buttons the Download Complete dialog offers, in display order. */
export const COMPLETE_DIALOG_ACTIONS = ['open', 'openWith', 'folder', 'close'] as const;

export type CompleteDialogAction = (typeof COMPLETE_DIALOG_ACTIONS)[number];

/** i18n keys for the completion dialog buttons. */
export const COMPLETE_DIALOG_LABELS: Record<CompleteDialogAction, string> = {
  open: 'complete.open',
  openWith: 'complete.openWith',
  folder: 'complete.openFolder',
  close: 'complete.close',
};

export interface CompletionPlan {
  /** The per-download progress window closes itself once the file is assembled. */
  closeProgress: boolean;
  /** Show the "تم التحميل" dialog (respects the user's setting). */
  showComplete: boolean;
  /** The completion sound is played by the renderer when enabled. */
  playSound: boolean;
}

/**
 * What the desktop host does when a download reaches 100%: close its progress
 * window, then show the completion dialog unless the user suppressed it.
 * Failed or paused jobs never plan either step.
 *
 * A download started by its queue runs in the background: it closes its hidden
 * window and is marked completed in the tables, with no "تم التحميل" popup
 * interrupting whatever the user is doing.
 */
export function planCompletion(
  job: Pick<DownloadJob, 'status' | 'error' | 'queueStarted'> | null | undefined,
  settings: Pick<Settings, 'showCompleteDialog'> | null | undefined,
): CompletionPlan {
  const completed = Boolean(job && job.status === 'completed' && !job.error);
  const silent = job?.queueStarted === true;
  return {
    closeProgress: completed,
    showComplete: completed && !silent && settings?.showCompleteDialog !== false,
    playSound: completed,
  };
}

/** True when the download should finish without the "تم التحميل" dialog. */
export function isSilentCompletion(job: Pick<DownloadJob, 'queueStarted'> | null | undefined): boolean {
  return job?.queueStarted === true;
}
