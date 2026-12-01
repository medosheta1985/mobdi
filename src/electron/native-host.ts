/**
 * Chrome/Firefox Native Messaging host.
 *
 * The browser launches Mobdi.exe with the extension origin as its argument.
 * In that mode the app does not create windows: it speaks the native-messaging
 * framing protocol on stdio and forwards requests to the running instance over
 * the authenticated loopback bridge.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { StreamProbe } from '../core/streams';

export interface NativeBridgeTarget {
  add: (payload: {
    url: string;
    referer?: string;
    cookie?: string;
    userAgent?: string;
    filename?: string;
    headers?: Record<string, string>;
    /** Right-click menu: queue immediately instead of opening the dialog. */
    autoQueue?: boolean;
  }) => Promise<{ id?: string }>;
  addStream: (payload: {
    url: string;
    referer?: string;
    cookie?: string;
    userAgent?: string;
    filename?: string;
    headers?: Record<string, string>;
    format?: 'mp4' | 'mkv';
    variantUrl?: string;
    audioUrl?: string;
    kind?: 'direct';
  }) => Promise<{ id?: string }>;
  probeStream: (url: string, headers?: Record<string, string>) => Promise<StreamProbe>;
  status: () => Promise<{ active: number; queued: number; total: number }>;
  /** Every quality, the audio and the subtitles of a video page. */
  probeVideoPage: (url: string) => Promise<unknown>;
  /** Opens Mobdi's video dialog for a page (YouTube, Facebook, TikTok, …). */
  openVideoPage: (payload: { url: string; formatId?: string }) => Promise<unknown>;
  /** Saves one subtitle track of a video page as .srt. */
  downloadSubtitles: (payload: { url: string; lang: string; title?: string }) => Promise<unknown>;
  /** The auto-capture extensions configured in the desktop app. */
  extensions: () => Promise<string[]>;
}

export interface NativeRequest {
  id?: number | string;
  type?: string;
  url?: string;
  referer?: string;
  cookie?: string;
  userAgent?: string;
  filename?: string;
  headers?: Record<string, string>;
  format?: 'mp4' | 'mkv';
  variantUrl?: string;
  /** Separate audio URL the host muxes into a video-only rendition. */
  audioUrl?: string;
  kind?: 'direct';
  /** Quality chosen in the extension's menu (a yt-dlp format selector). */
  formatId?: string;
  /** Subtitle language code chosen in the extension's menu. */
  lang?: string;
  /** Page title, used to name a saved subtitle track. */
  title?: string;
  /** Right-click menu: queue the link immediately, without the confirm dialog. */
  autoQueue?: boolean;
  /** Polling request (extension list): never start the app for it. */
  quiet?: boolean;
}

/** True when the process was launched by a browser as a native messaging host. */
export function findNativeOrigin(argv: string[]): string | null {
  return argv.find((value) => /^(chrome|moz)-extension:\/\/[a-z0-9]+/i.test(value)) ?? null;
}

