import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { builtinQueueKey } from '../../core/queues';
import { t } from '../i18n';
import {
  CheckIcon,
  ChevronRightIcon,
  CloseCircleIcon,
  CloseIcon,
  FileIcon,
  FolderIcon,
  GearIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  SparkIcon,
} from './Icons';

interface ContextMenuProps {
  x: number;
  y: number;
  job: { queue: string; status: string };
  queues: string[];
  doubleClickAction: 'open' | 'properties';
  onAction: (action: string) => void;
  onClose: () => void;
}

interface Child {
  action: string;
  label: string;
  checked?: boolean;
}

interface Item {
  action: string;
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  children?: Child[];
}

type Entry = Item | { separator: true };

export function ContextMenu({ x, y, job, queues, doubleClickAction, onAction, onClose }: ContextMenuProps) {
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    const close = () => onClose();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const left = Math.max(8, Math.min(x, window.innerWidth - 460));
  const top = Math.max(8, Math.min(y, window.innerHeight - 500));
  const completed = job.status === 'completed';

  const items: Entry[] = [
    { action: 'open', label: t('ctx.open'), icon: <FileIcon size={13} />, disabled: !completed },
    { action: 'openWith', label: t('ctx.openWith'), icon: <PlayIcon size={13} />, disabled: !completed },
    { action: 'openFolder', label: t('ctx.openFolder'), icon: <FolderIcon size={13} />, disabled: !completed },
    { action: 'relocate', label: t('ctx.relocate'), icon: <FileIcon size={13} /> },
    { separator: true },
    { action: 'restart', label: t('ctx.redownload'), icon: <RefreshIcon size={13} /> },
    { action: 'resume', label: t('ctx.resume'), icon: <PlayIcon size={13} />, disabled: completed },
    // "Stop download" stays disabled in both states: an unfinished row is
    // stopped from its progress window, a finished one has nothing to stop.
    { action: 'stop', label: t('ctx.stop'), icon: <PauseIcon size={13} />, disabled: true },
    { action: 'refresh', label: t('ctx.refreshAddress'), icon: <RefreshIcon size={13} />, disabled: completed },
    {
      action: 'moveQueue',
      label: t('ctx.moveQueue'),
      icon: <FolderIcon size={13} />,
      disabled: completed,
      children: queues.map((name) => {
        const builtin = builtinQueueKey(name);
        return { action: `queue:${name}`, label: builtin ? t(builtin) : name, checked: name === job.queue };
      }),
    },
    { action: 'unqueue', label: t('ctx.unqueue'), icon: <CloseCircleIcon size={13} />, disabled: completed },
    { separator: true },
    { action: 'remove', label: t('ctx.remove'), icon: <CloseIcon size={13} />, danger: true },
    { action: 'properties', label: t('ctx.properties'), icon: <GearIcon size={13} /> },
    {
      action: 'doubleClick',
      label: t('ctx.doubleClick'),
      icon: <SparkIcon size={13} />,
      children: [
        { action: 'dbl:open', label: t('ctx.dblOpen'), checked: doubleClickAction === 'open' },
        { action: 'dbl:properties', label: t('ctx.dblProperties'), checked: doubleClickAction === 'properties' },
      ],
    },
  ];

  return (
    <div
      className="ctx"
      style={{ left, top }}
      role="menu"
      onMouseDown={(event) => event.stopPropagation()}
    >
      {items.map((item, index) => {
        if ('separator' in item) return <div key={`sep-${index}`} className="ctx-sep" />;
        return (
          <div key={item.action} className="ctx-parent">
            <button
              type="button"
              role="menuitem"
              aria-haspopup={item.children ? 'menu' : undefined}
              aria-expanded={item.children ? expanded === item.action : undefined}
              className={`ctx-item${item.danger ? ' danger' : ''}`}
              disabled={item.disabled}
              style={item.disabled ? { opacity: 0.4 } : undefined}
              onClick={() => {
                if (item.children) {
                  setExpanded((current) => (current === item.action ? null : item.action));
                  return;
                }
                onClose();
                onAction(item.action);
              }}
            >
              <span className="ctx-ico">{item.icon}</span>
              <span>{item.label}</span>
              {item.children ? (
                <span className="ctx-chevron">
                  <ChevronRightIcon size={11} />
                </span>
              ) : null}
            </button>
            {item.children && expanded === item.action ? (
              <div className="ctx-sub" role="menu">
                {item.children.map((child) => (
                  <button
                    key={child.action}
                    type="button"
                    role="menuitem"
                    className="ctx-item"
                    onClick={() => {
                      onClose();
                      onAction(child.action);
                    }}
                  >
                    <span className="ctx-check">{child.checked ? <CheckIcon size={11} /> : null}</span>
                    <span>{child.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
