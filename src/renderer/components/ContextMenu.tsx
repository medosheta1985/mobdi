import { useEffect } from 'react';

import { t } from '../i18n';
import {
  CloseIcon,
  FileIcon,
  FolderIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  GearIcon,
} from './Icons';

interface ContextMenuProps {
  x: number;
  y: number;
  canResume: boolean;
  canStop: boolean;
  onAction: (action: string) => void;
  onClose: () => void;
}

export function ContextMenu({ x, y, canResume, canStop, onAction, onClose }: ContextMenuProps) {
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

  const left = Math.min(x, window.innerWidth - 232);
  const top = Math.min(y, window.innerHeight - 320);

  const items = [
    { action: 'open', label: t('ctx.open'), icon: <FileIcon size={13} /> },
    { action: 'openFolder', label: t('ctx.openFolder'), icon: <FolderIcon size={13} /> },
    { separator: true } as const,
    { action: 'restart', label: t('ctx.redownload'), icon: <RefreshIcon size={13} /> },
    { action: 'resume', label: t('ctx.resume'), icon: <PlayIcon size={13} />, disabled: !canResume },
    { action: 'stop', label: t('ctx.stop'), icon: <PauseIcon size={13} />, disabled: !canStop },
    { action: 'refresh', label: t('ctx.refreshAddress'), icon: <RefreshIcon size={13} /> },
    { action: 'moveQueue', label: t('ctx.moveQueue'), icon: <FolderIcon size={13} /> },
    { separator: true } as const,
    { action: 'remove', label: t('ctx.remove'), icon: <CloseIcon size={13} />, danger: true },
    { action: 'properties', label: t('ctx.properties'), icon: <GearIcon size={13} /> },
  ];

  return (
    <div
      className="ctx"
      style={{ left, top }}
      role="menu"
      onMouseDown={(event) => event.stopPropagation()}
    >
      {items.map((item, index) =>
        'separator' in item ? (
          <div key={`sep-${index}`} className="ctx-sep" />
        ) : (
          <button
            key={item.action}
            type="button"
            role="menuitem"
            className={`ctx-item${'danger' in item && item.danger ? ' danger' : ''}`}
            disabled={'disabled' in item ? item.disabled : false}
            style={'disabled' in item && item.disabled ? { opacity: 0.4 } : undefined}
            onClick={() => {
              onClose();
              onAction(item.action);
            }}
          >
            <span className="ctx-ico">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ),
      )}
    </div>
  );
}
