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

/** The public "latest release" feed of this project. */
export const DEFAULT_UPDATE_FEED = 'https://api.github.com/repos/medosheta1985/mobdi/releases/latest';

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

  // A GitHub "latest release" payload: tag_name + assets[].browser_download_url.
  if (typeof record.tag_name === 'string') {
    const version = record.tag_name.trim().replace(/^v/i, '');
    if (!VERSION.test(version)) return null;
    const assets = Array.isArray(record.assets) ? (record.assets as Record<string, unknown>[]) : [];
    const installer = assets.find((asset) => {
      if (!asset || typeof asset !== 'object') return false;
      const name = typeof asset.name === 'string' ? asset.name : '';
      const url = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : '';
      return /\.exe$/i.test(name) && /^https?:\/\//i.test(url);
    });
    if (!installer || typeof installer.browser_download_url !== 'string') return null;
    const digest =
      typeof installer.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(installer.digest)
        ? installer.digest.slice(7).toLowerCase()
        : undefined;
    const notes = typeof record.body === 'string' ? record.body.slice(0, 4000) : undefined;
    return { version, url: installer.browser_download_url, notes, sha256: digest };
  }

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
