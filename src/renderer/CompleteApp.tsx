import { useEffect, useState } from 'react';

import { api, closeWindow, subscribe } from './api';
import type { DownloadJob, EngineSnapshot } from './api';
import { useDialogWindowFit } from './dialogFit';
import { CompleteDialog } from './dialogs/CompleteDialog';
import { setLanguage, t, type Lang } from './i18n';

/**
 * Content of the standalone "تم التحميل" window (`?view=complete&job=<id>`).
 * It is a plain top-level window, so it stays where it is when the browser or
 * the main window is clicked, and the taskbar keeps a button for it.
 */
export function CompleteApp({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<DownloadJob | null>(null);
  const [gone, setGone] = useState(false);

  useDialogWindowFit();

  useEffect(() => {
    let alive = true;
    const apply = (snapshot: EngineSnapshot) => {
      if (!alive) return;
      setLanguage(snapshot.settings.language as Lang);
      const found = snapshot.jobs.find((item) => item.id === jobId) ?? null;
      setJob(found);
      setGone(!found);
    };

    api
      .state()
      .then(apply)
      .catch(() => {
        if (alive) closeWindow();
      });

    const unsubscribe = subscribe({ onSnapshot: apply, onCompleted: () => undefined, onConnection: () => undefined });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [jobId]);

  useEffect(() => {
    document.title = `${t('complete.title')} — مبدع | Mobdi`;
  }, [job?.filename]);

  // The job was removed from the list: this window has nothing left to show.
  useEffect(() => {
    if (gone) closeWindow();
  }, [gone]);

  if (!job) {
    return (
      <div className="app dialog-app">
        <div className="boot">
          <span className="ring" />
          {t('common.loading')}
        </div>
      </div>
    );
  }

  return (
    <div className="app dialog-app">
      <CompleteDialog job={job} onClose={closeWindow} onDesktopOnly={() => undefined} />
    </div>
  );
}
