export function formatSize(bytes?: number): string {
  if (!Number.isFinite(bytes ?? NaN) || (bytes ?? 0) <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes as number;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const decimals = unit === 0 ? 0 : unit === 1 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unit]}`;
}

export function formatSpeed(bytesPerSecond?: number): string {
  if (!Number.isFinite(bytesPerSecond ?? NaN) || (bytesPerSecond ?? 0) <= 0) return '0 B/s';
  return `${formatSize(bytesPerSecond)}/s`;
}

export function formatEta(seconds?: number): string {
  if (!Number.isFinite(seconds ?? NaN) || (seconds ?? 0) <= 0) return '—';
  const total = Math.round(seconds as number);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

export function formatDate(timestamp?: number, lang: 'en' | 'ar' = 'en'): string {
  if (!timestamp) return '—';
  try {
    return new Date(timestamp).toLocaleString(lang === 'ar' ? 'ar' : 'en-GB', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(timestamp).toISOString();
  }
}

export function percentOf(done: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.min(100, Math.max(0, (done / total) * 100));
}

export function fileNameOf(fullPath: string): string {
  const parts = fullPath.split(/[\\/]/);
  return parts[parts.length - 1] || fullPath;
}

export function folderOf(fullPath: string): string {
  const index = Math.max(fullPath.lastIndexOf('\\'), fullPath.lastIndexOf('/'));
  return index > 0 ? fullPath.slice(0, index) : fullPath;
}
