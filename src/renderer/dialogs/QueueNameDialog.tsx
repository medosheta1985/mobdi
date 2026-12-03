import { useState } from 'react';

import { t } from '../i18n';
import { CloseIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';

interface QueueNameDialogProps {
  title: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
}

/** A small input dialog for creating a queue (Electron has no window.prompt). */
export function QueueNameDialog({ title, onSubmit, onClose }: QueueNameDialogProps) {
  const [value, setValue] = useState('');
  const submit = () => {
    const name = value.trim();
    if (!name) return;
    onSubmit(name);
  };

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="popup dialog-queue-name" role="dialog" aria-modal="true" aria-label={title}>
        <div className="popup-head">
          <span className="head-ico">
            <BrandIcon />
          </span>
          <span className="popup-title">{title}</span>
          <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
            <CloseIcon size={12} />
          </button>
        </div>
        <div className="popup-body">
          <div className="field">
            <label htmlFor="queue-name">{t('sidebar.addQueuePrompt')}</label>
            <input
              id="queue-name"
              className="input"
              autoFocus
              value={value}
              spellCheck={false}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submit();
                if (event.key === 'Escape') onClose();
              }}
            />
          </div>
        </div>
        <div className="popup-foot">
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={!value.trim()} onClick={submit}>
            {t('common.add')}
          </button>
        </div>
      </div>
    </div>
  );
}
