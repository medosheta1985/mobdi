import { useEffect, useState } from 'react';

import { normalizeQueueName } from '../core/queues';
import { api, closeWindow, openProgressWindow, subscribe } from './api';
import type { EngineSnapshot, JobInit } from './api';
import { useDialogWindowFit } from './dialogFit';
import { FileInfoDialog } from './dialogs/FileInfoDialog';
import { setLanguage, t, type Lang } from './i18n';

function storedList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

function storeList(key: string, values: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(values));
  } catch {
    /* storage disabled */
  }
}

/**
 * Content of the standalone "معلومات ملف التحميل" window
 * (`?view=fileinfo&url=<link>`). The desktop host gives it its own BrowserWindow
 * with a taskbar button, so it is never dimmed or swallowed by the main window.
 */
export function FileInfoApp({
  url,
  filename,
  audioUrl,
  format,
  quality,
}: {
  url: string;
  filename: string;
  /** Separate audio URL of a video-only rendition (YouTube adaptive). */
  audioUrl?: string;
  format?: 'mp4' | 'mkv';
  /** Quality picked in the extension's menu. */
  quality?: string;
}) {
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [notice, setNotice] = useState('');
  const [customCategories, setCustomCategories] = useState<string[]>(() => storedList('mobdi.categories'));
  const [customQueues, setCustomQueues] = useState<string[]>(() => storedList('mobdi.queues'));

  useDialogWindowFit();

  useEffect(() => {
    let alive = true;
    const apply = (value: EngineSnapshot) => {
      if (!alive) return;
      setLanguage(value.settings.language as Lang);
      setSnapshot(value);
    };
    api
      .state()
      .then(apply)
      .catch(() => undefined);
    const unsubscribe = subscribe({ onSnapshot: apply, onCompleted: () => undefined, onConnection: () => undefined });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    document.title = `${t('fileInfo.title')} — مبدع | Mobdi`;
  }, [snapshot?.settings.language]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  if (!snapshot) {
    return (
      <div className="app dialog-app">
        <div className="boot">
          <span className="ring" />
          {t('common.loading')}
        </div>
      </div>
    );
  }

  const addCategory = (name: string) => {
    setCustomCategories((current) => {
      const next = Array.from(new Set([...current, name]));
      storeList('mobdi.categories', next);
      return next;
    });
  };

  const addQueue = (name: string) => {
    const clean = normalizeQueueName(name);
    if (!clean) return;
    setCustomQueues((current) => {
      const next = Array.from(new Set([...current, clean]));
      storeList('mobdi.queues', next);
      return next;
    });
  };

  const handleAdd = async (init: JobInit) => {
    await api.add(init);
  };

  const handleRemember = async (category: string, dir: string) => {
    await api.updateSettings({ rememberPath: true, lastDir: dir });
    const options = await api.options();
    await api.updateOptions({
      saveTo: {
        ...options.saveTo,
        categoryDirs: { ...options.saveTo.categoryDirs, [category]: dir },
      },
    });
  };

  return (
    <div className="app dialog-app">
      <FileInfoDialog
        mode="new"
        initialUrl={url}
        initialFilename={filename}
        initialAudioUrl={audioUrl}
        initialFormat={format}
        initialQuality={quality}
        defaultDir={snapshot.settings.lastDir}
        categoryDirs={snapshot.options.saveTo.categoryDirs}
        duplicateRule={snapshot.options.downloads.duplicate}
        customCategories={customCategories}
        queues={customQueues}
        onAddQueue={addQueue}
        onClose={closeWindow}
        onAdd={handleAdd}
        onRemember={handleRemember}
        onRefresh={async () => undefined}
        onAddCategory={addCategory}
        onDesktopOnly={() => setNotice(t('toast.onlyDesktop'))}
        onViewJob={(jobId) => {
          openProgressWindow(jobId);
          closeWindow();
        }}
      />
      {notice ? <div className="aux-toast">{notice}</div> : null}
    </div>
  );
}
