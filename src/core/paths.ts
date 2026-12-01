/** Pure, dependency-free path helpers (safe for the renderer bundle). */

export function baseName(target: string): string {
  const clean = target.split(/[?#]/, 1)[0];
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] ?? clean;
}

export function folderOf(target: string): string {
  const index = Math.max(target.lastIndexOf('\\'), target.lastIndexOf('/'));
  return index > 0 ? target.slice(0, index) : target;
}

/** Lowercased extension without the dot, or '' when there is none. */
export function extensionOf(filename: string): string {
  const base = baseName(filename);
  const index = base.lastIndexOf('.');
  if (index <= 0 || index === base.length - 1) return '';
  const ext = base.slice(index + 1);
  return /^[a-z0-9]{1,12}$/i.test(ext) ? ext.toLowerCase() : '';
}
