import { useEffect, useState } from 'react';

import { api, closeWindow, subscribe } from './api';
import type { DownloadJob, EngineSnapshot } from './api';
import { useDialogWindowFit } from './dialogFit';
import { RefreshAddressDialog } from './dialogs/RefreshAddressDialog';
import { BrandIcon } from './components/BrandIcon';
import { setLanguage, t, type Lang } from './i18n';

/**
 * Content of the standalone "تحديث عنوان التحميل" window
 * (`?view=refresh&job=<id>`). Its own BrowserWindow carries a taskbar button,
 * minimize/close buttons and a one-shot raise, and it never opens the main
 * window or a dimmed modal over it.
 */
export function RefreshApp({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<DownloadJob | null>(null);
  const [error, setError] = useState('');
  const [lang, setLang] = useState<Lang>('ar');

  useDialogWindowFit();

  useEffect(() => {
    let alive = true;
    const applyState = (snapshot: EngineSnapshot) => {
      if (!alive) return;
      const next: Lang = snapshot.settings.language === 'en' ? 'en' : 'ar';
      setLanguage(next);
      setLang(next);
    };
    api
      .state()
      .then(applyState)
      .catch(() => undefined);
    const unsubscribe = subscribe({
      onSnapshot: applyState,
      onCompleted: () => undefined,
      onConnection: () => undefined,
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .jobInfo(jobId)
        .then((next) => {
          if (!alive) return;
          setJob(next);
          setError('');
        })
        .catch((issue: unknown) => {
          if (!alive) return;
          setError(issue instanceof Error ? issue.message : String(issue));
        });
    void load();
    const timer = setInterval(() => void load(), 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [jobId]);

  useEffect(() => {
    document.title = `${t('refresh.title')} — مبدع | Mobdi`;
  }, [lang]);

  if (!job) {
    return (
      <div className="app dialog-app dialog-refresh-app">
        {error ? (
          <div className="popup dialog-fileinfo dialog-refresh" role="dialog" aria-label={t('refresh.title')}>
            <div className="popup-head">
              <span className="head-ico">
                <BrandIcon />
              </span>
              <span className="popup-title">{t('refresh.title')}</span>
            </div>
            <div className="popup-body">
              <div className="error-line" style={{ paddingInlineStart: 0 }}>
                {error}
              </div>
            </div>
            <div className="popup-foot">
              <span className="spacer" />
              <button type="button" className="btn" onClick={closeWindow}>
                {t('refresh.cancel')}
              </button>
            </div>
          </div>
        ) : (
          <div className="boot">
            <span className="ring" />
            {t('common.loading')}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="app dialog-app dialog-refresh-app">
      <RefreshAddressDialog job={job} onClose={closeWindow} />
    </div>
  );
}
