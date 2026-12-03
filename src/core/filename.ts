import fs from 'node:fs';
import path from 'node:path';

import { extensionOf } from './paths';

export { extensionOf };

const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_LENGTH = 180;

/** Decode a string that a server sent as raw UTF-8 bytes but that arrived as latin-1. */
function repairMojibake(value: string): string {
  if (!/[\u0080-\u00ff]/.test(value)) return value;
  const repaired = Buffer.from(value, 'latin1').toString('utf8');
  if (repaired.includes('\uFFFD')) return value;
  return repaired;
}

/**
 * Make a filename safe for Windows, macOS and Linux:
 * strips reserved characters, control chars, trailing dots/spaces and
 * reserved device names while keeping the extension intact.
 */
export function sanitizeFilename(input: string, fallback = 'download'): string {
  let name = (input || '').normalize('NFC').replace(ILLEGAL, '_');
  name = name.replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');

  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  if (!stem) return fallback + (ext && ext.length <= 12 ? ext : '');
  if (RESERVED.test(stem)) name = `_${name}`;

  if (name.length > MAX_LENGTH) {
    const keepExt = ext.length <= 16 ? ext : '';
    const room = Math.max(8, MAX_LENGTH - keepExt.length);
    name = `${name.slice(0, room).trimEnd()}${keepExt}`;
  }
  return name || fallback;
}

/** Last path segment of a URL, percent-decoded, usable as a filename. */
export function decodeFilenameFromUrl(url: string): string {
  let pathname = '';
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = String(url).split(/[?#]/)[0];
  }
  const raw = pathname.split('/').filter(Boolean).pop() ?? '';
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  return sanitizeFilename(repairMojibake(decoded), 'download');
}

/**
 * Parse `Content-Disposition` honouring RFC 5987 (`filename*=UTF-8''...`),
 * plain `filename="..."`, and servers that send raw UTF-8 without encoding.
 */
export function parseContentDisposition(header: string | null | undefined): string | null {
  if (!header) return null;

  const extended = /filename\*\s*=\s*([^;]+)/i.exec(header);
  if (extended) {
    let value = extended[1].trim().replace(/^["']|["']$/g, '');
    const parts = value.split("'");
    if (parts.length >= 3) {
      const encoded = parts.slice(2).join("'");
      try {
        const decoded = decodeURIComponent(encoded);
        return decoded || null;
      } catch {
        value = encoded;
      }
    }
    try {
      return decodeURIComponent(value) || null;
    } catch {
      return repairMojibake(value) || null;
    }
  }

  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  if (plain) {
    const raw = (plain[1] ?? plain[2] ?? '').trim();
    if (!raw) return null;
    let value = raw;
    if (/%[0-9a-f]{2}/i.test(raw)) {
      try {
        value = decodeURIComponent(raw);
      } catch {
        value = raw;
      }
    }
    return repairMojibake(value) || null;
  }
  return null;
}

/**
 * Return a path in `dir` that is free: `name.ext`, then `name (1).ext`, `name (2).ext`, ...
 * A name is taken when the file exists on disk or `taken(path)` reports that a
 * queued/running download already reserved it (so two adds cannot pick the same one).
 */
export async function uniquePath(
  dir: string,
  filename: string,
  taken?: (candidate: string) => boolean,
): Promise<string> {
  const ext = path.extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  const busy = (candidate: string): boolean => fs.existsSync(candidate) || Boolean(taken?.(candidate));
  let candidate = path.join(dir, filename);
  let n = 0;
  while (busy(candidate)) {
    n += 1;
    candidate = path.join(dir, `${stem} (${n})${ext}`);
  }
  return candidate;
}

/** The short quality tag used in a video file name: 1080, 720, 480, … */
export function qualityTag(label?: string): string {
  const text = String(label ?? '').trim();
  const digits = text.match(/\d{3,4}/)?.[0];
  if (digits) return digits;
  return text.replace(/[^a-z0-9]+/gi, '').slice(0, 8);
}

/** Adds (or replaces) the _quality suffix before the extension. */
export function withQualityTag(filename: string, label?: string): string {
  const tag = qualityTag(label);
  if (!tag) return filename;
  const ext = filename.match(/\.[a-z0-9]{1,5}$/i)?.[0] ?? '';
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  const clean = stem.replace(/_\d{3,4}[a-z0-9]*$/i, '').replace(/[ _]+$/, '');
  return `${clean}_${tag}${ext}`;
}

