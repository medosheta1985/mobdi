import { describe, expect, it } from 'vitest';

import { batchCount, expandBatch } from '../src/core/batch';

describe('batch download patterns', () => {
  it('expands zero-padded numeric ranges around a wildcard', () => {
    const result = expandBatch({ pattern: 'https://example.com/part*.zip', from: '001', to: '004' });
    expect('result' in result).toBe(true);
    if ('result' in result) {
      expect(result.result.urls).toEqual([
        'https://example.com/part001.zip',
        'https://example.com/part002.zip',
        'https://example.com/part003.zip',
        'https://example.com/part004.zip',
      ]);
      expect(result.result.first).toBe('https://example.com/part001.zip');
      expect(result.result.last).toBe('https://example.com/part004.zip');
    }
  });

  it('expands alphabetic ranges and inline {from-to} tokens', () => {
    const alpha = expandBatch({ pattern: 'https://example.com/img*.jpg', from: 'a', to: 'c' });
    expect('result' in alpha && alpha.result.urls).toEqual([
      'https://example.com/imga.jpg',
      'https://example.com/imgb.jpg',
      'https://example.com/imgc.jpg',
    ]);

    const inline = expandBatch({ pattern: 'https://example.com/f{01-03}.bin', from: '', to: '' });
    expect('result' in inline && inline.result.urls.length).toBe(3);
  });

  it('rejects patterns without a wildcard or a broken range', () => {
    expect(expandBatch({ pattern: 'https://example.com/plain.zip', from: '1', to: '2' })).toHaveProperty('error');
    expect(expandBatch({ pattern: 'https://example.com/f*.zip', from: '5', to: '2' })).toHaveProperty('error');
    expect(expandBatch({ pattern: '', from: '1', to: '2' })).toHaveProperty('error');
    expect(expandBatch({ pattern: 'https://example.com/f*.zip', from: '1', to: '100' })).toHaveProperty('result');
  });

  it('caps huge ranges and reports truncation', () => {
    const result = expandBatch({ pattern: 'https://example.com/f*.bin', from: '1', to: '9999', limit: 10 });
    if ('result' in result) {
      expect(result.result.urls).toHaveLength(10);
      expect(result.result.truncated).toBe(true);
    }
  });

  it('counts a numeric range', () => {
    expect(batchCount('001', '100')).toBe(100);
    expect(batchCount('a', 'z')).toBe(26);
    expect(batchCount('x', 'a')).toBe(0);
  });
});
