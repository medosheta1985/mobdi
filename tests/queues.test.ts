import { describe, expect, it } from 'vitest';

import {
  MAIN_QUEUE,
  SYNC_QUEUE,
  builtinQueueKey,
  normalizeQueueName,
  normalizeQueues,
  queueFromSelection,
  queueLimit,
  queueSelectionId,
} from '../src/core/queues';

describe('queue helpers', () => {
  it('normalizes names and rejects empty ones', () => {
    expect(normalizeQueueName('  Night   batch ')).toBe('Night batch');
    expect(normalizeQueueName('')).toBeNull();
    expect(normalizeQueueName('   ')).toBeNull();
    expect(normalizeQueueName(undefined)).toBeNull();
    expect(normalizeQueueName('x'.repeat(100))).toHaveLength(64);
  });

  it('maps the built-in queues to their labels', () => {
    expect(builtinQueueKey(MAIN_QUEUE)).toBe('sidebar.mainQueue');
    expect(builtinQueueKey(SYNC_QUEUE)).toBe('sidebar.syncQueue');
    expect(builtinQueueKey('Night batch')).toBeNull();
  });

  it('normalizes queue concurrency limits (1–10) and fills new queues', () => {
    const queues = normalizeQueues(
      [
        { name: MAIN_QUEUE, limit: 99 },
        { name: 'Night batch', limit: 0 },
      ],
      ['Night batch', 'Fresh queue'],
    );
    expect(queueLimit(queues, MAIN_QUEUE)).toBe(10);
    expect(queueLimit(queues, 'Night batch')).toBe(1);
    expect(queues.some((queue) => queue.name === 'Fresh queue')).toBe(true);
    expect(queueLimit(queues, 'missing')).toBe(4);
  });

  it('round-trips the sidebar selection ids', () => {
    const id = queueSelectionId('Night batch');
    expect(id).toBe('queue:Night batch');
    expect(queueFromSelection(id)).toBe('Night batch');
    expect(queueFromSelection('all')).toBeNull();
    expect(queueFromSelection('queue:main')).toBe('main');
  });
});
