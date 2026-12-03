import { useState } from 'react';

import { MAIN_QUEUE, SYNC_QUEUE } from '../../core/queues';
import { api } from '../api';
import type { DownloadJob } from '../api';
import { t } from '../i18n';
import { CloseIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';

interface QueueAssignDialogProps {
  job: DownloadJob;
  queues: string[];
  onAddQueue: (name: string) => void;
  onClose: () => void;
  onNotice: (text: string) => void;
}

export function QueueAssignDialog({ job, queues, onAddQueue, onClose, onNotice }: QueueAssignDialogProps) {
  const options = [MAIN_QUEUE, SYNC_QUEUE, ...queues.filter((queue) => queue !== MAIN_QUEUE && queue !== SYNC_QUEUE)];
  const [target, setTarget] = useState(options.includes(job.queue) ? job.queue : MAIN_QUEUE);
  const [fresh, setFresh] = useState('');

  const apply = async () => {
    const name = fresh.trim() || target;
    if (!name) return;
    if (fresh.trim()) onAddQueue(name);
    await api.job(job.id, 'options', { queue: name }).catch(() => undefined);
    onNotice(t('toast.queueMoved'));
    onClose();
  };

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="popup" role="dialog" aria-modal="true" aria-label={t('queue.title')} style={{ width: 'min(430px, 100%)' }}>
        <div className="popup-head">
          <span className="head-ico">
            <BrandIcon />
          </span>
          <span className="popup-title">{t('queue.title')}</span>
          <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
            <CloseIcon size={12} />
          </button>
        </div>

        <div className="popup-body">
          <div className="field">
            <label htmlFor="qa-file">{t('table.name')}</label>
            <div className="input" style={{ display: 'flex', alignItems: 'center', direction: 'ltr' }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{job.filename}</span>
            </div>
          </div>

          <div className="field">
            <label htmlFor="qa-queue">{t('queue.pick')}</label>
            <select id="qa-queue" className="input" value={target} onChange={(event) => setTarget(event.target.value)}>
              {options.map((queue) => (
                <option key={queue} value={queue}>
                  {queue === MAIN_QUEUE ? t('sidebar.mainQueue') : queue === SYNC_QUEUE ? t('sidebar.syncQueue') : queue}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="qa-new">{t('queue.new')}</label>
            <input
              id="qa-new"
              className="input"
              value={fresh}
              placeholder={t('sidebar.addQueuePrompt')}
              onChange={(event) => setFresh(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void apply();
              }}
            />
          </div>
        </div>

        <div className="popup-foot">
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" onClick={() => void apply()}>
            {t('queue.apply')}
          </button>
        </div>
      </div>
    </div>
  );
}