export function encodeFrame(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

/** Parses complete native-messaging frames out of a growing buffer. */
export function decodeFrames(buffer: Buffer): { messages: unknown[]; rest: Buffer } {
  const messages: unknown[] = [];
  let rest = buffer;
  for (;;) {
    if (rest.length < 4) break;
    const length = rest.readUInt32LE(0);
    if (rest.length < 4 + length) break;
    const payload = rest.subarray(4, 4 + length).toString('utf8');
    rest = rest.subarray(4 + length);
    try {
      messages.push(JSON.parse(payload));
    } catch {
      messages.push({ type: 'invalid' });
    }
  }
  return { messages, rest };
}

function headersOf(request: NativeRequest): Record<string, string> {
  const headers: Record<string, string> = { ...(request.headers ?? {}) };
  if (request.referer) headers.Referer = request.referer;
  if (request.cookie) headers.Cookie = request.cookie;
  if (request.userAgent) headers['User-Agent'] = request.userAgent;
  return headers;
}

/** Maps an extension message to one bridge call. Exported for tests. */
export async function handleNativeMessage(request: NativeRequest, target: NativeBridgeTarget): Promise<Record<string, unknown>> {
  const id = request.id;
  try {
    switch (request.type) {
      case 'ping':
        return { id, ok: true, version: 3, app: 'مبدع | Mobdi' };
      case 'add': {
        if (!request.url) throw new Error('url is required');
        const job = await target.add({
          url: request.url,
          referer: request.referer,
          cookie: request.cookie,
          userAgent: request.userAgent,
          filename: request.filename,
          headers: request.headers,
          autoQueue: request.autoQueue === true,
        });
        return { id, ok: true, jobId: job.id, kind: 'file' };
      }
      case 'addStream': {
        if (!request.url) throw new Error('url is required');
        const job = await target.addStream({
          url: request.url,
          referer: request.referer,
          cookie: request.cookie,
          userAgent: request.userAgent,
          filename: request.filename,
          headers: request.headers,
          format: request.format,
          variantUrl: request.variantUrl,
          audioUrl: request.audioUrl,
          kind: request.kind,
        });
        return { id, ok: true, jobId: job.id, kind: 'stream' };
      }
      case 'probeStream': {
        if (!request.url) throw new Error('url is required');
        return { id, ok: true, probe: await target.probeStream(request.url, headersOf(request)) };
      }
      case 'status':
        return { id, ok: true, status: await target.status() };
      case 'probeVideo': {
        if (!request.url) throw new Error('url is required');
        return { id, ok: true, probe: await target.probeVideoPage(request.url) };
      }
      case 'openVideo': {
        if (!request.url) throw new Error('url is required');
        return {
          id,
          ok: true,
          opened: await target.openVideoPage({ url: request.url, formatId: request.formatId }),
        };
      }
      case 'downloadSubs': {
        if (!request.url) throw new Error('url is required');
        if (!request.lang) throw new Error('lang is required');
        return {
          id,
          ok: true,
          saved: await target.downloadSubtitles({ url: request.url, lang: request.lang, title: request.title }),
        };
      }
      case 'extensions':
        // The browser keeps its own capture list; the app's saved list is merged
        // into it so a new file type is downloadable from the browser at once.
        return { id, ok: true, extensions: await target.extensions() };
      default:
        throw new Error(`unknown message type: ${String(request.type)}`);
    }
  } catch (error) {
    return { id, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

interface BridgeInfo {
  port: number;
  token: string;
  pid: number;
}

function readBridgeInfo(file: string): BridgeInfo | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<BridgeInfo>;
    if (!parsed.port || !parsed.token) return null;
    return { port: parsed.port, token: parsed.token, pid: parsed.pid ?? 0 };
  } catch {
    return null;
  }
}

/** Rolling host diagnostics, written next to bridge.json for support. */
function hostLog(bridgeInfoPath: string, line: string): void {
  try {
    const file = path.join(path.dirname(bridgeInfoPath), 'host.log');
    try {
      if (fs.statSync(file).size > 256 * 1024) fs.writeFileSync(file, '');
    } catch {
      /* first write */
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* logging must never break a request */
  }
}

function createTarget(info: BridgeInfo): NativeBridgeTarget {
  const origin = `http://127.0.0.1:${info.port}`;
  const call = async <T>(route: string, body: unknown): Promise<T> => {
    const response = await fetch(`${origin}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mobdi-Token': info.token },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    const data = text ? (JSON.parse(text) as T & { error?: string; job?: { id: string } }) : ({} as T);
    if (!response.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${response.status}`);
    return data;
  };

  return {
    add: async (payload) => {
      const data = await call<{ job?: { id: string } }>('/api/handoff', payload);
      return { id: data.job?.id };
    },
    addStream: async (payload) => {
      const data = await call<{ job?: { id: string } }>('/api/handoff/stream', payload);
      return { id: data.job?.id };
    },
    probeStream: async (url, headers) => {
      const data = await call<StreamProbe>('/api/streams/probe', { url, headers });
      return data;
    },
    status: async () => {
      const response = await fetch(`${origin}/api/state`, { headers: { 'X-Mobdi-Token': info.token } });
      const snapshot = (await response.json()) as { stats?: { active: number; queued: number; total: number } };
      return snapshot.stats ?? { active: 0, queued: 0, total: 0 };
    },
    probeVideoPage: async (url) => call<unknown>('/api/video/probe', { url }),
    openVideoPage: async (payload) => call<unknown>('/api/video/handoff', payload),
    downloadSubtitles: async (payload) => call<unknown>('/api/video/subtitles', payload),
    extensions: async () => {
      const response = await fetch(`${origin}/api/options`, { headers: { 'X-Mobdi-Token': info.token } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const options = (await response.json()) as { fileTypes?: { extensions?: unknown } };
      const list = options.fileTypes?.extensions;
      return Array.isArray(list) ? list.map(String) : [];
    },
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** True when the instance recorded in bridge.json is alive and serving. */
async function bridgeAnswers(info: BridgeInfo): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/health`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Starts Mobdi detached, so the browser's request survives the handoff. */
function launchApp(launch: { exePath: string; appPath: string }): void {
  try {
    if (!launch.exePath) throw new Error('Mobdi is not installed');
    const child = spawn(launch.exePath, launch.appPath ? [launch.appPath] : [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch {
    /* the app can still be started by hand */
  }
}

/** How long a starting Mobdi gets before the browser is told it failed. */
const START_TIMEOUT = 60_000;
/** A relaunch is not repeated this soon while an earlier one is still booting. */
const LAUNCH_COOLDOWN = 20_000;

/** An error that means the instance is gone, not that it refused the request. */
function looksDisconnected(message: string): boolean {
  return /fetch failed|econnrefused|econnreset|econnaborted|socket hang up|other side closed|network|timeout|timed out|not running|aborted/i.test(
    message,
  );
}

/** Runs the stdio native-messaging loop until the browser closes the pipe. */
export async function runNativeHost(launch: { exePath: string; bridgeInfoPath: string; appPath: string }): Promise<void> {
  let lastLaunch = 0;
  let booting: Promise<BridgeInfo | null> | null = null;

  /** A frame without an id: the extension ignores it, the pipe stays awake. */
  const keepAlive = (): void => {
    try {
      process.stdout.write(encodeFrame({ type: 'host', note: 'starting' }));
    } catch {
      /* the browser closed the pipe */
    }
  };

  /**
   * The bridge of the running app, starting Mobdi when it stopped answering.
   * bridge.json is read again for every request: when the app was closed while
   * this host stayed connected, the port it recorded is dead, and that stale
   * port must never be reused — the browser would get no answer and open its
   * own save dialog instead of the app taking the download.
   */
  async function connect(allowLaunch = true): Promise<BridgeInfo | null> {
    const recorded = readBridgeInfo(launch.bridgeInfoPath);
    if (recorded && (await bridgeAnswers(recorded))) {
      hostLog(launch.bridgeInfoPath, `bridge alive on port ${recorded.port}`);
      return recorded;
    }
    // A background refresh of the extension list must not open the app: only a
    // user action (a download, a right-click hand-off) may start it.
    if (!allowLaunch) return null;
    hostLog(
      launch.bridgeInfoPath,
      `bridge not answering (recorded port ${recorded?.port ?? 'none'}) — starting ${launch.exePath || '(no exe)'}`,
    );
    if (booting) return booting;
    booting = (async (): Promise<BridgeInfo | null> => {
      if (Date.now() - lastLaunch > LAUNCH_COOLDOWN) {
        lastLaunch = Date.now();
        launchApp(launch);
      }
      const deadline = Date.now() + START_TIMEOUT;
      while (Date.now() < deadline) {
        const info = readBridgeInfo(launch.bridgeInfoPath);
        if (info && (await bridgeAnswers(info))) {
          hostLog(launch.bridgeInfoPath, `app ready on port ${info.port}`);
          return info;
        }
        keepAlive();
        await sleep(1500);
      }
      hostLog(launch.bridgeInfoPath, `app did not answer within ${START_TIMEOUT}ms`);
      return null;
    })().finally(() => {
      booting = null;
    });
    return booting;
  }

  /** One request, retried once when the app went away between the two steps. */
  async function deliver(message: NativeRequest): Promise<Record<string, unknown>> {
    hostLog(launch.bridgeInfoPath, `request ${String(message.type)} id=${String(message.id)}`);
    const info = await connect(message.quiet !== true);
    if (!info) {
      hostLog(launch.bridgeInfoPath, `request ${String(message.type)} failed: Mobdi is not running`);
      return { id: message.id, ok: false, error: 'Mobdi is not running' };
    }
    const answer = await handleNativeMessage(message, createTarget(info));
    if (answer.ok !== false) return answer;
    hostLog(launch.bridgeInfoPath, `request ${String(message.type)} refused: ${String(answer.error ?? '')}`);
    if (!looksDisconnected(String(answer.error ?? ''))) return answer;
    const retry = await connect(message.quiet !== true);
    if (!retry) return answer;
    return handleNativeMessage(message, createTarget(retry));
  }

  hostLog(launch.bridgeInfoPath, `host started pid=${process.pid} exe=${launch.exePath || '(none)'}`);

  let buffered: Buffer = Buffer.alloc(0);
  process.stdin.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]) as typeof buffered;
    const { messages, rest } = decodeFrames(buffered);
    buffered = rest as typeof buffered;
    for (const message of messages) {
      void deliver(message as NativeRequest).then((answer) => {
        process.stdout.write(encodeFrame(answer));
      });
    }
  });
  await new Promise<void>((resolve) => {
    process.stdin.once('end', resolve);
    process.stdin.once('close', resolve);
    process.stdin.resume();
  });
}

/** Writes the native-host manifest used by Chromium and Firefox. */
export function nativeHostManifest(executable: string, extensionId: string, firefoxId: string): Record<string, unknown> | null {
  if (!path.isAbsolute(executable)) return null;
  return {
    name: 'com.mobdi.host',
    description: 'مبدع | Mobdi download manager',
    path: executable,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
    allowed_extensions: [firefoxId],
  };
}
