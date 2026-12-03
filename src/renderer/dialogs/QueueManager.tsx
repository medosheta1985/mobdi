import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';

import { api } from '../api';
import { fitWidth } from '../columnFit';
import type { EngineSnapshot, QueueConfig, SchedulerTask } from '../api';
import { normalizePost } from '../../core/scheduler';
import { MAIN_QUEUE, SYNC_QUEUE, builtinQueueKey, normalizeQueueName, queuePendingJobs } from '../../core/queues';
import { formatEta, formatSize, formatSpeed } from '../format';
import { t } from '../i18n';
import { CloseIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';
import { QueueNameDialog } from './QueueNameDialog';

interface QueueManagerProps {
  snapshot: EngineSnapshot;
  onClose: () => void;
  onNotice: (text: string) => void;
  standalone?: boolean;
}

const ACTIONS: SchedulerTask['action'][] = ['startQueue', 'stopQueue'];

type QKey = 'name' | 'size' | 'status' | 'eta' | 'speed';

/** The queue's file grid, in the order the header and every row draw it. */
const QCOLUMNS: { key: QKey; label: string }[] = [
  { key: 'name', label: 'qman.colName' },
  { key: 'size', label: 'qman.colSize' },
  { key: 'status', label: 'qman.colStatus' },
  { key: 'eta', label: 'qman.colEta' },
  { key: 'speed', label: 'qman.colSpeed' },
];

/** A null width keeps the column flexible; the name column starts that way. */
const Q_WIDTHS: Record<QKey, number | null> = { name: null, size: 88, status: 104, eta: 84, speed: 92 };

/** Space a column needs besides its text. */
const Q_SPACE: Record<QKey, { chrome: number; min: number }> = {
  name: { chrome: 28, min: 140 },
  size: { chrome: 22, min: 66 },
  status: { chrome: 22, min: 80 },
  eta: { chrome: 22, min: 66 },
  speed: { chrome: 22, min: 66 },
};

function dayLabels(): string[] {
  const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  return rtl ? ['أحد', 'اثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت'] : ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function nextHour(): string {
  const now = new Date();
  return `${String((now.getHours() + 1) % 24).padStart(2, '0')}:00`;
}

function queueLabel(name: string): string {
  const key = builtinQueueKey(name);
  return key ? t(key) : name;
}

type Tab = 'schedule' | 'files';

/**
 * The scheduler window ("الجدولة"): the queues sit in a list on one side and the
 * selected queue is edited in two tabs — its scheduled tasks and the files
 * waiting in it — like a download manager's scheduling window.
 */
export function QueueManager({ snapshot, onClose, onNotice, standalone = false }: QueueManagerProps) {
  const [tab, setTab] = useState<Tab>('schedule');
  const [queue, setQueue] = useState(MAIN_QUEUE);
  const [newListOpen, setNewListOpen] = useState(false);
  const [action, setAction] = useState<SchedulerTask['action']>('startQueue');
  const [date, setDate] = useState(today);
  const [time, setTime] = useState(nextHour);
  const [recurrence, setRecurrence] = useState<SchedulerTask['recurrence']>('daily');
  const [days, setDays] = useState<number[]>([]);
  const [stopTime, setStopTime] = useState('');
  const [post, setPost] = useState(() => normalizePost());
  const [error, setError] = useState('');
  const [limitDraft, setLimitDraft] = useState<Record<string, number>>({});
  const [addPick, setAddPick] = useState('');
  const [filePick, setFilePick] = useState('');
  const [widths, setWidths] = useState<Record<QKey, number | null>>(Q_WIDTHS);
  const headRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const template = QCOLUMNS.map((column) =>
    widths[column.key] === null ? 'minmax(0, 1fr)' : `${widths[column.key]}px`,
  ).join(' ');

  /** The column's widest text (file name, size, …) sets its width. */
  const fitColumn = (key: QKey, index: number) => {
    const head = headRef.current?.children[index] ?? null;
    const rows = bodyRef.current?.querySelectorAll<HTMLElement>('.qman-trow') ?? [];
    const cells: HTMLElement[] = [];
    rows.forEach((row) => {
      const cell = row.children[index];
      if (cell instanceof HTMLElement) cells.push(cell);
    });
    const { chrome, min } = Q_SPACE[key];
    setWidths((current) => ({ ...current, [key]: fitWidth(head, cells, { chrome, min }) }));
  };

  /** Drag changes the width; a click without dragging fits it to the content. */
  const startResize = (event: ReactMouseEvent<HTMLSpanElement>, key: QKey, index: number) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = headRef.current?.children[index]?.getBoundingClientRect().width ?? 100;
    let moved = false;
    const move = (moveEvent: MouseEvent) => {
      const delta = (moveEvent.clientX - startX) * (document.documentElement.dir === 'rtl' ? -1 : 1);
      if (Math.abs(delta) >= 3) moved = true;
      if (!moved) return;
      setWidths((current) => ({ ...current, [key]: Math.max(56, Math.round(startWidth + delta)) }));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (!moved) fitColumn(key, index);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const queues = snapshot.queues ?? [];
  const jobQueues = useMemo(
    () => Array.from(new Set([...queues.map((item) => item.name), ...snapshot.jobs.map((job) => job.queue)])),
    [queues, snapshot.jobs],
  );
  const labels = dayLabels();
  const limiter: QueueConfig | undefined = queues.find((item) => item.name === queue);
  const autoResume = limiter?.autoResume !== false;
  const running = limiter?.running !== false;
  const onFinish = limiter?.onFinish ?? 'none';
  // The list holds the queue's unfinished work only: a completed download is
  // already in «المكتملة» and must not occupy a queue row.
  const queueJobs = queuePendingJobs(snapshot.jobs, queue);
  const otherJobs = snapshot.jobs.filter((job) => job.queue !== queue && job.status !== 'completed');
  const currentLimit = limitDraft[queue] ?? limiter?.limit ?? 4;
  const activeTask = filePick && queueJobs.some((job) => job.id === filePick) ? filePick : '';

  // The picked row follows the queue being looked at.
  useEffect(() => {
    setFilePick('');
  }, [queue]);

  const addTask = async () => {
    if (!/^\d{2}:\d{2}$/.test(time) || (recurrence === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
      setError(t('qman.invalid'));
      return;
    }
    setError('');
    try {
      await api.addScheduler({
        action,
        queue,
        time,
        date: recurrence === 'once' ? date : undefined,
        recurrence,
        days: recurrence === 'days' ? days : [],
        stopTime: stopTime || undefined,
        post,
        enabled: true,
      });
      onNotice(t('toast.schedAdded'));
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : t('qman.invalid'));
    }
  };

  const toggleDay = (day: number) =>
    setDays((current) => (current.includes(day) ? current.filter((item) => item !== day) : [...current, day]));

  const saveLimit = async () => {
    try {
      await api.setQueueConfig(queue, { limit: currentLimit });
      onNotice(t('qman.saved'));
    } catch (issue) {
      onNotice(issue instanceof Error ? issue.message : String(issue));
    }
  };

  /** Starts or stops just this queue, leaving the other queues alone. */
  const toggleRun = async () => {
    try {
      await api.setQueue(!running, queue);
      onNotice(running ? t('qman.stopped') : t('qman.started'));
    } catch (issue) {
      onNotice(issue instanceof Error ? issue.message : String(issue));
    }
  };

  const patchQueue = async (patch: Partial<QueueConfig>) => {
    try {
      await api.setQueueConfig(queue, patch);
      onNotice(t('qman.saved'));
    } catch (issue) {
      onNotice(issue instanceof Error ? issue.message : String(issue));
    }
  };

  /** "تنزيل الآن": the item starts at once, in the background, like a queue run. */
  const downloadNow = async (id: string) => {
    if (!id) return;
    try {
      await api.job(id, 'start', { queue: true });
    } catch (issue) {
      onNotice(issue instanceof Error ? issue.message : String(issue));
    }
  };

  const move = async (id: string, direction: 'up' | 'down') => {
    if (!id) return;
    try {
      await api.moveJob(id, direction);
    } catch (issue) {
      onNotice(issue instanceof Error ? issue.message : String(issue));
    }
  };

  const removeFile = async (id: string) => {
    if (!id) return;
    try {
      await api.job(id, 'options', { queue: MAIN_QUEUE });
      setFilePick('');
    } catch (issue) {
      onNotice(issue instanceof Error ? issue.message : String(issue));
    }
  };

  const createList = async (name: string) => {
    const clean = normalizeQueueName(name);
    if (!clean) return;
    try {
      await api.setQueueConfig(clean, { limit: 4 });
      setQueue(clean);
      onNotice(t('qman.saved'));
    } catch (issue) {
      onNotice(issue instanceof Error ? issue.message : String(issue));
    }
  };

  const removeList = async () => {
    if (queue === MAIN_QUEUE || queue === SYNC_QUEUE) return;
    if (!queues.some((item) => item.name === queue)) return;
    if (!window.confirm(t('qman.removeListConfirm').replace('{name}', queueLabel(queue)))) return;
    try {
      await api.removeQueue(queue);
      setQueue(MAIN_QUEUE);
      onNotice(t('qman.listRemoved'));
    } catch (issue) {
      onNotice(issue instanceof Error ? issue.message : String(issue));
    }
  };

  const canRemoveList = queue !== MAIN_QUEUE && queue !== SYNC_QUEUE && queues.some((item) => item.name === queue);

  const panel = (
    <div
      className={`popup qman${standalone ? ' standalone' : ''}`}
      role="dialog"
      aria-modal={standalone ? undefined : true}
      aria-label={t('qman.title')}
    >
      <div className="popup-head">
        <span className="head-ico">
          <BrandIcon />
        </span>
        <span className="popup-title">{t('qman.title')}</span>
        <div className="pw-controls">
          <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
            <CloseIcon size={12} />
          </button>
        </div>
      </div>

      <div className="qman-layout">
        <aside className="qman-side">
          <div className="qman-side-title">{t('qman.lists')}</div>
          {jobQueues.map((name) => (
            <button
              key={name}
              type="button"
              className={`qman-side-item${name === queue ? ' active' : ''}${
                queues.find((item) => item.name === name)?.running === false ? ' stopped' : ''
              }`}
              onClick={() => setQueue(name)}
            >
              <span className="qman-side-dot" aria-hidden="true" />
              <span className="qman-side-name">{queueLabel(name)}</span>
              <span className="qman-side-count">{queuePendingJobs(snapshot.jobs, name).length}</span>
            </button>
          ))}
          <div className="qman-side-foot">
            <button type="button" className="btn" onClick={() => setNewListOpen(true)}>
              ＋ {t('qman.newList')}
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={!canRemoveList}
              onClick={() => void removeList()}
            >
              {t('qman.removeList')}
            </button>
          </div>
        </aside>

        <section className="qman-main">
          <div className="pw-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'schedule'}
              className={`pw-tab${tab === 'schedule' ? ' active' : ''}`}
              onClick={() => setTab('schedule')}
            >
              {t('qman.scheduleTab')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'files'}
              className={`pw-tab${tab === 'files' ? ' active' : ''}`}
              onClick={() => setTab('files')}
            >
              {t('qman.filesTab')}
            </button>
          </div>

          <div className="pw-body">
            {tab === 'schedule' ? (
              <div className="stack">
                <div className="opt-grid3">
                  <label className="field">
                    <span>{t('sched.action')}</span>
                    <select className="input" value={action} onChange={(e) => setAction(e.target.value as SchedulerTask['action'])}>
                      {ACTIONS.map((item) => (
                        <option key={item} value={item}>
                          {t(`sched.${item}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>{t('qman.recurrence')}</span>
                    <select className="input" value={recurrence} onChange={(e) => setRecurrence(e.target.value as SchedulerTask['recurrence'])}>
                      <option value="once">{t('qman.once')}</option>
                      <option value="daily">{t('qman.daily')}</option>
                      <option value="days">{t('qman.days')}</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>{t('qman.startTime')}</span>
                    <input
                      className="input"
                      type="time"
                      value={time}
                      onChange={(e) => setTime(e.target.value)}
                      style={{ direction: 'ltr', textAlign: 'center' }}
                    />
                  </label>
                </div>

                <div className="opt-grid2">
                  <label className="field">
                    <span>{t('qman.startDate')}</span>
                    <input
                      className="input"
                      type="date"
                      value={date}
                      disabled={recurrence !== 'once'}
                      onChange={(e) => setDate(e.target.value)}
                      style={{ direction: 'ltr', textAlign: 'center' }}
                    />
                  </label>
                  <label className="field">
                    <span>{t('qman.stopTime')}</span>
                    <input
                      className="input"
                      type="time"
                      value={stopTime}
                      onChange={(e) => setStopTime(e.target.value)}
                      style={{ direction: 'ltr', textAlign: 'center' }}
                    />
                  </label>
                </div>

                {recurrence === 'days' ? (
                  <div className="day-row">
                    {labels.map((label, day) => (
                      <button
                        key={label}
                        type="button"
                        className={`day-chip${days.includes(day) ? ' active' : ''}`}
                        aria-pressed={days.includes(day)}
                        onClick={() => toggleDay(day)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="field">
                  <span>{t('qman.post')}</span>
                  <div className="opt-checks">
                    <label className="check">
                      <input type="checkbox" checked={post.retryFailed} onChange={(e) => setPost({ ...post, retryFailed: e.target.checked })} />
                      {t('qman.retryFailed')}
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={post.disconnect} onChange={(e) => setPost({ ...post, disconnect: e.target.checked })} />
                      {t('progress.completionDisconnect')}
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={post.exit} onChange={(e) => setPost({ ...post, exit: e.target.checked })} />
                      {t('progress.completionExit')}
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={post.shutdown} onChange={(e) => setPost({ ...post, shutdown: e.target.checked })} />
                      {t('progress.completionShutdown')}
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={post.sleep} onChange={(e) => setPost({ ...post, sleep: e.target.checked })} />
                      {t('progress.completionSleep')}
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={post.hibernate} onChange={(e) => setPost({ ...post, hibernate: e.target.checked })} />
                      {t('progress.completionHibernate')}
                    </label>
                  </div>
                </div>

                {error ? <div className="note" style={{ color: '#ff8fa3' }}>{error}</div> : null}

                <div className="opt-section-title">{t('qman.tasks')}</div>
                {snapshot.scheduler.length === 0 ? <div className="hint">{t('qman.emptyTasks')}</div> : null}
                {snapshot.scheduler.map((task) => (
                  <div className="sched-row" key={task.id}>
                    <span className="sched-time">{task.time}</span>
                    <span className="sched-action">{t(`sched.${task.action}`)}</span>
                    <span className="sched-days-text">
                      {task.queue ? queueLabel(task.queue) : queueLabel(MAIN_QUEUE)} ·{' '}
                      {task.recurrence === 'once'
                        ? task.date
                        : task.recurrence === 'days'
                          ? task.days.map((day) => labels[day]).join(', ')
                          : t('sched.everyDay')}
                      {task.stopTime ? ` → ${task.stopTime}` : ''}
                    </span>
                    <label className="check sched-toggle">
                      <input
                        type="checkbox"
                        checked={task.enabled}
                        onChange={(e) => void api.updateScheduler(task.id, { enabled: e.target.checked }).catch(() => {})}
                      />
                      {t('sched.enabled')}
                    </label>
                    <button
                      type="button"
                      className="x-btn"
                      aria-label={t('common.remove')}
                      onClick={() => void api.removeScheduler(task.id).catch(() => {})}
                    >
                      <CloseIcon size={11} />
                    </button>
                  </div>
                ))}

                <button type="button" className="btn primary" onClick={() => void addTask()}>
                  {t('qman.addTask')}
                </button>
              </div>
            ) : null}

            {tab === 'files' ? (
              <div className="stack">
                {/* The queue's own switch, auto-resume and "after the queue" action. */}
                <div className="qman-queue-bar">
                  <button type="button" className={`btn${running ? '' : ' primary'}`} onClick={() => void toggleRun()}>
                    {running ? t('qman.stopQueue') : t('qman.startQueue')}
                  </button>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={autoResume}
                      onChange={(e) => void patchQueue({ autoResume: e.target.checked })}
                    />
                    {t('qman.autoResume')}
                  </label>
                  <label className="qman-inline-field">
                    <span>{t('qman.onFinish')}</span>
                    <select
                      className="input"
                      value={onFinish}
                      onChange={(e) => void patchQueue({ onFinish: e.target.value as QueueConfig['onFinish'] })}
                    >
                      <option value="none">{t('qman.finish.none')}</option>
                      <option value="exit">{t('qman.finish.exit')}</option>
                      <option value="sleep">{t('qman.finish.sleep')}</option>
                      <option value="shutdown">{t('qman.finish.shutdown')}</option>
                    </select>
                  </label>
                </div>

                <div className="opt-grid2">
                  <label className="field">
                    <span>{t('qman.limit')}</span>
                    <div className="input-row">
                      <input
                        className="input"
                        type="number"
                        min={1}
                        max={10}
                        value={currentLimit}
                        style={{ direction: 'ltr', textAlign: 'end' }}
                        onChange={(e) =>
                          setLimitDraft({ ...limitDraft, [queue]: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })
                        }
                      />
                      <button type="button" className="btn primary" onClick={() => void saveLimit()}>
                        {t('common.apply')}
                      </button>
                    </div>
                  </label>
                  <label className="field">
                    <span>{t('qman.addItem')}</span>
                    <div className="input-row">
                      <select className="input" value={addPick} onChange={(e) => setAddPick(e.target.value)}>
                        <option value="">{t('qman.pickJob')}</option>
                        {otherJobs.map((job) => (
                          <option key={job.id} value={job.id}>
                            {job.filename} · {queueLabel(job.queue)}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn"
                        disabled={!addPick}
                        onClick={async () => {
                          if (!addPick) return;
                          await api.job(addPick, 'options', { queue }).catch(() => undefined);
                          setAddPick('');
                        }}
                      >
                        ＋ {t('common.add')}
                      </button>
                    </div>
                  </label>
                </div>

                <div className="qman-table">
                  <div className="qman-thead" ref={headRef} style={{ gridTemplateColumns: template }}>
                    {QCOLUMNS.map((column, index) => (
                      <span className="qman-col" key={column.key}>
                        <span className="qman-label">{t(column.label)}</span>
                        <span
                          className="qman-resize"
                          role="separator"
                          aria-orientation="vertical"
                          onMouseDown={(event) => startResize(event, column.key, index)}
                        />
                      </span>
                    ))}
                  </div>
                  <div className="qman-tbody" ref={bodyRef}>
                    {queueJobs.length === 0 ? <div className="hint">{t('qman.emptyFiles')}</div> : null}
                    {queueJobs.map((job) => (
                      <div
                        key={job.id}
                        role="row"
                        tabIndex={0}
                        className={`qman-trow${activeTask === job.id ? ' selected' : ''}`}
                        style={{ gridTemplateColumns: template }}
                        onClick={() => setFilePick(job.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') setFilePick(job.id);
                        }}
                      >
                        <span className="qman-name" title={job.filename}>
                          {job.filename}
                        </span>
                        <span className="qman-num">{formatSize(job.size)}</span>
                        <span className={`qman-status ${job.status}`}>{t(`job.${job.status}`)}</span>
                        <span className="qman-num">{formatEta(job.eta)}</span>
                        <span className="qman-num">{formatSpeed(job.speed)}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="qman-table-actions">
                  <button
                    type="button"
                    className="btn"
                    disabled={!activeTask}
                    onClick={() => void downloadNow(activeTask)}
                  >
                    {t('qman.downloadNow')}
                  </button>
                  <button
                    type="button"
                    className="btn icon"
                    title={t('qman.moveUp')}
                    aria-label={t('qman.moveUp')}
                    disabled={!activeTask}
                    onClick={() => void move(activeTask, 'up')}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn icon"
                    title={t('qman.moveDown')}
                    aria-label={t('qman.moveDown')}
                    disabled={!activeTask}
                    onClick={() => void move(activeTask, 'down')}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn icon danger"
                    title={t('qman.removeFrom')}
                    aria-label={t('qman.removeFrom')}
                    disabled={!activeTask}
                    onClick={() => void removeFile(activeTask)}
                  >
                    ✕
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </section>
      </div>

      <div className="popup-foot">
        <span className="spacer" />
        <button type="button" className="btn" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>

      {newListOpen ? (
        <QueueNameDialog
          title={t('qman.newList')}
          onSubmit={(name) => {
            setNewListOpen(false);
            void createList(name);
          }}
          onClose={() => setNewListOpen(false)}
        />
      ) : null}
    </div>
  );

  if (standalone) return panel;
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      {panel}
    </div>
  );
}
