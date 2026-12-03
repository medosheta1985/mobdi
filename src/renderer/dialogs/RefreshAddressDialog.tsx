import { useCallback, useEffect, useState } from 'react';

import type { DownloadJob, RefreshCheck } from '../api';
import { api, beginRefreshWait, cancelRefreshWait, minimizeWindow, onRefreshCaptured } from '../api';
import { formatSize } from '../format';
import { t } from '../i18n';
import { CheckIcon, CloseIcon, MinimizeIcon, RefreshIcon } from '../components/Icons';

type Stage = 'confirm' | 'waiting' | 'warning' | 'success' | 'error';

type Captured = { url: string; headers: Record<string, string> };

function message(issue: unknown): string {
  return issue instanceof Error ? issue.message : String(issue);
}

/**
 * «تحديث عنوان التحميل»: a confirmation first, then the program opens the
 * download's page in the browser and waits for a fresh address. The new link is
 * taken automatically as soon as it is copied and stored on the job — no
 * download starts — then a small confirmation with «موافق» closes the window.
 * «إلغاء الأمر» and «إيقاف الإنتظار» change nothing.
 */
export function RefreshAddressDialog({
  job,
  onClose,
  autoStart = false,
}: {
  job: DownloadJob;
  onClose: () => void;
  /** Opened from the progress window: resume the transfer as soon as the link is stored. */
  autoStart?: boolean;
}) {
  const [stage, setStage] = useState<Stage>('confirm');
  const [warning, setWarning] = useState<RefreshCheck | null>(null);
  const [captured, setCaptured] = useState<Captured | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const isDesktop = Boolean(window.mobdi?.isElectron);
  const percent = job.size > 0 ? Math.min(100, (job.downloaded / job.size) * 100) : 0;

  /** Leaves as if nothing happened: the address and the file stay untouched. */
  const abandon = () => {
    cancelRefreshWait();
    onClose();
  };

  /**
   * Repairs the address only: the new link is stored on the job and the
   * download stays paused, so confirming the dialog never starts a transfer.
   * The saved segments survive for whenever the user resumes it.
   */
  const apply = useCallback(
    async (link: Captured) => {
      setBusy(true);
      setError('');
      try {
        // From the progress window the transfer resumes immediately; the normal
        // refresh dialog only repairs the address and leaves the job paused.
        await api.job(job.id, 'refresh', { url: link.url, headers: link.headers, start: autoStart });
        setStage('success');
      } catch (issue) {
        setError(message(issue));
        setStage('error');
      } finally {
        setBusy(false);
      }
    },
    [autoStart, job.id],
  );

  useEffect(() => {
    if (!autoStart || stage !== 'success') return;
    const timer = window.setTimeout(onClose, 900);
    return () => window.clearTimeout(timer);
  }, [autoStart, onClose, stage]);

  /** A link from the browser: probe it, warn on a different file, then store it. */
  const receive = useCallback(
    async (link: Captured) => {
      setCaptured(link);
      setBusy(true);
      const check = await api.refreshCheck(job.id, { url: link.url, headers: link.headers }).catch(() => null);
      setBusy(false);
      if (check?.mismatch) {
        setWarning(check);
        setStage('warning');
        return;
      }
      await apply(link);
    },
    [apply, job.id],
  );

  useEffect(() => {
    if (!isDesktop) return;
    return onRefreshCaptured((link) => {
      void receive(link);
    });
  }, [isDesktop, receive]);

  /**
   * The copied link points at a different file: ask whether it is the right one
   * instead of deciding. «موافق» stores it, «ليس هذا الرابط» goes back to
   * waiting so another link can be copied.
   */
  const reject = () => {
    setWarning(null);
    setCaptured(null);
    setStage('waiting');
  };

  /** «موافق»: open the page in the browser and start waiting for its new link. */
  const start = async () => {
    setBusy(true);
    setError('');
    const result = await beginRefreshWait(job.id);
    setBusy(false);
    if (!result.ok) {
      setError(t('refresh.openFailed'));
      setStage('error');
      return;
    }
    setStage('waiting');
  };

  const title = stage === 'confirm' || stage === 'warning' ? job.filename : t('refresh.appName');

  return (
    <div className="overlay">
      <div className={`popup dialog-fileinfo dialog-refresh stage-${stage}`} role="dialog" aria-label={title}>
        <div className="popup-head">
          <span className="head-ico">
            {stage === 'success' ? <CheckIcon size={15} /> : <RefreshIcon size={15} />}
          </span>
          <span className="popup-title" title={title}>
            {title}
          </span>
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
            <button type="button" className="x-btn" onClick={abandon} aria-label={t('common.close')}>
              <CloseIcon size={12} />
            </button>
          </div>
        </div>

        <div className="popup-body">
          {stage === 'confirm' ? <p className="refresh-copy">{t('refresh.confirmMessage')}</p> : null}

          {stage === 'waiting' ? (
            <>
              <div className="refresh-wait-row">
                <span className="ring" />
                <div>
                  <p className="refresh-copy">{t('refresh.waiting')}</p>
                  <p className="refresh-copy refresh-file" dir="auto">
                    {job.filename}
                  </p>
                </div>
              </div>
              <div className="hint">{t('refresh.waitingHint')}</div>
              {job.size > 0 ? (
                <div className="hint" dir="ltr">
                  {formatSize(job.downloaded)} / {formatSize(job.size)} · {percent.toFixed(1)}%
                </div>
              ) : null}
            </>
          ) : null}

          {stage === 'success' ? (
            <>
              <div className="refresh-wait-row">
                <span className="refresh-ok-ico">
                  <CheckIcon size={10} />
                </span>
                <div>
                  <p className="refresh-copy">{t('refresh.success')}</p>
                  <p className="refresh-copy refresh-file" dir="auto">
                    {job.filename}
                  </p>
                </div>
              </div>
              {job.size > 0 ? (
                <div className="hint" dir="ltr">
                  {formatSize(job.downloaded)} / {formatSize(job.size)} · {percent.toFixed(1)}%
                </div>
              ) : null}
            </>
          ) : null}

          {stage === 'warning' && warning ? (
            <div className="refresh-warn" role="alert">
              <b>{t('refresh.mismatchQuestion')}</b>
              <div className="refresh-warn-detail" dir="ltr">
                {warning.mismatch === 'size'
                  ? `${formatSize(warning.currentSize)} → ${formatSize(warning.size)}`
                  : `${warning.currentFilename} → ${warning.filename}`}
              </div>
              <div className="hint">{warning.mismatch === 'size' ? t('refresh.mismatchSize') : t('refresh.mismatchName')}</div>
              <div className="hint">{t('refresh.mismatchHint')}</div>
            </div>
          ) : null}

          {stage === 'error' ? (
            <div className="error-line" style={{ paddingInlineStart: 0 }}>
              {error}
            </div>
          ) : null}

          {busy && stage !== 'waiting' ? <div className="hint">{t('common.loading')}</div> : null}
        </div>

        <div className="popup-foot">
          {stage === 'confirm' ? (
            <>
              <span className="spacer" />
              <button type="button" className="btn" disabled={busy} onClick={abandon}>
                {t('refresh.cancel')}
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}>
                {t('refresh.ok')}
              </button>
            </>
          ) : null}

          {stage === 'waiting' ? (
            <>
              <span className="spacer" />
              <button type="button" className="btn" onClick={abandon}>
                {t('refresh.stopWaiting')}
              </button>
              <span className="spacer" />
            </>
          ) : null}

          {stage === 'warning' ? (
            <>
              <span className="spacer" />
              <button type="button" className="btn" onClick={reject}>
                {t('refresh.notTheLink')}
              </button>
              <button type="button" className="btn primary" disabled={busy || !captured} onClick={() => captured && void apply(captured)}>
                {t('refresh.ok')}
              </button>
            </>
          ) : null}

          {stage === 'success' || stage === 'error' ? (
            <>
              <span className="spacer" />
              <button type="button" className="btn primary" onClick={onClose}>
                {t('refresh.ok')}
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
