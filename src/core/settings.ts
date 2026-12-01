import os from 'node:os';
import path from 'node:path';
import type { Settings } from './types';

export function defaultDownloadDir(): string {
  return path.join(os.homedir(), 'Downloads');
}

export function defaultSettings(): Settings {
  return {
    maxConnections: 8,
    maxConcurrent: 4,
    limitEnabled: false,
    limitKbps: 0,
    rememberPath: false,
    lastDir: defaultDownloadDir(),
    language: 'en',
    showCompleteDialog: true,
    queueRunning: false,
    startOnAdd: true,
    glass: 45,
    theme: 'dark',
    doubleClickAction: 'open',
  };
}

export function normalizeSettings(input: Partial<Settings> | undefined): Settings {
  const base = defaultSettings();
  if (!input) return base;
  const maxConnections = Number(input.maxConnections);
  const maxConcurrent = Number(input.maxConcurrent);
  return {
    ...base,
    ...input,
    maxConnections: Number.isFinite(maxConnections) ? Math.min(32, Math.max(1, Math.round(maxConnections))) : base.maxConnections,
    maxConcurrent: Number.isFinite(maxConcurrent) ? Math.min(16, Math.max(1, Math.round(maxConcurrent))) : base.maxConcurrent,
    limitKbps: Number.isFinite(Number(input.limitKbps)) ? Math.max(0, Math.round(Number(input.limitKbps))) : base.limitKbps,
    glass: Number.isFinite(Number(input.glass)) ? Math.min(100, Math.max(0, Math.round(Number(input.glass)))) : base.glass,
    theme: input.theme === 'light' ? 'light' : 'dark',
    language: input.language === 'ar' ? 'ar' : 'en',
    doubleClickAction: input.doubleClickAction === 'properties' ? 'properties' : 'open',
  };
}
