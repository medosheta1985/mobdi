import { useEffect, useRef, useState } from 'react';

import { CATEGORIES } from '../../core/categories';
import { planDuplicateAnswer, resolveDuplicateRule, type DuplicateChoice, type DuplicateRule } from '../../core/duplicates';
import { isStreamUrl } from '../../core/streams';
import { isKnownVideoPage } from '../../core/video-page';
import { api, copyText, isDesktop, minimizeWindow, rememberDuplicateRule } from '../api';
import type { DuplicateCheck, JobInit, ProbeResult, StreamProbe, VideoProbe } from '../api';
import { DuplicateDialog } from './DuplicateDialog';
import { fileNameOf, folderOf, formatSize } from '../format';
import { withQualityTag } from '../../core/filename';
import { t } from '../i18n';
import { CloseIcon, CopyIcon, DownloadIcon, FolderIcon, LinkIcon, MinimizeIcon, PlusIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';

interface FileInfoDialogProps {
  mode: 'new' | 'refresh';
  initialUrl: string;
  /** Filename suggested by the browser bridge, if any. */
  initialFilename?: string;
  /** Audio URL of a video-only rendition (YouTube adaptive); enables FFmpeg muxing. */
  initialAudioUrl?: string;
  initialFormat?: 'mp4' | 'mkv';
  /** Quality chosen in the extension's menu; the dialog starts on it. */
  initialQuality?: string;
  defaultDir: string;
  categoryDirs: Record<string, string>;
  /** Remembered duplicate answer from Options -> Downloads. */
  duplicateRule: DuplicateRule;
  customCategories: string[];
  queues: string[];
  onClose: () => void;
  onAdd: (init: JobInit) => Promise<void>;
  onRemember: (category: string, dir: string) => Promise<void>;
  onRefresh: (url: string) => Promise<void>;
  onAddCategory: (name: string) => void;
  onAddQueue: (name: string) => void;
  onDesktopOnly: () => void;
  /** Surfaces the existing progress window when the link is already downloading. */
  onViewJob: (jobId: string) => void;
}

const URL_PATTERN = /^https?:\/\/\S+$/i;

export function FileInfoDialog({
  mode,
  initialUrl,
  initialFilename,
  initialAudioUrl,
  initialFormat,
  initialQuality,
  defaultDir,
  categoryDirs,
  duplicateRule,
  customCategories,
  queues,
  onClose,
  onAdd,
  onRemember,
  onRefresh,
  onAddCategory,
  onAddQueue,
  onDesktopOnly,
  onViewJob,
}: FileInfoDialogProps) {
  const [url, setUrl] = useState(initialUrl);
  const [filename, setFilename] = useState(initialFilename ?? '');
  const [dir, setDir] = useState(categoryDirs.other ?? defaultDir);
  const [category, setCategory] = useState('other');
  const [description, setDescription] = useState('');
  const [queue, setQueue] = useState('main');
  const [remember, setRemember] = useState(false);
  const [info, setInfo] = useState<ProbeResult | null>(null);
  const [stream, setStream] = useState<StreamProbe | null>(null);
  const [quality, setQuality] = useState('');
  const [format, setFormat] = useState<'mp4' | 'mkv'>(initialFormat ?? 'mp4');
  // Site video (YouTube, Facebook, TikTok, …): qualities, audio and captions.
  const [video, setVideo] = useState<VideoProbe | null>(null);
  const [videoChoice, setVideoChoice] = useState('');
  // The caption track to embed in the file: one language, picked here from a
  // dropdown rather than in the browser button's menu.
  const [videoSub, setVideoSub] = useState('');
  const [videoError, setVideoError] = useState<string | null>(null);
  const [videoProbing, setVideoProbing] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeFailed, setProbeFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<DuplicateCheck | null>(null);
  // The prompt stays visible while the chosen answer runs, and reports why it
  // could not run instead of looking like a dead window.
  const [dupBusy, setDupBusy] = useState(false);
  const [dupError, setDupError] = useState<string | null>(null);
  const pendingStart = useRef(true);
  // A name suggested by the browser is kept even after the probe answers.
  const nameTouched = useRef(Boolean(initialFilename));
  const dirTouched = useRef(false);

  const chooseCategory = (next: string) => {
    setCategory(next);
    if (!dirTouched.current) setDir(categoryDirs[next] ?? defaultDir);
  };

  /**
   * Loads a probe into the panel, keeping the quality the extension's menu sent
   * (the user already clicked it) and falling back to the best one.
   */
  const applyVideoProbe = (probe: VideoProbe) => {
    const chosen = probe.formats.find((item) => item.id === initialQuality) ?? probe.formats[0] ?? null;
    setVideo(probe);
    setVideoChoice(chosen?.id ?? '');
    setVideoSub('');
    // A video always belongs to the video category, so it lands in the video
    // folder instead of the download root.
    setCategory('video');
    if (!dirTouched.current) setDir(categoryDirs.video ?? defaultDir);
    return chosen;
  };

  useEffect(() => {
    if (mode !== 'new') return;
    const value = url.trim();
    // A video-only YouTube rendition has no metadata to probe: the panel already
    // knows the quality, and the audio URL is muxed by FFmpeg once confirmed.
    // Subtitle tracks are plain WebVTT text with nothing to probe either.
    if (initialAudioUrl || /\.(vtt|srt)$/i.test(initialFilename ?? '')) {
      setInfo(null);
      setStream(null);
      setVideo(null);
      setCategory('video');
      if (!dirTouched.current) setDir(categoryDirs.video ?? defaultDir);
      setProbeFailed(false);
      setProbing(false);
      return;
    }
    if (!URL_PATTERN.test(value)) {
      setInfo(null);
      setStream(null);
      setVideo(null);
      setVideoError(null);
      setProbeFailed(false);
      return;
    }
    // A watch page (YouTube, Facebook, TikTok, …) is not a file: ask the video
    // resolver for its qualities, audio and subtitles instead of downloading HTML.
    if (isKnownVideoPage(value)) {
      setInfo(null);
      setStream(null);
      setProbeFailed(false);
      let cancelled = false;
      setVideoProbing(true);
      const timer = setTimeout(async () => {
        try {
          const probe = await api.probeVideo(value);
          if (cancelled) return;
          const chosen = applyVideoProbe(probe);
          setVideoError(null);
          if (!nameTouched.current) {
            setFilename(withQualityTag(`${probe.title}.${chosen?.kind === 'audio' ? 'mp3' : format}`, chosen?.kind === 'audio' ? '' : chosen?.label));
          }
        } catch (error) {
          if (cancelled) return;
          setVideo(null);
          setVideoError(error instanceof Error ? error.message : String(error));
        } finally {
          if (!cancelled) setVideoProbing(false);
        }
      }, 450);
      return () => {
        cancelled = true;
        clearTimeout(timer);
        setVideoProbing(false);
      };
    }
    setVideo(null);
    setVideoError(null);
    if (isStreamUrl(value)) {
      setInfo(null);
      setProbing(true);
      let stopped = false;
      const timer = setTimeout(async () => {
        try {
          const probe = await api.probeStream(value);
          if (stopped) return;
          setStream(probe);
          setProbeFailed(false);
          if (!nameTouched.current) {
            const base = decodeURIComponent(value.split('/').pop() ?? 'video').replace(/\.(m3u8|mpd)$/i, '').replace(/\.[a-z0-9]{1,5}$/i, '') || 'video';
            setFilename(`${base}.${format}`);
          }
        } catch {
          if (stopped) return;
          setStream(null);
          setProbeFailed(true);
        } finally {
          if (!stopped) setProbing(false);
        }
      }, 450);
      return () => {
        stopped = true;
        clearTimeout(timer);
        setProbing(false);
      };
    }
    setStream(null);
    let cancelled = false;
    setProbing(true);
    const timer = setTimeout(async () => {
      try {
        const result = await api.probe(value);
        if (cancelled) return;
        setInfo(result);
        setProbeFailed(false);
        if (!nameTouched.current) setFilename(result.filename);
        setCategory((current) => (current === 'other' ? result.category : current));
        if (!dirTouched.current) setDir(categoryDirs[result.category] ?? defaultDir);
        // An HTML page is not a file: any site with a player is offered as a
        // video instead of downloading the page itself.
        if (/text\/html/i.test(result.contentType ?? '')) {
          try {
            const probe = await api.probeVideo(value);
            if (cancelled) return;
            const chosen = applyVideoProbe(probe);
            if (!nameTouched.current) {
              setFilename(withQualityTag(`${probe.title}.${chosen?.kind === 'audio' ? 'mp3' : format}`, chosen?.kind === 'audio' ? '' : chosen?.label));
            }
          } catch {
            /* keep the plain file information */
          }
        }
      } catch {
        if (cancelled) return;
        setInfo(null);
        // A page, not a file: let the video resolver try every quality instead
        // of reporting a dead link.
        try {
          const probe = await api.probeVideo(value);
          if (cancelled) return;
          const chosen = applyVideoProbe(probe);
          if (!nameTouched.current) {
            setFilename(withQualityTag(`${probe.title}.${chosen?.kind === 'audio' ? 'mp3' : format}`, chosen?.kind === 'audio' ? '' : chosen?.label));
          }
          setProbeFailed(false);
        } catch {
          if (cancelled) return;
          setProbeFailed(true);
        }
      } finally {
        if (!cancelled) setProbing(false);
      }
    }, 550);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      setProbing(false);
    };
  }, [url, mode]);

  // A watch page has no file to fetch: until the resolver has listed its
  // qualities, downloading it would save an HTML page under a video name.
  const videoPageBlocked =
    mode === 'new' && isKnownVideoPage(url.trim()) && !video;

  const browseFile = async () => {
    const result = await api.pick('file', `${dir}\\${filename || 'download.bin'}`).catch(() => null);
    if (!result) {
      onDesktopOnly();
      return;
    }
    if (result.unsupported || !result.path) {
      onDesktopOnly();
      return;
    }
    setDir(folderOf(result.path));
    setFilename(fileNameOf(result.path));
    nameTouched.current = true;
    dirTouched.current = true;
  };

  const browseDir = async () => {
    const result = await api.pick('dir', dir).catch(() => null);
    if (!result || result.unsupported || !result.path) {
      onDesktopOnly();
      return;
    }
    setDir(result.path);
    dirTouched.current = true;
  };

  /** Opens the file that the duplicate check found, without downloading it again. */
  const openExisting = async (target: string) => {
    try {
      await api.reveal(target, 'open');
    } catch {
      onDesktopOnly();
    }
  };

  /** Adds the download; returns the error message, or null when it was added. */
  const submit = async (
    startNow: boolean,
    allowDuplicate = false,
    duplicateAction?: 'rename' | 'overwrite',
    target?: { dir: string; filename: string },
  ): Promise<string | null> => {
    const value = url.trim();
    if (!URL_PATTERN.test(value)) {
      setError(t('fileInfo.invalidUrl'));
      return t('fileInfo.invalidUrl');
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === 'refresh') {
        await onRefresh(value);
      } else if (!allowDuplicate) {
        // Duplicate guard by link and by target name/path.
        const check = await api
          .duplicateCheck({ url: value, dir: dir.trim() || undefined, filename: filename.trim() || undefined })
          .catch(() => null);
        if (check?.active) {
          onViewJob(check.active.id);
          onClose();
          return null;
        }
        if (check && (check.existing || check.completed || check.recorded)) {
          // A remembered rule runs without asking; otherwise show "ملف مكرر".
          const rule = resolveDuplicateRule(duplicateRule);
          if (rule === 'ask') {
            pendingStart.current = startNow;
            setDupError(null);
            setConflict(check);
            return null;
          }
          const plan = planDuplicateAnswer(rule, check);
          if (plan.kind === 'open') {
            await openExisting(plan.path);
            onClose();
            return null;
          }
          if (plan.kind === 'resume') {
            await api.job(plan.jobId, 'resume');
            onClose();
            return null;
          }
          if (plan.kind === 'add') await createJob(value, startNow, false, plan.action, plan);
          return null;
        }
        await createJob(value, startNow, false);
      } else {
        await createJob(value, startNow, true, duplicateAction, target);
      }
      if (mode === 'refresh') onClose();
      return null;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      return message;
    } finally {
      setBusy(false);
    }
  };

  /**
   * Remembers the answer for later and carries the chosen rule out at once.
   * The prompt waits with a progress line and, if the add fails, shows the
   * reason in place instead of closing as if the click was ignored.
   */
  const resolveConflict = async (choice: DuplicateChoice, rememberChoice: boolean) => {
    const current = conflict;
    if (!current) return;
    setDupBusy(true);
    setDupError(null);
    try {
      if (rememberChoice) await rememberDuplicateRule(choice).catch(() => undefined);
      const plan = planDuplicateAnswer(choice, current);
      if (plan.kind === 'open') {
        await openExisting(plan.path);
        setConflict(null);
        onClose();
        return;
      }
      // The file is already partly on disk: resume that very download instead
      // of adding a second job that would start it over.
      if (plan.kind === 'resume') {
        await api.job(plan.jobId, 'resume');
        setConflict(null);
        onClose();
        return;
      }
      if (plan.kind !== 'add') {
        setConflict(null);
        return;
      }
      // The plan's dir/filename are the decided target (numbered name for a
      // rename, the existing file itself for an overwrite), so hand them to the
      // engine instead of the fields, which may still hold an empty or stale name.
      const message = await submit(pendingStart.current, true, plan.action, plan);
      if (message) {
        setDupError(message);
        return;
      }
      setConflict(null);
    } catch (err) {
      setDupError(err instanceof Error ? err.message : String(err));
    } finally {
      setDupBusy(false);
    }
  };

  /** Creates the job once the duplicate check has been cleared. */
  const createJob = async (
    value: string,
    startNow: boolean,
    allowDuplicate: boolean,
    duplicateAction?: 'rename' | 'overwrite',
    target?: { dir: string; filename: string },
  ) => {
    const targetDir = target?.dir?.trim() || dir.trim() || undefined;
    const targetName = target?.filename?.trim() || filename.trim() || undefined;
    const chosen = video?.formats.find((item) => item.id === videoChoice) ?? video?.formats[0] ?? null;
    if (video && chosen) {
      // The written file must carry the extension of the chosen rendition.
      const ext = chosen.kind === 'audio' ? 'mp3' : format;
      const videoName = targetName ? targetName.replace(/\.[a-z0-9]{1,5}$/i, `.${ext}`) : undefined;
      await api.addVideo({
        url: value,
        formatId: chosen.id,
        kind: chosen.kind,
        ext,
        title: video.title,
        label: chosen.label,
        subtitles: videoSub ? [videoSub] : [],
        size: chosen.size,
        filename: videoName,
        dir: targetDir,
        queue,
        startNow,
        defer: !startNow,
        allowDuplicate,
        duplicateAction,
      });
      if (remember && targetDir) await onRemember('video', targetDir);
      onClose();
      return;
    }
    if (stream || initialAudioUrl) {
      await api.addStream({
        url: value,
        filename: targetName,
        dir: targetDir,
        format,
        ...(initialAudioUrl ? { kind: 'direct' as const, audioUrl: initialAudioUrl } : {}),
        variantUrl: quality || undefined,
        queue,
        startNow,
        defer: !startNow,
        allowDuplicate,
        duplicateAction,
      });
      if (remember && targetDir) await onRemember('video', targetDir);
    } else {
      await onAdd({
        url: value,
        filename: targetName,
        dir: targetDir,
        category,
        description: description.trim(),
        startNow,
        queue,
        defer: !startNow,
        allowDuplicate,
        duplicateAction,
        maxConnections: undefined,
      });
      if (remember && targetDir) await onRemember(category, targetDir);
    }
    onClose();
  };

  const categories = [...CATEGORIES.map((item) => ({ id: item.id, label: t(`category.${item.id}`) })), ...customCategories.map((name) => ({ id: name, label: name }))];
  const categoryLabel = categories.find((item) => item.id === category)?.label ?? category;
  const savePath = dir ? `${dir.replace(/[\\/]+$/, '')}\\${filename}` : filename;
  const editSavePath = (value: string) => {
    nameTouched.current = true;
    dirTouched.current = true;
    const index = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'));
    if (index > 0) {
      setDir(value.slice(0, index));
      setFilename(value.slice(index + 1));
    } else {
      setFilename(value);
    }
  };

  // The duplicate prompt replaces the panel inside the same overlay, so the
  // window always shows one dialog and never stacks a second click surface.
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && !conflict && onClose()}>
      <div
        className="popup dialog-fileinfo"
        style={conflict ? { display: 'none' } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'refresh' ? t('fileInfo.refreshTitle') : t('fileInfo.title')}
      >
        <div className="popup-head">
          <span className="head-ico">
            <BrandIcon />
          </span>
          <span className="popup-title">
            {mode === 'refresh' ? t('fileInfo.refreshTitle') : t('fileInfo.title')}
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
            <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
              <CloseIcon size={12} />
            </button>
          </div>
        </div>

        <div className="popup-body">
          <div className="field">
            <label htmlFor="fio-url">URL</label>
            <div className="input-row">
              <LinkIcon size={14} style={{ color: '#7fd7ff', flex: 'none' }} />
              <input
                id="fio-url"
                className="input"
                value={url}
                autoFocus
                spellCheck={false}
                placeholder="https://example.com/file.zip"
                style={{ direction: 'ltr' }}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submit(true);
                }}
              />
              <button
                type="button"
                className="copy-btn"
                title={t('common.copyLink')}
                aria-label={t('common.copyLink')}
                disabled={!url}
                onClick={() => copyText(url)}
              >
                <CopyIcon size={13} />
              </button>
            </div>
          </div>

          {mode === 'new' ? (
            <>
              <div className="cat-line">
                <label htmlFor="fio-cat" style={{ fontSize: 11.5, color: 'var(--text-mute)' }}>
                  {t('fileInfo.category')}
                </label>
                <select
                  id="fio-cat"
                  className="input"
                  value={category}
                  onChange={(event) => chooseCategory(event.target.value)}
                >
                  {categories.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="add-cat"
                  title={t('fileInfo.addCategory')}
                  onClick={() => {
                    const name = window.prompt(t('fileInfo.addCategoryPrompt'));
                    if (name && name.trim()) {
                      onAddCategory(name.trim());
                      chooseCategory(name.trim());
                    }
                  }}
                >
                  <PlusIcon size={14} />
                </button>
                <span className="size-badge" title={t('fileInfo.size')}>
                  <span className="size-ico">
                    <DownloadIcon size={11} />
                  </span>
                  {probing || videoProbing
                    ? t('fileInfo.probing')
                    : video
                      ? video.formats.find((item) => item.id === videoChoice)?.size
                        ? formatSize(video.formats.find((item) => item.id === videoChoice)!.size)
                        : `${video.formats.length} ${t('fileInfo.streamQualities')}`
                      : stream
                      ? `${stream.variants.filter((variant) => variant.kind === 'video').length} ${t('fileInfo.streamQualities')}`
                      : info && info.size > 0
                        ? formatSize(info.size)
                        : '—'}
                </span>
              </div>

              {video ? (
                <div className="stream-panel">
                  <div className="stream-head">
                    <span className="stream-badge">VIDEO</span>
                    <span className="stream-title" title={video.title}>
                      {video.title}
                    </span>
                    {video.uploader ? <span className="stream-warn">{video.uploader}</span> : null}
                  </div>
                  {/* The quality list lives in the browser button's menu; the
                      dialog only shows the one that was picked, with its size. */}
                  <label className="field" style={{ marginTop: 8 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-mute)' }}>{t('fileInfo.videoQuality')}</span>
                    <select
                      className="input"
                      value={videoChoice}
                      onChange={(event) => {
                        const item = video.formats.find((entry) => entry.id === event.target.value);
                        setVideoChoice(event.target.value);
                        if (item && !nameTouched.current) {
                          setFilename((current) =>
                            withQualityTag(
                              current.replace(/\.[a-z0-9]{1,5}$/i, `.${item.kind === 'audio' ? 'mp3' : format}`),
                              item.kind === 'audio' ? '' : item.label,
                            ),
                          );
                        }
                      }}
                    >
                      {video.formats.map((item) => (
                        <option key={`${item.id}-${item.label}`} value={item.id}>
                          {[item.label, item.sizeLabel].filter(Boolean).join(' · ')}
                        </option>
                      ))}
                    </select>
                  </label>
                  {video.subtitles.filter((track) => track.code && track.code !== 'live_chat').length > 0 ? (
                    <label className="field" style={{ marginTop: 8 }}>
                      <span style={{ fontSize: 11.5, color: 'var(--text-mute)' }}>{t('fileInfo.videoSubtitles')}</span>
                      <select
                        className="input"
                        value={videoSub}
                        title={t('fileInfo.videoSubsHint')}
                        onChange={(event) => setVideoSub(event.target.value)}
                      >
                        <option value="">{t('fileInfo.videoNoSubtitles')}</option>
                        {video.subtitles
                          .filter((track) => track.code && track.code !== 'live_chat')
                          .map((track) => (
                            <option key={track.code} value={track.code}>
                              {track.name}
                              {track.auto ? ` · ${t('fileInfo.videoSubsAuto')}` : ''}
                            </option>
                          ))}
                      </select>
                    </label>
                  ) : null}
                  <div className="opt-grid2" style={{ marginTop: 8 }}>
                    <label className="field">
                      <span>{t('fileInfo.streamFormat')}</span>
                      <select
                        className="input"
                        value={format}
                        disabled={video.formats.find((item) => item.id === videoChoice)?.kind === 'audio'}
                        onChange={(event) => {
                          const next = event.target.value as 'mp4' | 'mkv';
                          setFormat(next);
                          if (!nameTouched.current) {
                            setFilename((current) => current.replace(/\.(mp4|mkv)$/i, `.${next}`));
                          }
                        }}
                      >
                        <option value="mp4">MP4</option>
                        <option value="mkv">MKV</option>
                      </select>
                    </label>
                  </div>
                </div>
              ) : videoProbing ? (
                <div className="note">{t('fileInfo.videoReading')}</div>
              ) : videoError ? (
                <div className="error-line">
                  {t('fileInfo.videoFailed')}
                  {/* The resolver's own words: "Sign in to confirm you're not a
                      bot", "This live event will begin in …", a dead link. A
                      generic sentence would hide every one of them. */}
                  <div className="note">{videoError}</div>
                </div>
              ) : null}

              {stream ? (
                <div className="stream-panel">
                  <div className="stream-head">
                    <span className="stream-badge">{stream.kind.toUpperCase()}</span>
                    <span className="stream-title">{t('fileInfo.streamDetected')}</span>
                    {stream.live ? <span className="stream-warn">{t('fileInfo.streamLive')}</span> : null}
                  </div>
                  <div className="opt-grid2" style={{ marginTop: 8 }}>
                    <label className="field">
                      <span>{t('fileInfo.streamQuality')}</span>
                      <select className="input" value={quality} onChange={(event) => setQuality(event.target.value)}>
                        <option value="">{t('fileInfo.streamBest')}</option>
                        {stream.variants
                          .filter((variant) => variant.kind === 'video')
                          .map((variant) => (
                            <option key={variant.id} value={variant.id}>
                              {variant.label}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>{t('fileInfo.streamFormat')}</span>
                      <select
                        className="input"
                        value={format}
                        onChange={(event) => {
                          const next = event.target.value as 'mp4' | 'mkv';
                          setFormat(next);
                          if (!nameTouched.current) setFilename((current) => current.replace(/\.(mp4|mkv)$/i, `.${next}`));
                        }}
                      >
                        <option value="mp4">MP4</option>
                        <option value="mkv">MKV</option>
                      </select>
                    </label>
                  </div>
                </div>
              ) : null}

              <div className="field">
                <label htmlFor="fio-name">{t('fileInfo.saveAs')}</label>
                <div className="input-row">
                  <input
                    id="fio-name"
                    className="input"
                    value={savePath}
                    placeholder="C:\\Downloads\\file.zip"
                    style={{ direction: 'ltr' }}
                    onChange={(event) => editSavePath(event.target.value)}
                  />
                  <button
                    type="button"
                    className="btn icon"
                    title={t('common.browse')}
                    onClick={browseFile}
                    aria-label={t('common.browse')}
                  >
                    <FolderIcon size={14} />
                  </button>
                </div>
              </div>

              <label className="check" style={{ paddingInlineStart: 95 }}>
                <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
                {t('fileInfo.rememberPathPrefix')} “{categoryLabel}”
              </label>

              <div className="field">
                <label htmlFor="fio-dir">{t('fileInfo.directory')}</label>
                <div className="input-row">
                  <input
                    id="fio-dir"
                    className="input"
                    value={dir}
                    style={{ direction: 'ltr' }}
                    onChange={(event) => {
                      dirTouched.current = true;
                      setDir(event.target.value);
                    }}
                  />
                  <button
                    type="button"
                    className="btn icon"
                    title={t('common.browse')}
                    onClick={browseDir}
                    aria-label={t('common.browse')}
                  >
                    <FolderIcon size={14} />
                  </button>
                </div>
              </div>

              <div className="field">
                <label htmlFor="fio-desc">{t('fileInfo.description')}</label>
                <input
                  id="fio-desc"
                  className="input desc-input"
                  value={description}
                  placeholder={t('fileInfo.descriptionPlaceholder')}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="fio-queue">{t('fileInfo.queue')}</label>
                <select
                  id="fio-queue"
                  className="input"
                  value={queue}
                  onChange={(event) => {
                    if (event.target.value === '__new') {
                      const name = window.prompt(t('sidebar.addQueuePrompt'));
                      if (name && name.trim()) {
                        onAddQueue(name.trim());
                        setQueue(name.trim());
                      }
                      return;
                    }
                    setQueue(event.target.value);
                  }}
                >
                  <option value="main">{t('sidebar.mainQueue')}</option>
                  <option value="sync">{t('sidebar.syncQueue')}</option>
                  {queues
                    .filter((item) => item !== 'main' && item !== 'sync')
                    .map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  <option value="__new">{t('fileInfo.newQueue')}</option>
                </select>
              </div>

              {probeFailed && !video ? <div className="error-line">{t('fileInfo.connectionError')}</div> : null}
              {error ? <div className="error-line">{error}</div> : null}
            </>
          ) : (
            <>
              <div className="note">{t('fileInfo.refreshNote')}</div>
              {error ? <div className="error-line" style={{ paddingInlineStart: 0 }}>{error}</div> : null}
            </>
          )}
        </div>

        <div className="popup-foot">
          {mode === 'new' ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy || videoPageBlocked}
                onClick={() => void submit(false)}
              >
                {t('fileInfo.downloadLater')}
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy || videoPageBlocked}
                onClick={() => void submit(true)}
              >
                {t('fileInfo.start')}
              </button>
              <button type="button" className="btn" onClick={onClose}>
                {t('common.cancel')}
              </button>
            </>
          ) : (
            <>
              <span className="spacer" />
              <button type="button" className="btn" onClick={onClose}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void submit(true)}>
                {t('progress.resumeBtn')}
              </button>
            </>
          )}
        </div>
      </div>

      {conflict ? (
        <DuplicateDialog
          conflict={conflict}
          remembered={resolveDuplicateRule(duplicateRule)}
          busy={dupBusy}
          error={dupError}
          onResolve={(choice, rememberChoice) => void resolveConflict(choice, rememberChoice)}
          onCancel={() => {
            if (dupBusy) return;
            setConflict(null);
            setDupError(null);
          }}
        />
      ) : null}
    </div>
  );
}
