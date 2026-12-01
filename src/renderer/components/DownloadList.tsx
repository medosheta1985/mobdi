import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';

import { CATEGORIES, getCategory } from '../../core/categories';
import type { DownloadJob } from '../api';
import type { JobStatus } from '../../core/types';
import { fitWidth } from '../columnFit';
import { formatSize, formatSpeed, percentOf } from '../format';
import { t } from '../i18n';
import {
  ArchiveIcon,
  ChipIcon,
  DocIcon,
  DotIcon,
  FilmIcon,
  MusicIcon,
} from './Icons';
import type { ColumnVisibility } from './MenuBar';

interface DownloadListProps {
  jobs: DownloadJob[];
  selected: string[];
  columns: ColumnVisibility;
  onSelect: (id: string, additive: boolean) => void;
  /** Whole selection from a mouse drag over the grid. */
  onSelectMany: (ids: string[]) => void;
  onOpen: (job: DownloadJob) => void;
  onContext: (job: DownloadJob, x: number, y: number) => void;
}

type ColumnKey = 'name' | 'size' | 'status' | 'progress' | 'speed';

/** The grid's columns, in the order the header and every row draw them. */
const COLUMNS: { key: ColumnKey; label: string }[] = [
  { key: 'name', label: 'table.name' },
  { key: 'size', label: 'table.size' },
  { key: 'status', label: 'table.status' },
  { key: 'progress', label: 'table.progress' },
  { key: 'speed', label: 'table.speed' },
];

/** A null width keeps the column flexible; the name column starts that way. */
const DEFAULT_WIDTHS: Record<ColumnKey, number | null> = {
  name: null,
  size: 92,
  status: 118,
  progress: 190,
  speed: 86,
};

/** Space a column needs besides its text: icon, pill padding, progress bar. */
const FIT_SPACE: Record<ColumnKey, { chrome: number; min: number }> = {
  name: { chrome: 40, min: 140 },
  size: { chrome: 24, min: 70 },
  status: { chrome: 32, min: 90 },
  progress: { chrome: 88, min: 130 },
  speed: { chrome: 24, min: 70 },
};

const CATEGORY_ICONS: Record<string, JSX.Element> = {
  music: <MusicIcon size={14} />,
  video: <FilmIcon size={14} />,
  programs: <ChipIcon size={14} />,
  documents: <DocIcon size={14} />,
  compressed: <ArchiveIcon size={14} />,
  other: <DotIcon size={10} />,
};

/** Drags shorter than this stay a plain click on the row. */
const DRAG_THRESHOLD = 5;

interface DragState {
  startX: number;
  startY: number;
  additive: boolean;
  /** Selection that a Ctrl/Shift drag adds to. */
  base: string[];
  active: boolean;
}

interface Marquee {
  left: number;
  top: number;
  width: number;
  height: number;
}

function statusClass(status: JobStatus): string {
  return status;
}

function barColor(job: DownloadJob): string {
  if (job.status === 'completed') return 'var(--green)';
  if (job.status === 'failed') return 'var(--rose)';
  if (job.status === 'paused') return 'var(--amber)';
  if (job.status === 'queued') return 'var(--violet)';
  return 'var(--cyan)';
}

function overlaps(a: DOMRect, box: { left: number; top: number; right: number; bottom: number }): boolean {
  return a.left < box.right && a.right > box.left && a.top < box.bottom && a.bottom > box.top;
}

