/* Extension options page. */
import { DEFAULT_CONFIG, type ExtensionConfig } from './protocol';

declare const chrome: any;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const enabled = $<HTMLInputElement>('enabled');
const intercept = $<HTMLInputElement>('intercept');
const suppress = $<HTMLInputElement>('suppress');
const bypass = $<HTMLSelectElement>('bypass');
const extensions = $<HTMLInputElement>('extensions');
const bridge = $<HTMLInputElement>('bridge');
const token = $<HTMLInputElement>('token');
const status = $<HTMLElement>('status');
const health = $<HTMLElement>('health');
const healthText = $<HTMLElement>('health-text');

/** Live reachability badge so a broken handshake is visible at a glance. */
async function refreshHealth(): Promise<void> {
  health.dataset.state = 'checking';
  healthText.textContent = 'Checking the connection to مبدع…';
  try {
    const stored = (await chrome.storage.sync.get(DEFAULT_CONFIG)) as ExtensionConfig;
    const config = { ...DEFAULT_CONFIG, ...stored, bridgeUrl: bridge.value.trim(), token: token.value.trim() };
    const base = `${config.bridgeUrl.replace(/\/$/, '')}/api/health`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2500);
    let data: any = null;
    try {
      const response = await fetch(base, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      data = await response.json();
    } finally {
      window.clearTimeout(timer);
    }
    health.dataset.state = 'ok';
    healthText.textContent = `${data?.app ?? 'مبدع | Mobdi'} is reachable · ${config.bridgeUrl}`;
  } catch (error) {
    health.dataset.state = 'down';
    healthText.textContent = `مبدع is not reachable (${error instanceof Error ? error.message : String(error)}) — start the app; intercepted downloads retry automatically.`;
  }
}

async function load(): Promise<void> {
  const stored = (await chrome.storage.sync.get(DEFAULT_CONFIG)) as ExtensionConfig;
  const config = { ...DEFAULT_CONFIG, ...stored };
  enabled.checked = config.enabled;
  intercept.checked = config.interceptDownloads;
  suppress.checked = config.suppressNativeDialog;
  bypass.value = config.bypassModifier;
  extensions.value = config.extensions;
  bridge.value = config.bridgeUrl;
  token.value = config.token;
}

async function save(): Promise<void> {
  const config: ExtensionConfig = {
    enabled: enabled.checked,
    interceptDownloads: intercept.checked,
    suppressNativeDialog: suppress.checked,
    bypassModifier: (bypass.value as ExtensionConfig['bypassModifier']) || 'alt',
    extensions: extensions.value,
    bridgeUrl: bridge.value.trim() || DEFAULT_CONFIG.bridgeUrl,
    token: token.value.trim(),
  };
  await chrome.storage.sync.set(config);
  status.textContent = 'Saved ✓';
  window.setTimeout(() => (status.textContent = ''), 2000);
}

async function test(): Promise<void> {
  status.textContent = 'Testing…';
  try {
    const stored = (await chrome.storage.sync.get(DEFAULT_CONFIG)) as ExtensionConfig;
    const config = { ...DEFAULT_CONFIG, ...stored, bridgeUrl: bridge.value.trim(), token: token.value.trim() };
    const response = await fetch(`${config.bridgeUrl.replace(/\/$/, '')}/api/health`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    status.textContent = `${data.app ?? 'Mobdi'} is reachable`;
  } catch (error) {
    status.textContent = `Bridge unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Pulls the app's file types into this page without waiting for the alarm. */
async function syncFromApp(): Promise<void> {
  status.textContent = 'Syncing…';
  try {
    const answer = (await chrome.runtime.sendMessage({ type: 'mobdi:sync-extensions' })) as {
      ok?: boolean;
      value?: ExtensionConfig;
      error?: string;
    };
    if (!answer?.ok || !answer.value) throw new Error(answer?.error ?? 'Mobdi did not answer');
    extensions.value = answer.value.extensions;
    status.textContent = 'File types synced ✓';
  } catch (error) {
    status.textContent = `Sync failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  window.setTimeout(() => (status.textContent = ''), 2500);
}

$('save').addEventListener('click', () => void save());
$('sync').addEventListener('click', () => void syncFromApp());
$('test').addEventListener('click', () => void test());
$('health-retry').addEventListener('click', () => void refreshHealth());
void load();
void refreshHealth();
window.setInterval(() => void refreshHealth(), 15000);
