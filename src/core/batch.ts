/** Batch-download pattern helpers (shared by the UI and the bridge). */

export interface BatchOptions {
  pattern: string;
  from: string;
  to: string;
  /** Maximum generated links; protects the engine from huge ranges. */
  limit?: number;
}

export interface BatchResult {
  urls: string[];
  truncated: boolean;
  first: string;
  last: string;
}

const DEFAULT_LIMIT = 5000;

function alphaSequence(from: string, to: string): string[] | null {
  if (from.length !== to.length || from.length > 3) return null;
  const base = from.codePointAt(0) ?? 0;
  const end = to.codePointAt(0) ?? 0;
  if (base === 0 || end === 0 || end < base) return null;
  const result: string[] = [];
  for (let code = base; code <= end; code += 1) {
    let value = from;
    // Keep the width by incrementing the last character set for short sequences.
    value = String.fromCodePoint(code);
    if (from.length > 1) {
      const prefix = from.slice(0, -1);
      value = prefix + String.fromCodePoint(code);
    }
    result.push(value);
  }
  return result;
}

function numericSequence(from: string, to: string): string[] | null {
  const startText = from.replace(/^0+(?=\d)/, '');
  const start = Number(startText);
  const end = Number(to.replace(/^0+(?=\d)/, ''));
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) return null;
  const width = Math.max(from.length, to.length);
  const result: string[] = [];
  for (let value = start; value <= end; value += 1) result.push(String(value).padStart(width, '0'));
  return result;
}

function sequence(from: string, to: string): string[] | null {
  const trimmedFrom = from.trim();
  const trimmedTo = to.trim();
  if (!trimmedFrom && !trimmedTo) return null;
  if (/^\d+$/.test(trimmedFrom) && /^\d+$/.test(trimmedTo)) return numericSequence(trimmedFrom, trimmedTo);
  if (/^[a-zA-Z]$/.test(trimmedFrom) && /^[a-zA-Z]$/.test(trimmedTo)) {
    const base = trimmedFrom.charCodeAt(0);
    const end = trimmedTo.charCodeAt(0);
    if (end < base) return null;
    const values: string[] = [];
    for (let code = base; code <= end; code += 1) values.push(String.fromCharCode(code));
    return values;
  }
  return alphaSequence(trimmedFrom, trimmedTo);
}

/**
 * Expands `part*.zip` (using from/to) or an inline `{001-100}` / `{a-z}` range.
 * Returns null with a human readable error message when the pattern is invalid.
 */
export function expandBatch(options: BatchOptions): { result: BatchResult } | { error: string } {
  const pattern = String(options.pattern ?? '').trim();
  if (!pattern) return { error: 'Enter a URL pattern' };

  const limit = Math.max(1, Math.min(DEFAULT_LIMIT, Math.round(options.limit ?? DEFAULT_LIMIT)));
  const inline = /\{([^{}]*)-([^{}]*)\}/.exec(pattern);
  let values: string[] | null = null;
  let template = pattern;

  if (inline) {
    values = sequence(inline[1], inline[2]);
    if (!values) return { error: 'Invalid range in the pattern' };
    template = pattern.replace(inline[0], '§RANGE§');
  } else if (pattern.includes('*')) {
    values = sequence(options.from ?? '', options.to ?? '');
    if (!values) return { error: 'Enter a numeric or alphabetic range' };
  } else {
    return { error: 'The pattern must contain * or a {from-to} range' };
  }

  const truncated = values.length > limit;
  const used = values.slice(0, limit);
  const urls = used.map((value) => (inline ? template.replace('§RANGE§', value) : pattern.replace('*', value)));

  try {
    for (const url of urls) {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) return { error: 'Only http and https patterns are supported' };
    }
  } catch {
    return { error: 'The generated links are not valid URLs' };
  }

  return {
    result: {
      urls,
      truncated,
      first: urls[0] ?? '',
      last: urls[urls.length - 1] ?? '',
    },
  };
}

/** Small helper used by the dialog for the live “N links” badge. */
export function batchCount(from: string, to: string): number {
  const values = sequence(from, to);
  return values ? values.length : 0;
}