export function DownloadList({
  jobs,
  selected,
  columns,
  onSelect,
  onSelectMany,
  onOpen,
  onContext,
}: DownloadListProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  // A drag that selected rows must not also fire the row's click handler.
  const skipClick = useRef(false);
  const [marquee, setMarquee] = useState<Marquee | null>(null);

  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [widths, setWidths] = useState<Record<ColumnKey, number | null>>(DEFAULT_WIDTHS);

  const sorted = useMemo(() => {
    if (!sort) return jobs;
    const key = sort.key;
    const dir = sort.dir;
    return [...jobs].sort((left, right) => {
      let a: string | number;
      let b: string | number;
      switch (key) {
        case 'name':
          a = left.filename;
          b = right.filename;
          break;
        case 'size':
          a = left.size;
          b = right.size;
          break;
        case 'status':
          a = left.status;
          b = right.status;
          break;
        case 'progress':
          a = left.size > 0 ? left.downloaded / left.size : 0;
          b = right.size > 0 ? right.downloaded / right.size : 0;
          break;
        case 'speed':
          a = left.speed;
          b = right.speed;
          break;
        default:
          return 0;
      }
      if (typeof a === 'string' || typeof b === 'string') {
        return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }) * dir;
      }
      return (a - b) * dir;
    });
  }, [jobs, sort]);

  const toggleSort = (key: string) => {
    setSort((current) => {
      if (!current || current.key !== key) return { key, dir: 1 };
      return { key, dir: current.dir === 1 ? -1 : 1 };
    });
  };

  const sortIndicator = (key: string) => (sort?.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : '');

  const visible = COLUMNS.filter(
    (column) => column.key === 'name' || columns[column.key as Exclude<ColumnKey, 'name'>],
  );
  const template = visible.map((column) =>
    widths[column.key] === null ? 'minmax(0, 1fr)' : `${widths[column.key]}px`,
  );
  const style = { '--cols': template.join(' ') } as CSSProperties;

  /** The column's widest text (name, size, …) sets its width. */
  const fitColumn = (key: ColumnKey, index: number) => {
    const head = headRef.current?.children[index] ?? null;
    const rows = bodyRef.current?.querySelectorAll<HTMLElement>('.dl-row') ?? [];
    const cells: HTMLElement[] = [];
    rows.forEach((row) => {
      const cell = row.children[index];
      if (cell instanceof HTMLElement) cells.push(cell);
    });
    const { chrome, min } = FIT_SPACE[key];
    setWidths((current) => ({ ...current, [key]: fitWidth(head, cells, { chrome, min }) }));
  };

  /** Drag changes the width; a click without dragging fits it to the content. */
  const startResize = (event: MouseEvent<HTMLSpanElement>, key: ColumnKey, index: number) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = headRef.current?.children[index]?.getBoundingClientRect().width ?? 120;
    let moved = false;
    const move = (moveEvent: globalThis.MouseEvent) => {
      const delta = (moveEvent.clientX - startX) * (document.documentElement.dir === 'rtl' ? -1 : 1);
      if (Math.abs(delta) >= 3) moved = true;
      if (!moved) return;
      setWidths((current) => ({ ...current, [key]: Math.max(60, Math.round(startWidth + delta)) }));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (!moved) fitColumn(key, index);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const handleContext = (event: MouseEvent<HTMLDivElement>, job: DownloadJob) => {
    event.preventDefault();
    onSelect(job.id, false);
    onContext(job, event.clientX, event.clientY);
  };

  /** Rubber-band selection: every row the box touches is selected. */
  const startDrag = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      const body = bodyRef.current;
      if (!body) return;
      const additive = event.ctrlKey || event.metaKey || event.shiftKey;

      const move = (moveEvent: globalThis.MouseEvent) => {
        const state = dragRef.current;
        if (!state) return;
        const dx = moveEvent.clientX - state.startX;
        const dy = moveEvent.clientY - state.startY;
        if (!state.active && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
        state.active = true;
        moveEvent.preventDefault();
        window.getSelection()?.removeAllRanges();

        const rect = body.getBoundingClientRect();
        const box = {
          left: Math.min(state.startX, moveEvent.clientX),
          top: Math.min(state.startY, moveEvent.clientY),
          right: Math.max(state.startX, moveEvent.clientX),
          bottom: Math.max(state.startY, moveEvent.clientY),
        };
        setMarquee({
          left: box.left - rect.left + body.scrollLeft,
          top: box.top - rect.top + body.scrollTop,
          width: box.right - box.left,
          height: box.bottom - box.top,
        });

        const hit: string[] = [];
        for (const row of Array.from(body.querySelectorAll<HTMLElement>('[data-job-id]'))) {
          const id = row.dataset.jobId;
          if (id && overlaps(row.getBoundingClientRect(), box)) hit.push(id);
        }
        onSelectMany(state.additive ? Array.from(new Set([...state.base, ...hit])) : hit);
      };

      const finish = () => {
        const state = dragRef.current;
        dragRef.current = null;
        setMarquee(null);
        if (state?.active) skipClick.current = true;
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', finish);
      };

      dragRef.current = { startX: event.clientX, startY: event.clientY, additive, base: additive ? selected : [], active: false };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', finish);
    },
    [onSelectMany, selected],
  );

  useEffect(
    () => () => {
      dragRef.current = null;
    },
    [],
  );

  return (
    <div className="table-panel">
      <div className="dl-head" style={style} ref={headRef}>
        {visible.map((column, index) => (
          <span className="dl-col" key={column.key}>
            <span className="dl-label dl-sortable" onClick={() => toggleSort(column.key)}>
              {t(column.label)}{sortIndicator(column.key)}
            </span>
            <span
              className="dl-resize"
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(event) => startResize(event, column.key, index)}
              onClick={(event) => event.stopPropagation()}
            />
          </span>
        ))}
      </div>
      <div className={`dl-body${marquee ? ' dragging' : ''}`} ref={bodyRef} onMouseDown={startDrag}>
        {marquee ? (
          <div
            className="dl-marquee"
            aria-hidden="true"
            style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }}
          />
        ) : null}
        {sorted.length === 0 ? (
          <div className="dl-empty">
            <div>
              <strong>{t('table.empty')}</strong>
              {t('table.emptyHint')}
            </div>
          </div>
        ) : (
          sorted.map((job) => {
            const category = CATEGORIES.find((item) => item.id === job.category);
            const color = category?.color ?? getCategory(job.category).color;
            const percent = job.status === 'completed' ? 100 : percentOf(job.downloaded, job.size);
            return (
              <div
                key={job.id}
                data-job-id={job.id}
                className={`dl-row ${job.status}${selected.includes(job.id) ? ' selected' : ''}`}
                style={style}
                role="row"
                tabIndex={0}
                onClick={(event) => {
                  if (skipClick.current) {
                    skipClick.current = false;
                    return;
                  }
                  onSelect(job.id, event.ctrlKey || event.metaKey || event.shiftKey);
                }}
                onDoubleClick={() => onOpen(job)}
                onContextMenu={(event) => handleContext(event, job)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') onOpen(job);
                }}
              >
                <div className="dl-name" style={{ '--cat': color } as CSSProperties}>
                  <span className="type">{CATEGORY_ICONS[job.category] ?? <DotIcon size={10} />}</span>
                  <span className="text" title={job.filename}>
                    {job.filename}
                  </span>
                </div>
                {columns.size ? <span className="dl-size">{formatSize(job.size)}</span> : null}
                {columns.status ? (
                  <span className={`status-pill ${statusClass(job.status)}`} title={job.error ?? job.status}>
                    {t(`job.${job.status}`)}
                  </span>
                ) : null}
                {columns.progress ? (
                  <div className="progress">
                    <div className="track">
                      <div
                        className="fill"
                        style={
                          {
                            '--p': `${percent.toFixed(1)}%`,
                            '--bar': barColor(job),
                          } as CSSProperties
                        }
                      />
                    </div>
                    <span className="pct">{percent.toFixed(1)}%</span>
                  </div>
                ) : null}
                {columns.speed ? <span className="dl-speed">{formatSpeed(job.speed)}</span> : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
