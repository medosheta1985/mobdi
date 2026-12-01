import { describe, expect, it } from 'vitest';

import {
  defaultCompletion,
  dueSchedulerStops,
  dueSchedulerTasks,
  hasSystemAction,
  minuteKey,
  normalizeCompletion,
  normalizePost,
  normalizeSchedulerTask,
  normalizeTime,
} from '../src/core/scheduler';
import type { SchedulerTask } from '../src/core/types';

function task(patch: Partial<SchedulerTask>): SchedulerTask {
  return {
    id: patch.id ?? 'task-1',
    time: patch.time ?? '03:30',
    action: patch.action ?? 'startAll',
    recurrence: patch.recurrence ?? (patch.days && patch.days.length > 0 ? 'days' : 'daily'),
    date: patch.date,
    days: patch.days ?? [],
    stopTime: patch.stopTime,
    post: patch.post,
    queue: patch.queue,
    enabled: patch.enabled ?? true,
    lastRun: patch.lastRun,
    lastStop: patch.lastStop,
  };
}

describe('completion options', () => {
  it('defaults to showing the dialog and doing nothing to the machine', () => {
    const options = defaultCompletion();
    expect(options.show).toBe(true);
    expect(hasSystemAction(options)).toBe(false);
  });

  it('normalizes partial records and detects system actions', () => {
    const options = normalizeCompletion({ shutdown: true, force: true });
    expect(options.show).toBe(true);
    expect(options.shutdown).toBe(true);
    expect(options.force).toBe(true);
    expect(options.sleep).toBe(false);
    expect(hasSystemAction(options)).toBe(true);
  });
});

describe('scheduler helpers', () => {
  it('accepts only valid 24h times', () => {
    expect(normalizeTime('3:05')).toBe('03:05');
    expect(normalizeTime('23:59')).toBe('23:59');
    expect(normalizeTime('24:00')).toBeNull();
    expect(normalizeTime('12:60')).toBeNull();
    expect(normalizeTime('noon')).toBeNull();
  });

  it('drops unknown weekdays and keeps valid ones sorted', () => {
    const normalized = normalizeSchedulerTask({ time: '07:15', days: [5, 1, 9, -1, 1] });
    expect(normalized?.days).toEqual([1, 5]);
    expect(normalized?.time).toBe('07:15');
    expect(normalized?.enabled).toBe(true);
  });

  it('fires a task once in its minute and never again', () => {
    const now = new Date(2026, 10, 25, 3, 30, 12);
    const tasks = [task({ time: '03:30' })];
    expect(dueSchedulerTasks(tasks, now)).toHaveLength(1);

    tasks[0].lastRun = minuteKey(now);
    expect(dueSchedulerTasks(tasks, now)).toHaveLength(0);

    const later = new Date(2026, 10, 26, 3, 30, 5);
    expect(dueSchedulerTasks(tasks, later)).toHaveLength(1);
  });

  it('supports one-off dates, weekday recurrence and stop times', () => {
    const now = new Date(2026, 10, 25, 3, 30, 0);
    const once = task({ time: '03:30', recurrence: 'once', date: '2026-11-25' });
    const wrongDate = task({ id: 'task-2', time: '03:30', recurrence: 'once', date: '2026-11-26' });
    const weekly = task({ id: 'task-3', time: '03:30', recurrence: 'days', days: [3] });
    expect(dueSchedulerTasks([once], now)).toHaveLength(1);
    expect(dueSchedulerTasks([wrongDate], now)).toHaveLength(0);
    expect(dueSchedulerTasks([weekly], now)).toHaveLength(1);

    const stop = task({ id: 'task-4', time: '03:00', stopTime: '03:30', post: normalizePost({ exit: true }) });
    const stops = dueSchedulerStops([stop], now);
    expect(stops).toHaveLength(1);
    stop.lastStop = minuteKey(now);
    expect(dueSchedulerStops([stop], now)).toHaveLength(0);
    expect(normalizePost({ exit: true, force: true })).toMatchObject({ exit: true, force: true, shutdown: false });
  });

  it('ignores disabled tasks, other minutes and other weekdays', () => {
    const now = new Date(2026, 10, 25, 8, 0, 0); // Wednesday = 3
    expect(dueSchedulerTasks([task({ time: '08:00', enabled: false })], now)).toHaveLength(0);
    expect(dueSchedulerTasks([task({ time: '09:00' })], now)).toHaveLength(0);
    expect(dueSchedulerTasks([task({ time: '08:00', days: [1] })], now)).toHaveLength(0);
    expect(dueSchedulerTasks([task({ time: '08:00', days: [3] })], now)).toHaveLength(1);
    expect(dueSchedulerTasks([task({ time: '08:00', days: [] })], now)).toHaveLength(1);
  });
});
