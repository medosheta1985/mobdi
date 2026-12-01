export const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Mobdi/1.0',
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
};

export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly statusText = '',
  ) {
    super(`HTTP ${status}${statusText ? `: ${statusText}` : ''}`);
    this.name = 'HttpStatusError';
  }
}

/** Raised when the server ignores Range requests and cannot be segmented. */
export class RangeUnsupportedError extends Error {
  constructor() {
    super('Server does not support range requests');
    this.name = 'RangeUnsupportedError';
  }
}

/**
 * Raised when an open connection stops delivering bytes. A signed media host
 * can keep a request open forever after a partial chunk; the engine treats the
 * silence as a retryable failure instead of waiting for the socket timeout.
 */
export class MediaStallError extends Error {
  constructor(message = 'the server stopped sending data') {
    super(message);
    this.name = 'MediaStallError';
  }
}

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 507, 509, 520, 521, 522, 523, 524]);

/** true for statuses worth retrying (temporary), false for permanent failures. */
export function isRetryableStatus(status: number): boolean {
  if (TRANSIENT_STATUS.has(status)) return true;
  if (status >= 500) return true;
  return false;
}

/** Statuses a signed media link answers once it expired or lost its session. */
const SESSION_STATUS = new Set([401, 403, 410]);

export function isSessionRefusal(status: number): boolean {
  return SESSION_STATUS.has(status);
}

export function describeError(error: unknown): string {
  if (error instanceof HttpStatusError) {
    const base = `Failed - HTTP ${error.status}${error.statusText ? `: ${error.statusText}` : ''}`;
    // A signed googlevideo link ties to the IP, session and expiry it was issued
    // for: retrying it is pointless, so the message says what to do instead.
    if (isSessionRefusal(error.status)) {
      return `${base} — the link expired or lost its session; open the download page again and restart it`;
    }
    return base;
  }
  if (error instanceof RangeUnsupportedError) return 'Server does not support resuming';
  if (error instanceof MediaStallError) return `Failed - ${error.message}`;
  if (error instanceof Error) {
    if (error.name === 'AbortError') return 'Canceled';
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code) return `Failed - ${cause.code}`;
    if (error.message) return `Failed - ${error.message}`;
  }
  return 'Failed - unknown error';
}
