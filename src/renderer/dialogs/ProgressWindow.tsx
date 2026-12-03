import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

import { api, copyText, fitWindowHeight, minimizeToTray, minimizeWindow } from '../api';
import type { DownloadJob } from '../api';
import { formatEta, formatSize, formatSpeed, percentOf } from '../format';
import { normalizeCompletion } from '../../core/scheduler';
import type { CompletionOptions } from '../../core/types';
import { t } from '../i18n';
import { RefreshAddressDialog } from './RefreshAddressDialog';
import { CloseIcon, CopyIcon, LinkIcon, MinimizeIcon, SparkIcon, TargetIcon } from '../components/Icons';

interface ProgressWindowProps {
  job: DownloadJob;
  onClose: () => void;
  /** True inside its own OS window: no modal backdrop, fills the frame. */
  standalone?: boolean;
  /** The configured connection count: every slot stays visible, even idle. */
  maxConnections?: number;
}

type Tab = 'status' | 'limit' | 'completion';

export function ProgressWindow({ job, onClose, standalone = false, maxConnections = 0 }: ProgressWindowProps) {
  const [tab, setTab] = useState<Tab>('status');
  const [details, setDetails] = useState(true);
  const [limit, setLimit] = useState(job.speedLimit ? String(job.speedLimit) : '');
  const completion = useMemo(() => normalizeCompletion(job.completion), [job.completion]);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(false);
  const expandedHeight = useRef<number | null>(null);
  const [refreshOpen, setRefreshOpen] = useState(false);
  const refreshDismissed = useRef<string | null>(null);

  // A stopped transfer offers (and, once a new link arrives, resumes) the
  // «تحديث عنوان التحميل» dialog right inside the download window.
  const failedKey = job.status === 'failed' ? `${job.id}:${job.error ?? ''}:${job.downloaded}` : '';
  useEffect(() => {
    if (job.status === 'failed') {
      if (refreshDismissed.current !== failedKey) setRefreshOpen(true);
      return;
    }
    refreshDismissed.current = null;
    setRefreshOpen(false);
  }, [job.status, failedKey]);

  useEffect(() => {
    setLimit(job.speedLimit ? String(job.speedLimit) : '');
  }, [job.speedLimit]);

  /** In its own OS window, shrink/grow to the content so hiding details looks compact. */
  const fitToContent = useCallback(() => {
    if (!standalone) return;
    const panel = panelRef.current;
    const head = panel?.querySelector<HTMLElement>('.popup-head');
    const tabs = panel?.querySelector<HTMLElement>('.pw-tabs');
    const body = panel?.querySelector<HTMLElement>('.pw-body');
    if (!panel || !head || !tabs || !body) return;
    const style = getComputedStyle(body);
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const gap = parseFloat(style.rowGap) || 10;
    const children = Array.from(body.children) as HTMLElement[];
    const content =
      children.reduce((sum, child) => sum + child.getBoundingClientRect().height, 0) +
      gap * Math.max(children.length - 1, 0) +
      padding;
    fitWindowHeight(head.getBoundingClientRect().height + tabs.getBoundingClientRect().height + content + 2);
  }, [standalone]);

  useEffect(() => {
    if (!standalone) return;
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    // Hiding details shrinks the window to its content; showing them restores the old height.
    if (!details) {
      expandedHeight.current = window.innerHeight;
      const frame = requestAnimationFrame(fitToContent);
      return () => cancelAnimationFrame(frame);
    }
    const saved = expandedHeight.current;
    const frame = requestAnimationFrame(() => (saved ? fitWindowHeight(saved) : fitToContent()));
    return () => cancelAnimationFrame(frame);
  }, [details, standalone, fitToContent]);

  const percent = (job.status === 'completed' ? 100 : percentOf(job.downloaded, job.size)).toFixed(1);
  const segments = job.segments;
  // Always show the configured number of connection slots: a job that fell back
  // to one range still displays all eight (or however many the user chose).
  const slots = Math.max(1, maxConnections, job.maxConnections ?? 0, segments.length);
  const canResume = job.status !== 'completed' && job.status !== 'downloading' && job.status !== 'connecting';
  const isLive = job.status === 'downloading' || job.status === 'connecting';

  const applyLimit = async () => {
    const value = Number(limit.replace(/[^\d]/g, ''));
    await api.job(job.id, 'options', { speedLimit: Number.isFinite(value) ? value : 0 }).catch(() => {});
  };

  /** Completion actions are stored on the download itself, so the desktop host can run them. */
  const saveCompletion = (patch: Partial<CompletionOptions>) => {
    void api.job(job.id, 'options', { completion: { ...completion, ...patch } }).catch(() => {});
  };

  const statusText = job.error ? job.error : t(`job.${job.status}`);

  const panel = (
      <div
        ref={panelRef}
        className={`popup win-progress${standalone ? ' standalone' : ''}`}
        role="dialog"
        aria-modal={standalone ? undefined : true}
        aria-label={t('progress.statusTab')}
      >
        <div className="popup-head">
          <span className="head-ico">
            <img className="head-badge" src="./icons/mobdi-64.png" alt="" draggable={false} />
          </span>
          <span className="pw-title">
            <span className="name" title={job.filename}>
              {job.filename}
            </span>
            <span className="pct">{percent}%</span>
          </span>
          <div className="pw-controls">
            <button
              type="button"
              className="x-btn tray"
              onClick={minimizeToTray}
              aria-label={t('progress.toTray')}
              title={t('progress.toTray')}
            >
              <img className="tray-ico" src="./icons/tray-download-anim-0.png" alt="" draggable={false} />
            </button>
            <button
              type="button"
              className="x-btn"
              onClick={minimizeWindow}
              aria-label={t('progress.minimize')}
              title={t('progress.minimize')}
            >
              <MinimizeIcon size={12} />
            </button>
            <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
              <CloseIcon size={12} />
            </button>
          </div>
        </div>

        <div className="pw-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            className={`pw-tab${tab === 'status' ? ' active' : ''}`}
            aria-selected={tab === 'status'}
            onClick={() => setTab('status')}
          >
            {t('progress.statusTab')}
          </button>
          <button
            type="button"
            role="tab"
            className={`pw-tab${tab === 'limit' ? ' active' : ''}`}
            aria-selected={tab === 'limit'}
            onClick={() => setTab('limit')}
          >
            {t('progress.limitTab')}
          </button>
          <button
            type="button"
            role="tab"
            className={`pw-tab${tab === 'completion' ? ' active' : ''}`}
            aria-selected={tab === 'completion'}
            onClick={() => setTab('completion')}
          >
            {t('progress.completeTab')}
          </button>
        </div>

        <div className="pw-body">
          <div className="pw-pane">
          {tab === 'status' ? (
            <>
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

              <dl className="kv">
                <div className="kv-row">
                  <dt>{t('progress.status')}</dt>
                  <dd className={job.status === 'failed' ? 'error' : job.status === 'completed' ? 'good' : ''}>{statusText}</dd>
                </div>
                <div className="kv-row">
                  <dt>{t('progress.fileSize')}</dt>
                  <dd>{formatSize(job.size)}</dd>
                </div>
                <div className="kv-row">
                  <dt>{t('progress.downloaded')}</dt>
                  <dd>
                    {formatSize(job.downloaded)} ( {percent} % )
                  </dd>
                </div>
                <div className="kv-row">
                  <dt>{t('progress.rate')}</dt>
                  <dd>{isLive ? formatSpeed(job.speed) : '-'}</dd>
                </div>
                <div className="kv-row">
                  <dt>{t('progress.timeLeft')}</dt>
                  <dd>{isLive ? formatEta(job.eta) : '-'}</dd>
                </div>
                <div className="kv-row">
                  <dt>{t('progress.resumeCapability')}</dt>
                  <dd className="good">{job.resumable ? t('common.yes') : t('common.no')}</dd>
                </div>
              </dl>
            </>
          ) : null}

          {tab === 'limit' ? (
            <div className="stack">
              <div className="field">
                <label htmlFor="pw-limit">{t('progress.limitLabel')}</label>
                <div className="input-row">
                  <input
                    id="pw-limit"
                    className="input"
                    value={limit}
                    inputMode="numeric"
                    placeholder="0"
                    style={{ direction: 'ltr', textAlign: 'end' }}
                    onChange={(event) => setLimit(event.target.value.replace(/[^\d]/g, ''))}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void applyLimit();
                    }}
                  />
                  <span className="hint">KB/s</span>
                  <button type="button" className="btn primary" onClick={() => void applyLimit()}>
                    {t('common.apply')}
                  </button>
                </div>
              </div>
              <div className="hint">{t('progress.limitHint')}</div>
              {job.speedLimit > 0 ? (
                <div className="chip-badge">
                  <SparkIcon size={11} />
                  {t('progress.memory')}: {job.speedLimit} KB/s
                </div>
              ) : null}
            </div>
          ) : null}

          {tab === 'completion' ? (
            <div className="stack">
              <label className="check">
                <input
                  type="checkbox"
                  checked={completion.show}
                  onChange={(event) => saveCompletion({ show: event.target.checked })}
                />
                {t('progress.completionShow')}
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={completion.disconnect}
                  onChange={(event) => saveCompletion({ disconnect: event.target.checked })}
                />
                {t('progress.completionDisconnect')}
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={completion.exit}
                  onChange={(event) => saveCompletion({ exit: event.target.checked })}
                />
                {t('progress.completionExit')}
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={completion.shutdown}
                  onChange={(event) => saveCompletion({ shutdown: event.target.checked })}
                />
                {t('progress.completionShutdown')}
              </label>
              <div style={{ display: 'flex', gap: 14, paddingInlineStart: 20 }}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={completion.sleep}
                    onChange={(event) => saveCompletion({ sleep: event.target.checked })}
                  />
                  {t('progress.completionSleep')}
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={completion.hibernate}
                    onChange={(event) => saveCompletion({ hibernate: event.target.checked })}
                  />
                  {t('progress.completionHibernate')}
                </label>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={completion.force}
                  onChange={(event) => saveCompletion({ force: event.target.checked })}
                />
                {t('progress.completionForce')}
              </label>
              <div className="note">{t('progress.completionNote')}</div>
            </div>
          ) : null}
          </div>

          {/* Progress, controls and connection table stay visible on every tab. */}
          <div className="pw-shared">
            <div className={`pw-bar${job.status === 'failed' ? ' failed' : ''}`} style={{ '--p': `${percent}%` } as CSSProperties}>
              <div className="fill" />
              <span className="pct-label">{percent}%</span>
            </div>

            <div className="pw-track" style={{ '--p': percent } as CSSProperties}>
              <span className="rail" />
              <span className="runner" />
              <span className="goal">
                <TargetIcon size={14} />
              </span>
            </div>

            <div className="pw-actions">
              <button type="button" className="btn ghost" onClick={() => setDetails((value) => !value)}>
                {details ? t('progress.hideDetails') : t('progress.showDetails')}
              </button>
              <span className="spacer" />
              <button
                type="button"
                className="btn primary"
                disabled={!isLive && !canResume}
                onClick={() => {
                  void api.job(job.id, isLive ? 'pause' : 'start').catch(() => {});
                }}
              >
                {isLive ? t('progress.pauseBtn') : t('progress.resumeBtn')}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  void api.job(job.id, 'pause').catch(() => {});
                  onClose();
                }}
              >
                {t('progress.cancel')}
              </button>
            </div>

            {details ? (
              <>
                <div className="conn-title">{t('progress.connections')}</div>
                <div className="conn-bars">
                  {Array.from({ length: slots }).map((_, index) => (
                    <i key={index} className={segments.find((seg) => seg.index === index)?.status === 'active' ? 'on' : ''} />
                  ))}
                </div>
                <div className="conn-table">
                  <div className="conn-head">
                    <span>{t('progress.connIndex')}</span>
                    <span>{t('progress.connDownloaded')}</span>
                    <span>{t('progress.connInfo')}</span>
                  </div>
                  {Array.from({ length: slots }).map((_, index) => {
                    const seg = segments.find((item) => item.index === index);
                    if (seg) {
                      return (
                        <div className="conn-row" key={seg.index}>
                          <span className="conn-num">{seg.index + 1}</span>
                          <span>{formatSize(seg.downloaded)}</span>
                          <span className={`info ${seg.status}`}>
                            {t(
                              `progress.seg${
                                seg.status === 'done' ? 'Done' : seg.status === 'active' ? 'Active' : seg.status === 'error' ? 'Error' : 'Pending'
                              }`,
                            )}
                          </span>
                        </div>
                      );
                    }
                    // Free slots are still listed, so the grid never changes size.
                    return (
                      <div className="conn-row" key={`idle-${index}`}>
                        <span className="conn-num">{index + 1}</span>
                        <span>{index === 0 ? formatSize(job.downloaded) : formatSize(0)}</span>
                        <span className="info pending">{t('progress.segIdle')}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>
  );

  const refreshDialog = refreshOpen ? (
    <RefreshAddressDialog
      job={job}
      autoStart
      onClose={() => {
        refreshDismissed.current = failedKey;
        setRefreshOpen(false);
      }}
    />
  ) : null;

  if (standalone) {
    return (
      <>
        {panel}
        {refreshDialog}
      </>
    );
  }

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      {panel}
      {refreshDialog}
    </div>
  );
}
