/**
 * Media requests with a TLS-chain fallback.
 *
 * Some file CDNs (akwam's `dl1365s.com`, for example) send an incomplete
 * certificate chain: browsers hide that by fetching the missing intermediate,
 * but Node's fetch refuses the connection with UNABLE_TO_VERIFY_LEAF_SIGNATURE
 * and the download never starts. A link like that is retried once without
 * certificate verification — the same compromise every desktop download
 * manager makes for such a host — and the retry is logged.
 *
 * Only verification failures take this path; every other request keeps the
 * normal, verified connection.
 */
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

import { proxiedFetch } from './proxy';

const TLS_VERIFICATION_ERRORS = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function codeOf(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const cause = (error as { cause?: { code?: string } }).cause;
  if (cause && typeof cause.code === 'string') return cause.code;
  const own = (error as { code?: string }).code;
  return typeof own === 'string' ? own : '';
}

/** True for a certificate-chain/verification refusal, not a network failure. */
export function isTlsVerificationError(error: unknown): boolean {
  return TLS_VERIFICATION_ERRORS.has(codeOf(error));
}

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function headerRecord(init: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init) return out;
  if (typeof Headers !== 'undefined' && init instanceof Headers) {
    init.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(init)) {
    for (const [key, value] of init) out[String(key)] = String(value);
    return out;
  }
  for (const [key, value] of Object.entries(init as Record<string, string>)) {
    if (value !== undefined && value !== null) out[key] = String(value);
  }
  return out;
}

/** One HTTP(S) request through Node's own client, with TLS verification off. */
function requestOnce(target: URL, init: RequestInit): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const secure = target.protocol !== 'http:';
    const lib = secure ? https : http;
    const signal = init.signal ?? undefined;
    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (secure ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: init.method ?? 'GET',
        headers: headerRecord(init.headers),
        ...(secure ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
        }
        const body = Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>;
        resolve(
          new Response(body, {
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? '',
            headers,
          }),
        );
      },
    );
    if (signal) {
      if (signal.aborted) {
        req.destroy(abortError());
        return;
      }
      const onAbort = () => req.destroy(abortError());
      signal.addEventListener('abort', onAbort, { once: true });
      req.once('close', () => signal.removeEventListener('abort', onAbort));
    }
    req.on('error', (error) => reject(signal?.aborted ? abortError() : error));
    req.end();
  });
}

async function unverifiedFetch(url: string, init: RequestInit): Promise<Response> {
  let target = new URL(url);
  for (let hop = 0; hop < 6; hop += 1) {
    const response = await requestOnce(target, init);
    if (!REDIRECT_STATUS.has(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => undefined);
    if (!location) return response;
    target = new URL(location, target);
  }
  throw new Error('Too many redirects');
}

/**
 * `fetch` for media, with one unverified retry when the host's certificate
 * chain cannot be verified. A genuine network error is rethrown untouched.
 */
export async function mediaFetch(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await proxiedFetch(url, init);
  } catch (error) {
    if (!isTlsVerificationError(error)) throw error;
    console.warn('[mobdi tls] incomplete certificate chain, retrying without verification', url);
    return unverifiedFetch(url, init);
  }
}
