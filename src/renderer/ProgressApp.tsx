import { useEffect, useState } from 'react';

import { api, closeWindow, subscribe } from './api';
import type { DownloadJob, EngineSnapshot } from './api';
import { ProgressWindow } from './dialogs/ProgressWindow';
import { setLanguage, t, type Lang } from './i18n';

/**
 * Content of the standalone Download Progress window (`?view=progress&job=<id>`).
 * The desktop host opens it as its own BrowserWindow; in a browser tab the same
 * URL renders the same way, which keeps the window testable without Electron.
 */
export function ProgressApp({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<DownloadJob | null>(null);
  const [gone, setGone] = useState(false);
  const [maxConnections, setMaxConnections] = useState(8);

  useEffect(() => {
    let alive = true;
    const apply = (snapshot: EngineSnapshot) => {
      if (!alive) return;
      setLanguage(snapshot.settings.language as Lang);
      setMaxConnections(snapshot.settings.maxConnections);
      const found = snapshot.jobs.find((item) => item.id === jobId) ?? null;
      setJob(found);
      setGone(!found);
    };

    api
      .state()
      .then(apply)
      .catch(() => {
        if (alive) setGone(true);
      });

    const unsubscribe = subscribe({
      onSnapshot: apply,
      onCompleted: () => undefined,
      onConnection: () => undefined,
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, [jobId]);

  useEffect(() => {
    document.title = job ? `${job.filename} — ${t('progress.statusTab')}` : 'مبدع | Mobdi';
  }, [job]);

  if (gone) {
    return (
      <div className="app progress-app">
        <div className="boot">{t('progress.jobGone')}</div>
      </div>
    );
  }

  if (!job) {
    return (
      <div className="app progress-app">
        <div className="boot">
          <span className="ring" />
          {t('common.loading')}
        </div>
      </div>
    );
  }

  // Closing the download window stops the download with it: the job stays in
  // the list as paused, ready to resume from where it stopped.
  const stopAndClose = () => {
    void api.job(job.id, 'pause').catch(() => undefined);
    closeWindow();
  };

  return (
    <div className="app progress-app">
      <ProgressWindow job={job} maxConnections={maxConnections} onClose={stopAndClose} standalone />
    </div>
  );
}
