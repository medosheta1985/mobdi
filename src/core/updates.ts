/**
 * The in-app update checker. A tiny `latest.json` hosted anywhere is enough:
 *
 *   { "version": "1.0.1",
 *     "url": "https://example.com/Mobdi-Setup-1.0.1.exe",
 *     "notes": "…" }
 *
 * No code-signing or store account is required for the check itself; the
 * installer is downloaded and started only after the user agrees.
 */

export interface UpdateManifest {
  version: string;
  url: string;
  notes?: string;
  /** Optional SHA-256 of the installer, when the feed publishes one. */
  sha256?: string;
}

const VERSION = /^v?\d+(?:\.\d+){0,3}(?:[-+][0-9a-z.-]+)?$/i;

/** Parses and validates a manifest; null when it cannot be trusted. */
export function parseUpdateManifest(text: string): UpdateManifest | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  const version = typeof record.version === 'string' ? record.version.trim().replace(/^v/i, '') : '';
  const url = typeof record.url === 'string' ? record.url.trim() : '';
  if (!VERSION.test(version)) return null;
  if (!/^https?:\/\//i.test(url)) return null;
  const notes = typeof record.notes === 'string' ? record.notes.slice(0, 4000) : undefined;
  const sha256 = typeof record.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(record.sha256) ? record.sha256.toLowerCase() : undefined;
  return { version, url, notes, sha256 };
}

/** Numeric, segment-wise version comparison: -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const left = String(a).replace(/^v/i, '').split(/[.+-]/).filter(Boolean);
  const right = String(b).replace(/^v/i, '').split(/[.+-]/).filter(Boolean);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const x = Number(left[index] ?? 0);
    const y = Number(right[index] ?? 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      const compared = String(left[index] ?? '').localeCompare(String(right[index] ?? ''));
      if (compared !== 0) return compared > 0 ? 1 : -1;
      continue;
    }
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** True when `candidate` is strictly newer than `current`. */
export function isNewerVersion(current: string, candidate: string): boolean {
  return compareVersions(candidate, current) > 0;
}
