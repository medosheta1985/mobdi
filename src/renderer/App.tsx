import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getCategory } from '../core/categories';
import { planDuplicateAnswer, resolveDuplicateRule } from '../core/duplicates';
import { planCompletion } from '../core/lifecycle';
import { MAIN_QUEUE, SYNC_QUEUE, builtinQueueKey, normalizeQueueName, queueFromSelection, queueSelectionId } from '../core/queues';
import {
  api,
  appVersion as fetchAppVersion,
  bridgeOrigin,
  isDesktop,
  openAuxWindow,
  openFileInfoWindow,
  openPlaylistWindow,
  openRefreshWindow,
  openTorrentWindow,
  openProgressWindow,
  quitApp,
  rememberDuplicateRule,
  subscribe,
  surfaceWindow,
} from './api';
import type { DownloadJob, DuplicateCheck, EngineSnapshot, JobInit } from './api';
import { MenuBar, type ColumnVisibility } from './components/MenuBar';
import { ContextMenu } from './components/ContextMenu';
import { DownloadList } from './components/DownloadList';
import { SearchIcon } from './components/Icons';
import { Sidebar } from './components/Sidebar';
import { StatusBar } from './components/StatusBar';
import { TitleBar } from './components/TitleBar';
import { Toolbar } from './components/Toolbar';
import { BatchDialog } from './dialogs/BatchDialog';
import { CompleteDialog } from './dialogs/CompleteDialog';
import { DuplicateDialog } from './dialogs/DuplicateDialog';
import { FileInfoDialog } from './dialogs/FileInfoDialog';
import { InfoDialog, type InfoKind } from './dialogs/InfoDialog';
import { GrabberDialog } from './dialogs/GrabberDialog';
import { OptionsDialog } from './dialogs/OptionsDialog';
import { ProgressWindow } from './dialogs/ProgressWindow';
import { PropertiesDialog } from './dialogs/PropertiesDialog';
import { QueueAssignDialog } from './dialogs/QueueAssignDialog';
import { QueueManager } from './dialogs/QueueManager';
import { QueueNameDialog } from './dialogs/QueueNameDialog';
import { setLanguage, t, type Lang } from './i18n';

interface FileInfoRequest {
  mode: 'new' | 'refresh';
  url: string;
  jobId?: string;
}

interface Toast {
  id: number;
  text: string;
}

const CATEGORY_KEYS = new Set(['all', 'unfinished', 'finished', 'grabber', 'queue:main', 'queue:sync']);

function urlKey(value: string): string {
  const clean = value.trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return clean;
  }
}

