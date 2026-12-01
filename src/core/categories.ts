import { extensionOf } from './paths';

export interface CategoryDef {
  id: string;
  label: string;
  labelAr: string;
  color: string;
  extensions: string[];
}

export const CATEGORIES: CategoryDef[] = [
  {
    id: 'music',
    label: 'Music',
    labelAr: 'موسيقى',
    color: '#f59e0b',
    extensions: ['mp3', 'wav', 'flac', 'aac', 'ogg', 'oga', 'm4a', 'wma', 'opus', 'aiff', 'mid', 'midi'],
  },
  {
    id: 'video',
    label: 'Video',
    labelAr: 'فيديو',
    color: '#38bdf8',
    extensions: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', 'ts', 'm2ts', '3gp', 'ogv'],
  },
  {
    id: 'programs',
    label: 'Programs',
    labelAr: 'برامج',
    color: '#a855f7',
    extensions: ['exe', 'msi', 'msix', 'appx', 'apk', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'bat', 'cmd', 'jar'],
  },
  {
    id: 'documents',
    label: 'Documents',
    labelAr: 'مستندات',
    color: '#22c55e',
    extensions: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'odt', 'csv', 'epub', 'mobi', 'html', 'htm', 'md'],
  },
  {
    id: 'compressed',
    label: 'Compressed',
    labelAr: 'مضغوطة',
    color: '#ec4899',
    extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'cab', 'lz', 'lzma'],
  },
  { id: 'other', label: 'Other', labelAr: 'أخرى', color: '#94a3b8', extensions: [] },
];

export const DEFAULT_CATEGORY = 'other';

export function getCategory(id: string): CategoryDef {
  return CATEGORIES.find((category) => category.id === id) ?? CATEGORIES[CATEGORIES.length - 1];
}

export function detectCategory(filename: string, contentType = ''): string {
  const ext = extensionOf(filename);
  if (ext) {
    const owner = CATEGORIES.find((category) => category.extensions.includes(ext));
    if (owner) return owner.id;
  }
  const type = contentType.toLowerCase();
  if (type.startsWith('audio/')) return 'music';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('image/')) return 'documents';
  if (type.startsWith('text/')) return 'documents';
  if (type.includes('zip') || type.includes('rar') || type.includes('compressed') || type.includes('tar')) return 'compressed';
  if (type.includes('pdf') || type.includes('word') || type.includes('excel') || type.includes('officedocument')) return 'documents';
  return DEFAULT_CATEGORY;
}
