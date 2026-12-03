import { useMemo, useState } from 'react';

import { api } from '../api';
import { expandBatch } from '../../core/batch';
import { MAIN_QUEUE, builtinQueueKey } from '../../core/queues';
import { t } from '../i18n';
import { CloseIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';

interface BatchDialogProps {
  queues: string[];
  defaultQueue?: string;
  onClose: () => void;
  onNotice: (text: string) => void;
  onAdded?: () => void;
}

function queueLabel(name: string): string {
  const key = builtinQueueKey(name);
  return key ? t(key) : name;
}

export function BatchDialog({ queues, defaultQueue = MAIN_QUEUE, onClose, onNotice, onAdded }: BatchDialogProps) {
  const [pattern, setPattern] = useState('https://example.com/file*.zip');
  const [from, setFrom] = useState('001');
  const [to, setTo] = useState('010');
  const [queue, setQueue] = useState(defaultQueue);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const preview = useMemo(() => expandBatch({ pattern, from, to }), [pattern, from, to]);
  const allQueues = Array.from(new Set([MAIN_QUEUE, ...queues]));

  const submit = async () => {
    if ('error' in preview) {
      setError(t('batch.invalid'));
      return;
    }
    setError('');
    setBusy(true);
    try {
      const headers: Record<string, string> = {};
      if (username) headers.Authorization = `Basic ${btoa(`${username}:${password}`)}`;
      const result = await api.batch({ pattern, from, to, queue, startNow: true, headers });
      onNotice(`${result.count} ${t('batch.done')}`);
      onAdded?.();
      onClose();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : t('batch.invalid'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="popup batch" role="dialog" aria-modal="true" aria-label={t('batch.title')}>
        <div className="popup-head">
          <span className="head-ico">
            <BrandIcon />
          </span>
          <span className="popup-title">{t('batch.title')}</span>
          <div className="pw-controls">
            <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
              <CloseIcon size={12} />
            </button>
          </div>
        </div>

        <div className="pw-body">
          <label className="field">
            <span>{t('batch.pattern')}</span>
            <input className="input" value={pattern} style={{ direction: 'ltr' }} onChange={(e) => setPattern(e.target.value)} />
            <span className="hint">{t('batch.patternHint')}</span>
          </label>

          <div className="opt-grid3">
            <label className="field">
              <span>{t('batch.from')}</span>
              <input className="input" value={from} style={{ direction: 'ltr', textAlign: 'center' }} onChange={(e) => setFrom(e.target.value.trim())} />
            </label>
            <label className="field">
              <span>{t('batch.to')}</span>
              <input className="input" value={to} style={{ direction: 'ltr', textAlign: 'center' }} onChange={(e) => setTo(e.target.value.trim())} />
            </label>
            <label className="field">
              <span>{t('batch.queue')}</span>
              <select className="input" value={queue} onChange={(e) => setQueue(e.target.value)}>
                {allQueues.map((name) => (
                  <option key={name} value={name}>
                    {queueLabel(name)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="hint">{t('batch.rangeHint')}</div>

          <div className="opt-section-title">{t('batch.auth')}</div>
          <div className="opt-grid2">
            <label className="field">
              <span>{t('opt.username')}</span>
              <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
            </label>
            <label className="field">
              <span>{t('opt.password')}</span>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
            </label>
          </div>

          <div className="opt-section-title">{t('batch.preview')}</div>
          {'error' in preview ? (
            <div className="note" style={{ color: '#ff8fa3' }}>
              {t(preview.error.startsWith('The pattern') || preview.error.startsWith('Enter') ? 'batch.invalid' : 'batch.invalid')}
            </div>
          ) : (
            <div className="batch-preview">
              <div className="batch-count">
                {preview.result.urls.length} {t('batch.count')}
              </div>
              <div className="kv-row">
                <dt>{t('batch.first')}</dt>
                <dd title={preview.result.first}>{preview.result.first}</dd>
              </div>
              <div className="kv-row">
                <dt>{t('batch.last')}</dt>
                <dd title={preview.result.last}>{preview.result.last}</dd>
              </div>
              {preview.result.truncated ? <div className="hint">{t('batch.truncated')}</div> : null}
            </div>
          )}

          {error ? <div className="note" style={{ color: '#ff8fa3' }}>{error}</div> : null}
        </div>

        <div className="popup-foot">
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={busy || 'error' in preview} onClick={() => void submit()}>
            {t('batch.start')}
          </button>
        </div>
      </div>
    </div>
  );
}
