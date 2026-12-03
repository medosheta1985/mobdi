import { useEffect, useState } from 'react';

import { api, copyText } from '../api';
import type { DownloadJob } from '../api';
import { formatDate, formatSize } from '../format';
import { t, getLanguage } from '../i18n';
import { CloseIcon, CopyIcon, FileIcon, FolderIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';

interface PropertiesDialogProps {
  job: DownloadJob;
  onClose: () => void;
}

/**
 * «خصائص التحميل»: a compact summary plus one native "Save as" action. On a
 * finished file the button says «نقل» and really moves it; on an unfinished one
 * it says «استعراض» and only retargets where the file will be written.
 */
export function PropertiesDialog({ job, onClose }: PropertiesDialogProps) {
  const [current, setCurrent] = useState<DownloadJob>(job);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCurrent(job);
  }, [job]);

  const completed = current.status === 'completed';
  const headers = Object.entries(current.headers ?? {});

  /** The Save-as picker: moves a finished file, retargets an unfinished one. */
  const browseOrMove = async () => {
    setNotice('');
    const picked = await api.pick('file', current.savePath).catch(() => null);
    if (!picked || picked.unsupported || !picked.path) return;
    setBusy(true);
    try {
      await api.job(current.id, 'location', { path: picked.path });
      const fresh = await api.jobInfo(current.id).catch(() => null);
      if (fresh) setCurrent(fresh);
      setNotice(t(completed ? 'props.moved' : 'props.retargeted'));
    } catch {
      setNotice(t('props.changeFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="popup dialog-properties" role="dialog" aria-modal="true" aria-label={t('props.title')}>
        <div className="popup-head">
          <span className="head-ico">
            <BrandIcon />
          </span>
          <span className="popup-title">{t('props.title')}</span>
          <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
            <CloseIcon size={12} />
          </button>
        </div>

        <div className="popup-body">
          <div className="props-file">
            <span className="props-ico">
              <FileIcon size={18} />
            </span>
            <span className="props-file-meta">
              <strong title={current.filename}>{current.filename}</strong>
              <span>
                {formatSize(current.size)} · {t(`job.${current.status}`)}
              </span>
            </span>
          </div>

          <section className="props-section">
            <div className="opt-section-title">{t('props.sectionLocation')}</div>
            <div className="field">
              <label>{t('props.folder')}</label>
              <div className="kv-act">
                <span dir="ltr">{current.dir}</span>
              </div>
            </div>
            <div className="field">
              <label>{t('props.location')}</label>
              <div className="kv-act">
                <span dir="ltr">{current.savePath}</span>
              </div>
            </div>
            <div className="props-actions">
              <button type="button" className="btn primary" disabled={busy} onClick={() => void browseOrMove()}>
                <FolderIcon size={13} />
                {completed ? t('props.move') : t('props.browse')}
              </button>
              <span className="hint">{t('props.chooseSaveHint')}</span>
            </div>
            {notice ? <div className="hint">{notice}</div> : null}
          </section>

          <section className="props-section">
            <div className="opt-section-title">{t('props.sectionDetails')}</div>
            <dl className="kv">
              <div className="kv-row">
                <dt>{t('props.url')}</dt>
                <dd className="kv-act">
                  <span dir="ltr">{current.url}</span>
                  <button
                    type="button"
                    className="copy-btn"
                    title={t('common.copyLink')}
                    aria-label={t('common.copyLink')}
                    onClick={() => copyText(current.url)}
                  >
                    <CopyIcon size={12} />
                  </button>
                </dd>
              </div>
              <div className="kv-row">
                <dt>{t('props.size')}</dt>
                <dd>
                  {formatSize(current.downloaded)} / {formatSize(current.size)}
                </dd>
              </div>
              <div className="kv-row">
                <dt>{t('props.connections')}</dt>
                <dd>
                  {current.connections} / {current.maxConnections}
                </dd>
              </div>
              <div className="kv-row">
                <dt>{t('props.created')}</dt>
                <dd>{formatDate(current.createdAt, getLanguage())}</dd>
              </div>
              {current.description ? (
                <div className="kv-row">
                  <dt>{t('props.description')}</dt>
                  <dd>{current.description}</dd>
                </div>
              ) : null}
            </dl>
          </section>

          {headers.length > 0 ? (
            <section className="props-section">
              <div className="opt-section-title">{t('props.headers')}</div>
              <div className="conn-table">
                {headers.map(([key, value]) => (
                  <div className="conn-row" key={key} style={{ gridTemplateColumns: '110px 1fr' }}>
                    <span className="conn-num">{key}</span>
                    <span style={{ direction: 'ltr', textAlign: 'start' }}>{value}</span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <div className="popup-foot">
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            {t('props.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
