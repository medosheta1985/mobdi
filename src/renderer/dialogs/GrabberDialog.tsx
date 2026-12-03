import { useMemo, useState } from 'react';

import { api } from '../api';
import type { GrabberItem, GrabberPreset, GrabberResult } from '../api';
import { normalizeGrabber } from '../../core/grabber';
import { MAIN_QUEUE, builtinQueueKey } from '../../core/queues';
import { formatSize } from '../format';
import { t } from '../i18n';
import { CloseIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';

interface GrabberDialogProps {
  queues: string[];
  defaultQueue?: string;
  onClose: () => void;
  onNotice: (text: string) => void;
  onAdded?: () => void;
}

const PRESETS: GrabberPreset[] = ['images', 'mirror', 'media', 'custom'];

function queueLabel(name: string): string {
  const key = builtinQueueKey(name);
  return key ? t(key) : name;
}

function splitList(value: string): string[] {
  return value
    .split(/[\s,;]+/)
    .map((item) => item.replace(/^\./, '').toUpperCase())
    .filter(Boolean);
}

export function GrabberDialog({ queues, defaultQueue = MAIN_QUEUE, onClose, onNotice, onAdded }: GrabberDialogProps) {
  const [step, setStep] = useState(1);
  const [startUrl, setStartUrl] = useState('https://');
  const [projectName, setProjectName] = useState('site-copy');
  const [preset, setPreset] = useState<GrabberPreset>('images');
  const [saveMode, setSaveMode] = useState<'flat' | 'mirror'>('flat');
  const [rewriteLinks, setRewriteLinks] = useState(false);
  const [internalDepth, setInternalDepth] = useState(2);
  const [externalDepth, setExternalDepth] = useState(0);
  const [sameDomainOnly, setSameDomainOnly] = useState(true);
  const [ignorePopups, setIgnorePopups] = useState(true);
  const [includeExtensions, setIncludeExtensions] = useState('');
  const [excludeExtensions, setExcludeExtensions] = useState('');
  const [includeWildcards, setIncludeWildcards] = useState('');
  const [excludeWildcards, setExcludeWildcards] = useState('');
  const [minSize, setMinSize] = useState(0);
  const [maxSize, setMaxSize] = useState(0);
  const [queue, setQueue] = useState(defaultQueue);
  const [result, setResult] = useState<GrabberResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [crawling, setCrawling] = useState(false);
  const [error, setError] = useState('');

  const allQueues = Array.from(new Set([MAIN_QUEUE, ...queues]));

  const payload = useMemo(
    () =>
      normalizeGrabber({
        startUrl,
        projectName,
        preset,
        saveMode,
        rewriteLinks,
        internalDepth,
        externalDepth,
        sameDomainOnly,
        ignorePopups,
        includeExtensions: splitList(includeExtensions),
        excludeExtensions: splitList(excludeExtensions),
        includeWildcards,
        excludeWildcards,
        minSize: minSize * 1024,
        maxSize: maxSize * 1024,
        queue,
      }),
    [startUrl, projectName, preset, saveMode, rewriteLinks, internalDepth, externalDepth, sameDomainOnly, ignorePopups, includeExtensions, excludeExtensions, includeWildcards, excludeWildcards, minSize, maxSize, queue],
  );

  const crawl = async () => {
    setError('');
    try {
      const url = new URL(startUrl.trim());
      if (!/^https?:$/.test(url.protocol)) throw new Error('protocol');
    } catch {
      setError(t('grab.invalidUrl'));
      setStep(1);
      return;
    }
    setStep(4);
    setCrawling(true);
    setResult(null);
    try {
      const found = await api.crawl(payload);
      setResult(found);
      setSelected(new Set(found.items.map((item) => item.url)));
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : t('grab.invalidUrl'));
    } finally {
      setCrawling(false);
    }
  };

  const toggle = (url: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });

  const download = async () => {
    if (!result) return;
    let added = 0;
    for (const item of result.items) {
      if (!selected.has(item.url)) continue;
      try {
        await api.add({ url: item.url, queue, startNow: true, description: projectName });
        added += 1;
      } catch {
        /* skip links that the engine rejects */
      }
    }
    onNotice(`${added} — ${t('grab.queued')}`);
    onAdded?.();
    onClose();
  };

  const pagesBySource = useMemo(() => {
    const map = new Map<string, GrabberItem[]>();
    for (const item of result?.items ?? []) {
      const list = map.get(item.from) ?? [];
      list.push(item);
      map.set(item.from, list);
    }
    return [...map.entries()];
  }, [result]);

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="popup grabber" role="dialog" aria-modal="true" aria-label={t('grab.title')}>
        <div className="popup-head">
          <span className="head-ico">
            <BrandIcon />
          </span>
          <span className="popup-title">{t('grab.title')}</span>
          <div className="pw-controls">
            <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
              <CloseIcon size={12} />
            </button>
          </div>
        </div>

        <div className="grab-steps">
          {[1, 2, 3, 4].map((item) => (
            <span key={item} className={`grab-step${step === item ? ' active' : ''}${step > item ? ' done' : ''}`} onClick={() => (item < step && step !== 4 ? setStep(item) : undefined)}>
              {item}. {t(`grab.step${item}`)}
            </span>
          ))}
        </div>

        <div className="pw-body">
          {step === 1 ? (
            <div className="stack">
              <label className="field">
                <span>{t('grab.startUrl')}</span>
                <input className="input" value={startUrl} style={{ direction: 'ltr' }} onChange={(e) => setStartUrl(e.target.value)} />
              </label>
              <label className="field">
                <span>{t('grab.projectName')}</span>
                <input className="input" value={projectName} onChange={(e) => setProjectName(e.target.value)} />
                <span className="hint">{t('grab.projectHint')}</span>
              </label>
            </div>
          ) : null}

          {step === 2 ? (
            <div className="stack">
              <label className="field">
                <span>{t('grab.preset')}</span>
                <select className="input" value={preset} onChange={(e) => setPreset(e.target.value as GrabberPreset)}>
                  {PRESETS.map((item) => (
                    <option key={item} value={item}>
                      {t(`grab.preset.${item}`)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="opt-grid2">
                <label className="field">
                  <span>{t('grab.saveMode')}</span>
                  <select className="input" value={saveMode} onChange={(e) => setSaveMode(e.target.value as 'flat' | 'mirror')}>
                    <option value="flat">{t('grab.flat')}</option>
                    <option value="mirror">{t('grab.mirror')}</option>
                  </select>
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
              <label className="check">
                <input type="checkbox" checked={rewriteLinks} onChange={(e) => setRewriteLinks(e.target.checked)} />
                {t('grab.rewrite')}
              </label>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="stack">
              <div className="opt-grid2">
                <label className="field">
                  <span>{t('grab.internalDepth')}</span>
                  <input className="input" type="number" min={0} max={10} value={internalDepth} style={{ direction: 'ltr', textAlign: 'end' }} onChange={(e) => setInternalDepth(Math.max(0, Math.min(10, Number(e.target.value) || 0)))} />
                </label>
                <label className="field">
                  <span>{t('grab.externalDepth')}</span>
                  <input className="input" type="number" min={0} max={5} value={externalDepth} style={{ direction: 'ltr', textAlign: 'end' }} onChange={(e) => setExternalDepth(Math.max(0, Math.min(5, Number(e.target.value) || 0)))} />
                </label>
              </div>
              <label className="check">
                <input type="checkbox" checked={sameDomainOnly} onChange={(e) => setSameDomainOnly(e.target.checked)} />
                {t('grab.sameDomain')}
              </label>
              <label className="check">
                <input type="checkbox" checked={ignorePopups} onChange={(e) => setIgnorePopups(e.target.checked)} />
                {t('grab.ignorePopups')}
              </label>

              <div className="opt-section-title">{t('grab.filters')}</div>
              <div className="opt-grid2">
                <label className="field">
                  <span>{t('grab.includeExt')}</span>
                  <input className="input" value={includeExtensions} placeholder="JPG, PNG" style={{ direction: 'ltr' }} onChange={(e) => setIncludeExtensions(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('grab.excludeExt')}</span>
                  <input className="input" value={excludeExtensions} placeholder="GIF" style={{ direction: 'ltr' }} onChange={(e) => setExcludeExtensions(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('grab.includeWild')}</span>
                  <input className="input" value={includeWildcards} placeholder="*setup*.exe" style={{ direction: 'ltr' }} onChange={(e) => setIncludeWildcards(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('grab.excludeWild')}</span>
                  <input className="input" value={excludeWildcards} placeholder="*-small.*" style={{ direction: 'ltr' }} onChange={(e) => setExcludeWildcards(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('grab.minSize')}</span>
                  <input className="input" type="number" min={0} value={minSize} style={{ direction: 'ltr', textAlign: 'end' }} onChange={(e) => setMinSize(Math.max(0, Number(e.target.value) || 0))} />
                </label>
                <label className="field">
                  <span>{t('grab.maxSize')}</span>
                  <input className="input" type="number" min={0} value={maxSize} style={{ direction: 'ltr', textAlign: 'end' }} onChange={(e) => setMaxSize(Math.max(0, Number(e.target.value) || 0))} />
                </label>
              </div>
            </div>
          ) : null}

          {step === 4 ? (
            <div className="stack grab-results">
              {crawling ? <div className="hint">{t('grab.crawling')}</div> : null}
              {result ? (
                <>
                  <div className="grab-summary">
                    {result.items.length} {t('grab.filesCount')} · {result.pagesScanned} {t('grab.pages')} · {selected.size} {t('grab.selected')}
                  </div>
                  {result.truncated ? <div className="note">{t('grab.truncated')}</div> : null}
                  {result.items.length === 0 ? <div className="hint">{t('grab.noResults')}</div> : null}
                  <div className="grab-tree">
                    {pagesBySource.map(([page, items]) => (
                      <div className="grab-group" key={page}>
                        <div className="grab-page" title={page}>
                          {page}
                        </div>
                        {items.map((item) => (
                          <label className="grab-item" key={item.url}>
                            <input type="checkbox" checked={selected.has(item.url)} onChange={() => toggle(item.url)} />
                            <span className="grab-ext">{item.extension || t('grab.file')}</span>
                            <span className="grab-url" title={item.url}>
                              {item.url}
                            </span>
                            <span className="grab-size">{item.size > 0 ? formatSize(item.size) : '—'}</span>
                          </label>
                        ))}
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
              {error ? <div className="note" style={{ color: '#ff8fa3' }}>{error}</div> : null}
            </div>
          ) : null}
        </div>

        <div className="popup-foot">
          <button type="button" className="btn" onClick={() => (step > 1 ? setStep(step - 1) : onClose())}>
            {step > 1 ? t('grab.back') : t('common.cancel')}
          </button>
          <span className="spacer" />
          {step < 3 ? (
            <button type="button" className="btn primary" onClick={() => setStep(step + 1)}>
              {t('grab.next')}
            </button>
          ) : null}
          {step === 3 ? (
            <button type="button" className="btn primary" onClick={() => void crawl()}>
              {t('grab.crawl')}
            </button>
          ) : null}
          {step === 4 ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={!result || result.items.length === 0}
                onClick={() => setSelected(new Set((result?.items ?? []).map((item) => item.url)))}
              >
                {t('grab.selectAll')}
              </button>
              <button type="button" className="btn primary" disabled={!result || selected.size === 0} onClick={() => void download()}>
                {t('grab.download')}
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
