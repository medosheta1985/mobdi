import type { CSSProperties, ReactNode } from 'react';

import { t } from '../i18n';
import {
  ClockIcon,
  CloseCircleIcon,
  CloseIcon,
  FastForwardIcon,
  GearIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  StopIcon,
  TorrentIcon,
  VideoIcon,
} from './Icons';

interface ToolbarProps {
  queueRunning: boolean;
  onAction: (action: string) => void;
}

interface Pill {
  action: string;
  label: string;
  tint: string;
  icon: ReactNode;
  active?: boolean;
  separator?: boolean;
}

export function Toolbar({ queueRunning, onAction }: ToolbarProps) {
  const pills: Pill[] = [
    { action: 'addUrl', label: t('toolbar.addUrl'), tint: '#22d3ee', icon: <PlusIcon /> },
    { action: 'start', label: t('toolbar.start'), tint: '#22c55e', icon: <PlayIcon /> },
    { action: 'stop', label: t('toolbar.stop'), tint: '#a855f7', icon: <PauseIcon /> },
    { action: 'stopAll', label: t('toolbar.stopAll'), tint: '#60a5fa', icon: <StopIcon /> },
    { action: 'remove', label: t('toolbar.remove'), tint: '#ec4899', icon: <CloseIcon /> },
    { action: 'removeCompleted', label: t('toolbar.removeCompleted'), tint: '#2dd4bf', icon: <CloseCircleIcon /> },
    { action: 'options', label: t('toolbar.options'), tint: '#38bdf8', icon: <GearIcon />, separator: true },
    { action: 'scheduler', label: t('toolbar.scheduler'), tint: '#f59e0b', icon: <ClockIcon /> },
    {
      action: 'queue',
      label: queueRunning ? t('toolbar.stopQueue') : t('toolbar.startQueue'),
      tint: queueRunning ? '#f43f5e' : '#22c55e',
      icon: queueRunning ? <PauseIcon /> : <FastForwardIcon />,
      active: queueRunning,
    },
    { action: 'playlist', label: t('toolbar.playlist'), tint: '#ff4d4d', icon: <VideoIcon />, separator: true },
    { action: 'torrents', label: t('toolbar.torrents'), tint: '#2dd4bf', icon: <TorrentIcon /> },
  ];

  return (
    <div className="toolbar-shell">
      <div className="toolbar" role="toolbar" aria-label="Mobdi actions">
        {pills.map((pill) => (
          <div key={pill.action} style={{ display: 'contents' }}>
            {pill.separator ? <span className="tsep" /> : null}
            <button
              type="button"
              className={`tpill${pill.active ? ' active' : ''}`}
              style={{ '--tint': pill.tint } as CSSProperties}
              onClick={() => onAction(pill.action)}
              title={pill.label}
            >
              <span className="tp-icon">{pill.icon}</span>
              <span>{pill.label}</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
