import { useState } from 'react';

import { COMPLETE_DIALOG_ACTIONS, COMPLETE_DIALOG_LABELS, type CompleteDialogAction } from '../../core/lifecycle';
import { api, copyText, isDesktop, minimizeWindow, startDrag } from '../api';
import type { DownloadJob } from '../api';
import { formatSize } from '../format';
import { t } from '../i18n';
import { CloseIcon, CopyIcon, FileIcon, FolderIcon, LinkIcon, MinimizeIcon, MoveIcon, PlayIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';

interface CompleteDialogProps {
  job: DownloadJob;
  onClose: () => void;
  onDesktopOnly: () => void;
}

/** Actions that dismiss the dialog once they succeed; "Open with" stays open. */
const CLOSES_AFTER: Record<CompleteDialogAction, boolean> = {
  open: true,
  openWith: false,
  folder: true,
  close: true,
};

/**
 * "تم التحميل" — opened when a download reaches 100% and its progress window
 * has closed, unless the user suppressed it in Options -> Downloads.
 */
export function CompleteDialog({ job, onClose, onDesktopOnly }: CompleteDialogProps) {
  const [dontShow, setDontShow] = useState(false);

  const finish = async () => {
    if (dontShow) await api.updateSettings({ showCompleteDialog: false }).catch(() => undefined);
    onClose();
  };

  const run = async (action: CompleteDialogAction) => {
    if (action === 'close') {
      await finish();
      return;
    }
    try {
      await api.job(job.id, action);
    } catch {
      onDesktopOnly();
      return;
    }
    if (CLOSES_AFTER[action]) await finish();
  };

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && void finish()}>
      <div className="popup dialog-fileinfo dialog-complete" role="dialog" aria-modal="true" aria-label={t('complete.title')}>
        <div className="popup-head">
          <span className="head-ico complete">
            <BrandIcon />
          </span>
          <span className="popup-title">{t('complete.title')}</span>
          <div className="dlg-controls">
            {isDesktop ? (
              <button
                type="button"
                className="x-btn min"
                onClick={minimizeWindow}
                aria-label={t('common.minimize')}
                title={t('common.minimize')}
              >
                <MinimizeIcon size={12} />
              </button>
            ) : null}
            <button type="button" className="x-btn" onClick={() => void finish()} aria-label={t('complete.close')}>
              <CloseIcon size={12} />
            </button>
          </div>
        </div>

        <div className="popup-body">
          <div className="url-pill" title={job.url}>
            <LinkIcon size={12} />
            <span>{job.url}</span>
            <button
              type="button"
              className="copy-btn pill-copy"
              title={t('common.copyLink')}
              aria-label={t('common.copyLink')}
              onClick={() => copyText(job.url)}
            >
              <CopyIcon size={12} />
            </button>
          </div>

          <div className="complete-file">
            <span className="ico done">
              <FileIcon size={17} />
            </span>
            <span className="meta">
              <strong title={job.filename}>{job.filename}</strong>
              <span>
                {formatSize(job.size)} · {t('job.completed')}
              </span>
            </span>
          </div>

          {isDesktop ? (
            <button
              type="button"
              className="drag-out"
              draggable
              title={t('complete.dragHint')}
              onDragStart={(event) => {
                // Hand the real file to the Windows shell: dropping it on the
                // desktop or a folder moves it there.
                event.preventDefault();
                startDrag(job.savePath);
              }}
            >
              <MoveIcon size={14} />
              <span>{t('complete.drag')}</span>
            </button>
          ) : null}

          <div className="field">
            <label htmlFor="cmp-path">{t('complete.savedAs')}</label>
            <div className="input-row">
              <FolderIcon size={14} style={{ color: '#7fd7ff', flex: 'none' }} />
              <input id="cmp-path" className="input" value={job.savePath} readOnly style={{ direction: 'ltr' }} />
            </div>
          </div>

          <label className="check">
            <input type="checkbox" checked={dontShow} onChange={(event) => setDontShow(event.target.checked)} />
            {t('complete.dontShow')}
          </label>
        </div>

        <div className="popup-foot">
          {COMPLETE_DIALOG_ACTIONS.map((action) => (
            <button
              key={action}
              type="button"
              className={`btn${action === 'open' ? ' primary' : ''}`}
              onClick={() => void run(action)}
            >
              {action === 'open' ? <PlayIcon size={12} /> : null}
              {action === 'folder' ? <FolderIcon size={13} /> : null}
              {t(COMPLETE_DIALOG_LABELS[action])}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
