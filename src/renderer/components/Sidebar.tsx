import type { CSSProperties } from 'react';

import { CATEGORIES } from '../../core/categories';
import { MAIN_QUEUE, SYNC_QUEUE, builtinQueueKey, queueSelectionId } from '../../core/queues';
import type { DownloadJob } from '../api';
import { t } from '../i18n';
import {
  ArchiveIcon,
  CheckCircleIcon,
  ChipIcon,
  ClockIcon,
  DocIcon,
  DotIcon,
  FilmIcon,
  FolderIcon,
  MusicIcon,
  PlusIcon,
  SparkIcon,
  TrashIcon,
} from './Icons';

interface SidebarProps {
  jobs: DownloadJob[];
  active: string;
  custom: string[];
  queues: string[];
  canDeleteQueue: boolean;
  onSelect: (id: string) => void;
  onAddQueue: () => void;
  onDeleteQueue: () => void;
}

const CATEGORY_ICONS: Record<string, JSX.Element> = {
  music: <MusicIcon size={15} />,
  video: <FilmIcon size={15} />,
  programs: <ChipIcon size={15} />,
  documents: <DocIcon size={15} />,
  compressed: <ArchiveIcon size={15} />,
  other: <DotIcon size={12} />,
};

function categoryLabel(id: string, custom: string[]): string {
  if (custom.includes(id)) return id;
  const category = CATEGORIES.find((item) => item.id === id);
  return category ? t(`category.${category.id}`) : id;
}

export function Sidebar({
  jobs,
  active,
  custom,
  queues,
  canDeleteQueue,
  onSelect,
  onAddQueue,
  onDeleteQueue,
}: SidebarProps) {
  const unfinished = jobs.filter((job) => job.status !== 'completed').length;
  const finished = jobs.filter((job) => job.status === 'completed').length;
  // Queue badges count work still to do; completed jobs live in «المكتملة».
  const pendingInQueue = (name: string) => jobs.filter((job) => job.queue === name && job.status !== 'completed').length;
  const inMainQueue = pendingInQueue(MAIN_QUEUE);

  const entries = [
    {
      id: 'all',
      label: t('sidebar.all'),
      count: jobs.length,
      color: '#7dd3fc',
      icon: <DotIcon size={12} />,
    },
    {
      id: 'unfinished',
      label: t('sidebar.unfinished'),
      count: unfinished,
      color: '#f59e0b',
      icon: <ClockIcon size={15} />,
    },
    {
      id: 'finished',
      label: t('sidebar.finished'),
      count: finished,
      color: '#22c55e',
      icon: <CheckCircleIcon size={15} />,
    },
    ...CATEGORIES.map((category) => ({
      id: category.id,
      label: categoryLabel(category.id, custom),
      count: jobs.filter((job) => job.category === category.id).length,
      color: category.color,
      icon: CATEGORY_ICONS[category.id] ?? <DotIcon size={12} />,
    })),
    ...custom.map((name) => ({
      id: name,
      label: name,
      count: jobs.filter((job) => job.category === name).length,
      color: '#c084fc',
      icon: <SparkIcon size={14} />,
    })),
  ];

  const queueEntries = [
    {
      id: 'grabber',
      label: t('sidebar.grabber'),
      count: 0,
      color: '#a855f7',
      icon: <FolderIcon size={15} />,
    },
    {
      id: queueSelectionId(MAIN_QUEUE),
      label: t('sidebar.mainQueue'),
      count: inMainQueue,
      color: '#38bdf8',
      icon: <DotIcon size={12} />,
    },
    {
      id: queueSelectionId(SYNC_QUEUE),
      label: t('sidebar.syncQueue'),
      count: pendingInQueue(SYNC_QUEUE),
      color: '#22d3ee',
      icon: <DotIcon size={12} />,
    },
    ...queues
      .filter((queue) => queue !== MAIN_QUEUE && queue !== SYNC_QUEUE)
      .map((queue) => ({
        id: queueSelectionId(queue),
        label: builtinQueueKey(queue) ? t(builtinQueueKey(queue) as string) : queue,
        count: pendingInQueue(queue),
        color: '#a78bfa',
        icon: <SparkIcon size={14} />,
      })),
  ];

  return (
    <aside className="sidebar" aria-label={t('sidebar.categories')}>
      <div className="sb-head">
        <span>{t('sidebar.categories')}</span>
        <span className="ar">{t('sidebar.categoriesAr')}</span>
      </div>
      {entries.map((entry) => (
        <button
          key={entry.id}
          type="button"
          className={`sb-item${active === entry.id ? ' active' : ''}`}
          style={{ '--cat': entry.color } as CSSProperties}
          onClick={() => onSelect(entry.id)}
        >
          <span className="sb-ico">{entry.icon}</span>
          <span className="sb-label">{entry.label}</span>
          <span className="sb-count">{entry.count}</span>
        </button>
      ))}
      <div className="sb-sep" />
      <div className="sb-head sb-head-action">
        <span>{t('sidebar.queue')}</span>
        <div className="sb-head-actions">
          <button
            type="button"
            className="sb-add"
            title={t('sidebar.addQueue')}
            aria-label={t('sidebar.addQueue')}
            onClick={onAddQueue}
          >
            <PlusIcon size={13} />
          </button>
          <button
            type="button"
            className="sb-add sb-del"
            title={t('sidebar.deleteQueue')}
            aria-label={t('sidebar.deleteQueue')}
            disabled={!canDeleteQueue}
            onClick={onDeleteQueue}
          >
            <TrashIcon size={13} />
          </button>
        </div>
      </div>
      {queueEntries.map((queue) => (
        <button
          key={queue.id}
          type="button"
          className={`sb-item${active === queue.id ? ' active' : ''}`}
          style={{ '--cat': queue.color } as CSSProperties}
          onClick={() => onSelect(queue.id)}
        >
          <span className="sb-ico">{queue.icon}</span>
          <span className="sb-label">{queue.label}</span>
          <span className="sb-count">{queue.count}</span>
        </button>
      ))}
    </aside>
  );
}
