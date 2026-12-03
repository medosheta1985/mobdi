import { useEffect, useState } from 'react';

import { t } from './i18n';
import { CloseIcon } from './components/Icons';
import { BrandIcon } from './components/BrandIcon';

/**
 * The queue's "after the queue" action, shown as a clear, cancelable countdown
 * (`?view=countdown&action=sleep&queue=…&seconds=30`). Expiring runs the action;
 * "إلغاء" stops it; "تنفيذ الآن" runs it at once.
 */
export function CountdownApp() {
  const params = new URLSearchParams(window.location.search);
  const rawAction = params.get('action') ?? 'exit';
  const action: 'exit' | 'sleep' | 'shutdown' =
    rawAction === 'sleep' || rawAction === 'shutdown' ? rawAction : 'exit';
  const queue = params.get('queue') ?? '';
  const total = Math.max(5, Number(params.get('seconds')) || 30);
  const [left, setLeft] = useState(total);

  useEffect(() => {
    const timer = window.setInterval(() => setLeft((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const answer = (choice: 'run' | 'cancel') => {
    window.mobdi?.countdown?.(choice);
  };

  return (
    <div className="app dialog-app countdown-app">
      <div className="popup dialog-fileinfo countdown-card" role="dialog" aria-modal="true" aria-label={t('countdown.title')}>
        <div className="popup-head">
          <span className="head-ico">
            <BrandIcon />
          </span>
          <span className="popup-title">{t('countdown.title')}</span>
          <button type="button" className="x-btn" onClick={() => answer('cancel')} aria-label={t('countdown.cancel')}>
            <CloseIcon size={12} />
          </button>
        </div>

        <div className="popup-body">
          {queue ? <div className="countdown-queue">{queue}</div> : null}
          <div className="note">{t(`countdown.action.${action}`)}</div>
          <div className="countdown-count" aria-live="polite">
            {left}
          </div>
          <div className="hint" style={{ textAlign: 'center' }}>
            {t('countdown.seconds')}
          </div>
        </div>

        <div className="popup-foot">
          <button type="button" className="btn primary" onClick={() => answer('run')}>
            {t('countdown.run')}
          </button>
          <button type="button" className="btn" onClick={() => answer('cancel')}>
            {t('countdown.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
