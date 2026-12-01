import { useEffect, useState } from 'react';

import { api, closeWindow, subscribe } from './api';
import type { EngineSnapshot } from './api';
import { OptionsDialog } from './dialogs/OptionsDialog';
import { QueueManager } from './dialogs/QueueManager';
import { setLanguage, t, type Lang } from './i18n';

/** Standalone window content for `?view=options` and `?view=queues`. */
export function AuxApp({ view }: { view: 'options' | 'queues' }) {
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let alive = true;
    const apply = (value: EngineSnapshot) => {
      if (!alive) return;
      setLanguage(value.settings.language as Lang);
      setSnapshot(value);
    };
    const load = () => {
      api
        .state()
        .then(apply)
        .catch(() => undefined);
    };
    load();
    const poll = setInterval(load, 4000);
    const unsubscribe = subscribe({ onSnapshot: apply, onCompleted: () => undefined, onConnection: () => undefined });
    return () => {
      alive = false;
      clearInterval(poll);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    document.title = view === 'options' ? t('options.title') : t('qman.title');
  }, [view, snapshot?.settings.language]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  if (!snapshot) {
    return (
      <div className="app aux-app">
        <div className="boot">
          <span className="ring" />
          {t('common.loading')}
        </div>
      </div>
    );
  }

  return (
    <div className={`app aux-app aux-${view}`}>
      {view === 'options' ? (
        <OptionsDialog
          options={snapshot.options}
          settings={snapshot.settings}
          standalone
          onClose={closeWindow}
          onSaved={() => setNotice(t('opt.saved'))}
          onDesktopOnly={() => setNotice(t('toast.onlyDesktop'))}
        />
      ) : (
        <QueueManager snapshot={snapshot} standalone onClose={closeWindow} onNotice={setNotice} />
      )}
      {notice ? <div className="aux-toast">{notice}</div> : null}
    </div>
  );
}