function applyCategory(job: DownloadJob, category: string): boolean {
  if (category === 'all') return true;
  const queue = queueFromSelection(category);
  if (queue !== null) return job.queue === queue && job.status !== 'completed';
  if (category === 'unfinished') return job.status !== 'completed';
  if (category === 'finished') return job.status === 'completed';
  if (category === 'grabber') return false;
  return job.category === category;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [online, setOnline] = useState(true);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [fileInfo, setFileInfo] = useState<FileInfoRequest | null>(null);
  const [duplicate, setDuplicate] = useState<DuplicateCheck | null>(null);
  const duplicateRuleRef = useRef<'rename' | 'overwrite' | 'prompt' | 'open'>('prompt');
  const [progressId, setProgressId] = useState<string | null>(null);
  const [propsId, setPropsId] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [queueRequest, setQueueRequest] = useState<DownloadJob | null>(null);
  const [schedulerOpen, setSchedulerOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [grabberOpen, setGrabberOpen] = useState(false);
  const [infoKind, setInfoKind] = useState<InfoKind | null>(null);
  const [completeJob, setCompleteJob] = useState<DownloadJob | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; job: DownloadJob } | null>(null);
  const [queuePromptOpen, setQueuePromptOpen] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [language, setLanguageState] = useState<Lang>('en');
  const [columns, setColumns] = useState<ColumnVisibility>({
    size: true,
    status: true,
    progress: true,
    speed: true,
  });
  const [customCategories, setCustomCategories] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('mobdi.categories');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });

  const [customQueues, setCustomQueues] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('mobdi.queues');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });

  const showCompleteRef = useRef(true);
  const soundPrev = useRef<Map<string, string>>(new Map());
  const toastId = useRef(0);
  const openFileInfoRef = useRef<(request: FileInfoRequest) => void>(() => undefined);

  const pushToast = useCallback((text: string) => {
    toastId.current += 1;
    const id = toastId.current;
    setToasts((current) => [...current.slice(-2), { id, text }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const onDesktopOnly = useCallback(() => pushToast(t('toast.onlyDesktop')), [pushToast]);

  useEffect(() => {
    let cancelled = false;
    api
      .state()
      .then((value) => {
        if (!cancelled) setSnapshot(value);
      })
      .catch(() => {
        if (!cancelled) setOnline(false);
      });

    const unsubscribe = subscribe({
      onSnapshot: (value) => {
        setSnapshot(value);
        setOnline(true);
      },
      onCompleted: (job) => {
        if (!job) return;
        setProgressId((current) => (current === job.id ? null : current));
        if (isDesktop) return;
        const plan = planCompletion(job, { showCompleteDialog: showCompleteRef.current });
        if (plan.showComplete) setCompleteJob(job);
      },
      onConnection: setOnline,
    });

    // Safety net: the SSE stream can stall behind a busy main process. Polling
    // the snapshot keeps the toolbar and tables usable even then, instead of
    // leaving every button waiting on an update that never arrives.
    const poll = setInterval(() => {
      api
        .state()
        .then((value) => {
          if (cancelled) return;
          setSnapshot(value);
          setOnline(true);
        })
        .catch(() => {
          if (!cancelled) setOnline(false);
        });
    }, 8000);

    return () => {
      cancelled = true;
      clearInterval(poll);
      unsubscribe();
    };
  }, []);

  const settingsLanguage = snapshot?.settings.language;
  const showComplete = snapshot?.settings.showCompleteDialog;

  useEffect(() => {
    if (typeof showComplete === 'boolean') showCompleteRef.current = showComplete;
  }, [showComplete]);

  useEffect(() => {
    void fetchAppVersion().then((version) => {
      if (version) setAppVersion(version);
    });
  }, []);

  useEffect(() => {
    const names = snapshot?.queues?.map((queue) => queue.name) ?? [];
    if (names.length === 0) return;
    setCustomQueues((current) => {
      const next = Array.from(new Set([...current, ...names]));
      if (next.length === current.length) return current;
      try {
        localStorage.setItem('mobdi.queues', JSON.stringify(next));
      } catch {
        /* storage disabled */
      }
      return next;
    });
  }, [snapshot?.queues]);

  useEffect(() => {
    const sounds = snapshot?.options?.sounds;
    if (!sounds || !sounds.enabled || !snapshot) return;
    const previous = soundPrev.current;
    let started = false;
    let completed = false;
    let failed = false;
    for (const job of snapshot.jobs) {
      const before = previous.get(job.id);
      if (before !== job.status) {
        if (job.status === 'downloading' && before !== 'downloading') started = true;
        if (job.status === 'completed') completed = true;
        if (job.status === 'failed') failed = true;
      }
      previous.set(job.id, job.status);
    }
    const play = (path: string) => {
      if (!path.trim()) return;
      const src = /^[a-z]+:/i.test(path) ? path : `file:///${path.replace(/\\/g, '/')}`;
      const audio = new Audio(src);
      audio.volume = 0.65;
      void audio.play().catch(() => undefined);
    };
    if (started) play(sounds.started);
    if (completed) play(sounds.completed);
    if (failed) play(sounds.failed);
  }, [snapshot]);

  useEffect(() => {
    const next = settingsLanguage ?? 'en';
    setLanguage(next);
    setLanguageState(next);
  }, [settingsLanguage]);

  const jobs = useMemo(() => snapshot?.jobs ?? [], [snapshot]);
  const settings = snapshot?.settings;
  const glass = settings?.glass;
  const theme = settings?.theme;

  // Options → «زجاجية الثيم»: 0 flat, 100 the most see-through panels.
  useEffect(() => {
    if (typeof glass !== 'number') return;
    document.documentElement.style.setProperty('--glass-thickness', String(glass));
    try {
      localStorage.setItem('mobdi.glass', String(glass));
    } catch {
      /* storage is optional */
    }
  }, [glass]);

  // Options → «المظهر»: the dark theme or the white glass one.
  useEffect(() => {
    if (theme !== 'dark' && theme !== 'light') return;
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('mobdi.theme', theme);
    } catch {
      /* storage is optional */
    }
  }, [theme]);
  const stats = snapshot?.stats;

  if (snapshot?.options?.downloads?.duplicate) duplicateRuleRef.current = snapshot.options.downloads.duplicate;

  const openFileInfo = useCallback(
    (request: FileInfoRequest) => {
      const key = urlKey(request.url);
      if (request.mode === 'new' && key) {
        if (fileInfo && fileInfo.mode === 'new' && urlKey(fileInfo.url) === key) {
          surfaceWindow();
          pushToast(t('toast.dialogOpen'));
          return;
        }
        const live = jobs.find(
          (job) =>
            (job.status === 'queued' || job.status === 'connecting' || job.status === 'downloading') &&
            urlKey(job.url) === key,
        );
        if (live) {
          if (!openProgressWindow(live.id)) surfaceWindow();
          pushToast(t('toast.alreadyDownloading'));
          return;
        }
      }
      if (request.mode === 'new' && openFileInfoWindow({ url: request.url })) return;
      setFileInfo(request);
    },
    [fileInfo, jobs, pushToast],
  );
  openFileInfoRef.current = openFileInfo;

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return jobs.filter((job) => {
      if (!applyCategory(job, category)) return false;
      if (!needle) return true;
      return (
        job.filename.toLowerCase().includes(needle) ||
        job.url.toLowerCase().includes(needle) ||
        job.description.toLowerCase().includes(needle)
      );
    });
  }, [jobs, category, query]);

  const selectedJobs = useMemo(() => jobs.filter((job) => selected.includes(job.id)), [jobs, selected]);

  useEffect(() => {
    const off = window.mobdi?.onDuplicate?.((conflict) => {
      surfaceWindow();
      const rule = resolveDuplicateRule(duplicateRuleRef.current);
      if (rule === 'ask') {
        setDuplicate(conflict);
        return;
      }
      const plan = planDuplicateAnswer(rule, conflict);
      if (plan.kind === 'open') {
        void api.reveal(plan.path, 'open').catch(() => onDesktopOnly());
        return;
      }
      if (plan.kind === 'resume') {
        void api
          .job(plan.jobId, 'resume')
          .then(() => pushToast(t('toast.resumed')))
          .catch(() => undefined);
        return;
      }
      if (plan.kind !== 'add') return;
      void api
        .add({
          url: conflict.url,
          dir: plan.dir,
          filename: plan.filename,
          startNow: true,
          allowDuplicate: true,
          duplicateAction: plan.action,
        })
        .then(() => pushToast(t('toast.added')))
        .catch(() => undefined);
    });
    return off;
  }, [onDesktopOnly, pushToast]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      const command = event.ctrlKey || event.metaKey;

      if (command && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        openFileInfoRef.current({ mode: 'new', url: '' });
        return;
      }
      if (event.key === 'F3') {
        event.preventDefault();
        openFileInfoRef.current({ mode: 'new', url: '' });
        return;
      }
      if (event.key === 'Escape') {
        setCtx(null);
        return;
      }
      if (typing) return;
      if (command && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        setSelected(filtered.map((job) => job.id));
        return;
      }
      if (event.key === 'Delete' && selected.length > 0) {
        event.preventDefault();
        const ids = selected;
        void (async () => {
          for (const id of ids) await api.job(id, 'remove').catch(() => undefined);
          setSelected([]);
        })();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [filtered, selected]);

  const addCategory = (name: string) => {
    setCustomCategories((current) => {
      const next = Array.from(new Set([...current, name]));
      try {
        localStorage.setItem('mobdi.categories', JSON.stringify(next));
      } catch {
        /* storage disabled */
      }
      return next;
    });
  };

  const addQueue = async (name: string) => {
    const clean = normalizeQueueName(name);
    if (!clean) return;
    // Register it in the engine first: localStorage alone never reached the
    // queue list, which is why the "+" button appeared to do nothing.
    await safe(() => api.setQueueConfig(clean, {}));
    setCustomQueues((current) => {
      const next = Array.from(new Set([...current, clean]));
      try {
        localStorage.setItem('mobdi.queues', JSON.stringify(next));
      } catch {
        /* storage disabled */
      }
      return next;
    });
    pushToast(`${t('toast.queueAdded')}: ${clean}`);
  };

  const promptNewQueue = () => setQueuePromptOpen(true);

  /** Deletes the custom queue selected in the sidebar; its files move to Main. */
  const deleteSelectedQueue = async () => {
    const name = queueFromSelection(category);
    if (!name || name === MAIN_QUEUE || name === SYNC_QUEUE) return;
    if (!customQueues.includes(name)) return;
    if (!window.confirm(t('sidebar.deleteQueueConfirm').replace('{name}', name))) return;
    await safe(() => api.removeQueue(name));
    setCustomQueues((current) => {
      const next = current.filter((item) => item !== name);
      try {
        localStorage.setItem('mobdi.queues', JSON.stringify(next));
      } catch {
        /* storage disabled */
      }
      return next;
    });
    if (category === queueSelectionId(name)) setCategory('all');
    pushToast(t('toast.queueDeleted'));
  };

  const safe = async (task: () => Promise<unknown>) => {
    try {
      return await task();
    } catch (error) {
      pushToast(error instanceof Error ? error.message : String(error));
      return null;
    }
  };

  const openJob = (job: DownloadJob) => {
    void safe(async () => {
      try {
        await api.job(job.id, 'open');
      } catch {
        onDesktopOnly();
      }
    });
  };

  const openFolder = (job: DownloadJob) => {
    void safe(async () => {
      try {
        await api.job(job.id, 'folder');
      } catch {
        onDesktopOnly();
      }
    });
  };

  const removeJobs = async (ids: string[]) => {
    for (const id of ids) await safe(() => api.job(id, 'remove'));
    setSelected((current) => current.filter((id) => !ids.includes(id)));
    pushToast(t('toast.removed'));
  };

  const handleAction = async (action: string) => {
    if (action.startsWith('col:')) {
      const key = action.slice(4) as keyof ColumnVisibility;
      setColumns((current) => ({ ...current, [key]: !current[key] }));
      return;
    }
    if (action.startsWith('lang:')) {
      await safe(() => api.updateSettings({ language: action.slice(5) as Lang }));
      return;
    }
    if (action === 'toggle:sidebar') {
      setSidebarOpen((value) => !value);
      return;
    }
    if (action === 'toggle:theme') {
      await safe(() => api.updateSettings({ theme: theme === 'dark' ? 'light' : 'dark' }));
      return;
    }

    switch (action) {
      case 'addUrl':
      case 'newDownload':
        openFileInfo({ mode: 'new', url: '' });
        return;
      case 'start':
        if (selectedJobs.length === 0) {
          pushToast(t('toast.selectFirst'));
          return;
        }
        for (const job of selectedJobs) await safe(() => api.job(job.id, 'start'));
        return;
      case 'stop':
        if (selectedJobs.length === 0) {
          pushToast(t('toast.selectFirst'));
          return;
        }
        for (const job of selectedJobs) await safe(() => api.job(job.id, 'pause'));
        return;
      case 'stopAll':
        await safe(() => api.bulk('stopAll'));
        return;
      case 'remove':
        if (selectedJobs.length === 0) {
          pushToast(t('toast.selectFirst'));
          return;
        }
        await removeJobs(selectedJobs.map((job) => job.id));
        return;
      case 'removeCompleted':
        await safe(() => api.bulk('removeCompleted'));
        return;
      case 'refresh':
        if (selectedJobs.length === 0) {
          pushToast(t('toast.selectFirst'));
          return;
        }
        // Its own standalone window: the main window is neither shown nor dimmed.
        if (openRefreshWindow(selectedJobs[0].id)) return;
        setFileInfo({ mode: 'refresh', url: selectedJobs[0].url, jobId: selectedJobs[0].id });
        return;
      case 'properties':
        if (selectedJobs.length === 0) {
          pushToast(t('toast.selectFirst'));
          return;
        }
        setPropsId(selectedJobs[0].id);
        return;
      case 'openFolder':
        if (selectedJobs.length === 0) {
          pushToast(t('toast.selectFirst'));
          return;
        }
        openFolder(selectedJobs[0]);
        return;
      case 'queue':
        await safe(() => api.setQueue(!(stats?.queueRunning ?? false)));
        return;
      case 'options':
        if (!openAuxWindow('options')) setOptionsOpen(true);
        return;
      case 'scheduler':
      case 'queueManager':
        if (!openAuxWindow('queues')) setSchedulerOpen(true);
        return;
      case 'addBatch':
        setBatchOpen(true);
        return;
      case 'grabber':
        setGrabberOpen(true);
        return;
      case 'playlist':
        if (!openPlaylistWindow()) pushToast(t('toast.video'));
        return;
      case 'torrents':
        if (!openTorrentWindow()) pushToast(t('toast.torrents'));
        return;
      case 'help':
        setInfoKind('help');
        return;
      case 'about':
        setInfoKind('about');
        return;
      case 'checkUpdates':
        void window.mobdi?.checkUpdates?.();
        return;
      case 'register':
      case 'regStatus':
        setInfoKind('registration');
        return;
      case 'exit':
        quitApp();
        return;
      default:
        return;
    }
  };

  const handleAdd = async (init: JobInit) => {
    await api.add(init);
    pushToast(t('toast.added'));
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

  const handleRefresh = async (url: string) => {
    if (!fileInfo?.jobId) return;
    await api.job(fileInfo.jobId, 'refresh', { url });
  };

  const contextAction = async (action: string) => {
    const job = ctx?.job;
    if (!job) return;
    switch (action) {
      case 'open':
        openJob(job);
        return;
      case 'openWith':
        void safe(async () => {
          try {
            await api.job(job.id, 'openWith');
          } catch {
            onDesktopOnly();
          }
        });
        return;
      case 'openFolder':
        openFolder(job);
        return;
      case 'relocate': {
        const picked = await api.pick('file', job.savePath).catch(() => null);
        if (!picked || picked.unsupported || !picked.path) return;
        await safe(() => api.job(job.id, 'location', { path: picked.path }));
        pushToast(t('toast.relocated'));
        return;
      }
      case 'resume':
        await safe(() => api.job(job.id, 'start'));
        return;
      case 'stop':
        await safe(() => api.job(job.id, 'pause'));
        return;
      case 'restart':
        await safe(() => api.job(job.id, 'restart'));
        return;
      case 'refresh':
        if (openRefreshWindow(job.id)) return;
        setFileInfo({ mode: 'refresh', url: job.url, jobId: job.id });
        return;
      case 'remove':
        await removeJobs([job.id]);
        return;
      case 'properties':
        setPropsId(job.id);
        return;
      case 'moveQueue':
        setQueueRequest(job);
        return;
      case 'moveQueueNew':
        setQueueRequest(job);
        return;
      case 'unqueue':
        await safe(() => api.job(job.id, 'unqueue'));
        pushToast(t('toast.unqueued'));
        return;
      case 'dbl:open':
        await safe(() => api.updateSettings({ doubleClickAction: 'open' }));
        pushToast(t('toast.dblOpen'));
        return;
      case 'dbl:properties':
        await safe(() => api.updateSettings({ doubleClickAction: 'properties' }));
        pushToast(t('toast.dblProperties'));
        return;
      default:
        if (action.startsWith('queue:')) {
          const queue = action.slice('queue:'.length);
          await safe(() => api.job(job.id, 'options', { queue }));
          pushToast(t('toast.queueMoved'));
        }
        return;
    }
  };

  const progressJob = jobs.find((job) => job.id === progressId) ?? null;
  const propertiesJob = jobs.find((job) => job.id === propsId) ?? null;
  const queueScope = queueFromSelection(category);
  const canDeleteQueue = Boolean(
    queueScope && queueScope !== MAIN_QUEUE && queueScope !== SYNC_QUEUE && customQueues.includes(queueScope),
  );
  const scopeLabel =
    queueScope !== null
      ? builtinQueueKey(queueScope)
        ? t(builtinQueueKey(queueScope) as string)
        : queueScope
      : CATEGORY_KEYS.has(category)
        ? category === 'all'
          ? t('search.scope')
          : category === 'grabber'
            ? t('sidebar.grabber')
            : t(`sidebar.${category}`)
        : customCategories.includes(category)
          ? category
          : t(`category.${getCategory(category).id}`);

  if (!snapshot || !settings || !stats) {
    return (
      <div className="app">
        <TitleBar />
        <div className="boot">
          <span className="ring" />
          {online ? t('common.loading') : t('toast.bridgeOffline')}
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <TitleBar />
      <MenuBar
        language={language}
        columns={columns}
        sidebarOpen={sidebarOpen}
        onAction={(action) => void handleAction(action)}
      />
      <Toolbar queueRunning={stats.queueRunning} onAction={(action) => void handleAction(action)} />

      <div className="workspace">
        {sidebarOpen ? (
          <Sidebar
            jobs={jobs}
            active={category}
            custom={customCategories}
            queues={customQueues}
            canDeleteQueue={canDeleteQueue}
            onSelect={(id) => {
              if (id === 'grabber') {
                setGrabberOpen(true);
                return;
              }
              setCategory(id);
            }}
            onAddQueue={promptNewQueue}
            onDeleteQueue={() => void deleteSelectedQueue()}
          />
        ) : null}
        <div className="content">
          <div className="searchbar">
            <span className="search-label">{t('search.find')}</span>
            <div className="search-field">
              <span className="search-ico">
                <SearchIcon size={14} />
              </span>
              <input
                value={query}
                placeholder={t('search.placeholder')}
                aria-label={t('search.placeholder')}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <button type="button" className="btn-clear" onClick={() => setQuery('')}>
              {t('search.clear')}
            </button>
            <span className="search-scope">{scopeLabel}</span>
          </div>
          <DownloadList
            jobs={filtered}
            selected={selected}
            columns={columns}
            onSelect={(id, additive) =>
              setSelected((current) => {
                if (!additive) return current.length === 1 && current[0] === id ? [] : [id];
                return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
              })
            }
            onSelectMany={(ids) => setSelected(ids)}
            onOpen={(job) => {
              if (settings.doubleClickAction === 'properties' || job.status !== 'completed') {
                setPropsId(job.id);
                return;
              }
              openJob(job);
            }}
            onContext={(job, x, y) => setCtx({ job, x, y })}
          />
        </div>
      </div>

      <StatusBar
        stats={stats}
        settings={settings}
        online={online}
        onToggleLimit={() =>
          void safe(() =>
            api.updateSettings({
              limitEnabled: !settings.limitEnabled,
              limitKbps: settings.limitKbps || 512,
            }),
          )
        }
        onLimitChange={(kbps) =>
          void safe(() => api.updateSettings({ limitKbps: kbps, limitEnabled: kbps > 0 ? true : settings.limitEnabled }))
        }
      />

      {fileInfo ? (
        <FileInfoDialog
          mode={fileInfo.mode}
          initialUrl={fileInfo.url}
          defaultDir={settings.lastDir}
          categoryDirs={snapshot.options.saveTo.categoryDirs}
          duplicateRule={snapshot.options.downloads.duplicate}
          customCategories={customCategories}
          queues={customQueues}
          onAddQueue={addQueue}
          onClose={() => setFileInfo(null)}
          onAdd={handleAdd}
          onRemember={handleRemember}
          onRefresh={handleRefresh}
          onAddCategory={addCategory}
          onDesktopOnly={onDesktopOnly}
          onViewJob={(jobId) => {
            if (!openProgressWindow(jobId)) surfaceWindow();
          }}
        />
      ) : null}

      {duplicate ? (
        <div className="overlay">
        <DuplicateDialog
          conflict={duplicate}
          remembered={resolveDuplicateRule(snapshot.options.downloads.duplicate)}
          onCancel={() => setDuplicate(null)}
          onResolve={(choice, remember) => {
            const pending = duplicate;
            setDuplicate(null);
            if (!pending) return;
            if (remember) void rememberDuplicateRule(choice).catch(() => undefined);
            const plan = planDuplicateAnswer(choice, pending);
            if (plan.kind === 'open') {
              void api.reveal(plan.path, 'open').catch(() => onDesktopOnly());
              return;
            }
            if (plan.kind === 'resume') {
              void safe(async () => {
                await api.job(plan.jobId, 'resume');
                pushToast(t('toast.resumed'));
              });
              return;
            }
            if (plan.kind !== 'add') return;
            void safe(async () => {
              await api.add({
                url: pending.url,
                dir: plan.dir,
                filename: plan.filename,
                startNow: true,
                allowDuplicate: true,
                duplicateAction: plan.action,
              });
              pushToast(t('toast.added'));
            });
          }}
        />
        </div>
      ) : null}

      {progressJob ? <ProgressWindow job={progressJob} onClose={() => setProgressId(null)} /> : null}

      {propertiesJob ? <PropertiesDialog job={propertiesJob} onClose={() => setPropsId(null)} /> : null}

      {completeJob ? (
        <CompleteDialog job={completeJob} onClose={() => setCompleteJob(null)} onDesktopOnly={onDesktopOnly} />
      ) : null}

      {optionsOpen ? (
        <OptionsDialog
          options={snapshot.options}
          settings={settings}
          onClose={() => setOptionsOpen(false)}
          onSaved={() => pushToast(t('toast.settingsSaved'))}
          onDesktopOnly={onDesktopOnly}
        />
      ) : null}

      {schedulerOpen ? (
        <QueueManager snapshot={snapshot} onClose={() => setSchedulerOpen(false)} onNotice={pushToast} />
      ) : null}

      {batchOpen ? (
        <BatchDialog
          queues={customQueues}
          onClose={() => setBatchOpen(false)}
          onNotice={pushToast}
        />
      ) : null}

      {grabberOpen ? (
        <GrabberDialog
          queues={customQueues}
          onClose={() => setGrabberOpen(false)}
          onNotice={pushToast}
        />
      ) : null}

      {queueRequest ? (
        <QueueAssignDialog
          job={queueRequest}
          queues={customQueues}
          onAddQueue={addQueue}
          onClose={() => setQueueRequest(null)}
          onNotice={pushToast}
        />
      ) : null}

      {queuePromptOpen ? (
        <QueueNameDialog
          title={t('sidebar.addQueue')}
          onSubmit={(name) => {
            setQueuePromptOpen(false);
            void addQueue(name);
          }}
          onClose={() => setQueuePromptOpen(false)}
        />
      ) : null}

      {infoKind ? (
        <InfoDialog
          kind={infoKind}
          version={appVersion || '1.0.0'}
          bridge={bridgeOrigin.replace(/^https?:\/\//, '')}
          onClose={() => setInfoKind(null)}
        />
      ) : null}

      {ctx ? (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          job={ctx.job}
          queues={snapshot.queues.map((queue) => queue.name)}
          doubleClickAction={settings.doubleClickAction}
          onAction={(action) => void contextAction(action)}
          onClose={() => setCtx(null)}
        />
      ) : null}

      <div className="toasts">
        {toasts.map((toast) => (
          <div className="toast" key={toast.id}>
            {toast.text}
          </div>
        ))}
      </div>
    </div>
  );
}
