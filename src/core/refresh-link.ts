/**
 * Matching a freshly captured link to the download that is waiting for a new
 * address. Kept free of Electron and of the DOM so it stays unit-testable.
 *
 * Two independent signals are trusted: the file name the link advertises (last
 * path segment or the `#fragment`, since token hosts such as fuckingfast put
 * the real name in the fragment) and the site the link comes from (the file's
 * own host, a sibling node such as fs1/fs2, or the page that linked to it).
 */

export interface RefreshWaitInfo {
  /** File name of the download being repaired. */
  filename: string;
  /** Hosts a legitimate new link may come from. */
  hosts: string[];
}

/** Lower-case host name of an absolute http(s) URL, or '' when unparsable. */
export function hostOf(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * The site a host belongs to: the last two labels, so `dl.fuckingfast.co` and
 * `fuckingfast.co` — or `fs1.filekeeper.net` and `fs2.filekeeper.net` — count as
 * the same site while `filekeeper.net.evil.example` does not. IP addresses and
 * single-label hosts are returned unchanged.
 */
export function siteOf(host: string): string {
  const value = host.toLowerCase();
  if (!value || /^[\d.]+$/.test(value) || value.includes(':')) return value;
  const labels = value.split('.').filter(Boolean);
  return labels.length <= 2 ? value : labels.slice(-2).join('.');
}

/** Every file name a link advertises: the last path segment and the fragment. */
export function linkFileNames(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  const names: string[] = [];
  const candidates = [parsed.pathname, parsed.hash.replace(/^#/, '')];
  for (const candidate of candidates) {
    if (!candidate) continue;
    let value = candidate;
    try {
      value = decodeURIComponent(candidate);
    } catch {
      /* keep the raw value when percent-decoding fails */
    }
    const last = value.split('/').filter(Boolean).pop() ?? '';
    if (last) names.push(last);
  }
  return names;
}

/**
 * True when `url` can be the new address of the waiting download: it names the
 * same file, or it comes from the same site as the file or its page.
 */
export function isRefreshLink(wait: RefreshWaitInfo, url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  const target = wait.filename.trim().toLowerCase();
  if (target) {
    for (const name of linkFileNames(url)) {
      if (name.toLowerCase() === target) return true;
    }
  }
  const host = hostOf(url);
  if (!host) return false;
  const site = siteOf(host);
  return wait.hosts.some((accepted) => {
    if (!accepted) return false;
    const clean = accepted.toLowerCase();
    return host === clean || siteOf(clean) === site;
  });
}
