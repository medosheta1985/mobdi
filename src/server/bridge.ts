import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import type { DownloadEngine } from '../core/engine';
import type {
  DuplicateCheck,
  EngineSnapshot,
  GrabberOptions,
  JobInit,
  Options,
  QueueConfig,
  SchedulerTask,
  Settings,
  StreamInit,
  StreamJobKind,
  VideoInit,
} from '../core/types';
import { expandBatch } from '../core/batch';
import { crawlSite } from '../core/grabber';
import type { PlaylistRunner } from '../core/playlist-runner';
import type { TorrentEngine } from '../core/torrent-engine';
import { parseMagnet, parseTorrentFile, type TorrentSettings } from '../core/torrent';
import { parsePlaylistUrl, type PlaylistFormat, type PlaylistPrefs, type PlaylistQuality } from '../core/playlist';
import { probeStream } from '../core/stream-job';

export interface BridgeHost {
  openPath?: (target: string) => Promise<string>;
  openWith?: (target: string) => void;
  showItemInFolder?: (target: string) => void;
  pickSavePath?: (initialPath: string) => Promise<string | null>;
  pickDirectory?: (initialPath: string) => Promise<string | null>;
  /** A browser-intercepted link collides with history or a file on disk. */
  onDuplicate?: (conflict: DuplicateCheck) => void;
  /** A browser-intercepted link is already downloading; raise its window. */
  onActive?: (jobId: string) => void;
  /**
   * A browser-intercepted download. The desktop UI confirms it through the
   * "معلومات ملف التحميل" dialog instead of the bridge creating it silently.
   */
  onIntercept?: (request: {
    url: string;
    filename?: string;
    headers: Record<string, string>;
    /** Audio URL of a video-only rendition the dialog must mux. */
    audioUrl?: string;
    format?: 'mp4' | 'mkv';
  }) => void;
  /** Opens the video dialog for a page the extension's button sits on. */
  onVideoPage?: (request: { url: string; formatId?: string }) => void;
  /** Context headers (Cookie/Referer/User-Agent/Authorization) for a URL. */
  headersForUrl?: (url: string) => Record<string, string> | undefined;
}

export interface BridgeOptions {
  engine: DownloadEngine;
  /** The YouTube playlist queue (its own workers and persistence). */
  playlist?: PlaylistRunner;
  /** The BitTorrent engine (aria2c behind JSON-RPC). */
  torrent?: TorrentEngine;
  host?: BridgeHost;
  /** 0 = pick a free port (default). */
  port?: number;
  /** Directory with the built renderer; served so the app also runs in a plain browser. */
  staticDir?: string;
  /** Optional diagnostic logger. */
  log?: (message: string) => void;
}

export interface Bridge {
  port: number;
  origin: string;
  close: () => Promise<void>;
}

type JobCompletion = NonNullable<EngineSnapshot['jobs'][number]['completion']>;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function isLocalOrigin(origin: string | undefined): boolean {
  if (!origin || origin === 'null' || origin === 'file://') return true;
  if (/^(chrome|moz)-extension:\/\/[a-z0-9]+$/i.test(origin)) return true;
  try {
    const { hostname } = new URL(origin);
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  } catch {
    return false;
  }
}

async function readJson<T>(request: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk as Buffer);
    size += buffer.length;
    if (size > 2 * 1024 * 1024) throw new Error('Payload too large');
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {} as T;
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
}

function send(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  response.end(payload);
}

function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

/**
 * Local HTTP bridge between the renderer and the download engine. Binds to
 * loopback only, so the UI (Electron renderer or a browser tab) can talk to the
 * engine without any node integration.
 */
export async function startBridge(options: BridgeOptions): Promise<Bridge> {
  const { engine, host = {}, staticDir, playlist, torrent, log } = options;
  const clients = new Set<http.ServerResponse>();
  /**
   * A subscriber that went away must never break a broadcast: a write to a
   * destroyed socket can throw, and `broadcast` runs inside `engine.notify()`.
   * Drop the dead client instead.
   */
  function writeClient(client: http.ServerResponse, payload: string): void {
    try {
      client.write(payload);
    } catch {
      clients.delete(client);
      try {
        client.end();
      } catch {
        /* already closed */
      }
    }
  }
  const bridgeToken = (): string => engine.getOptions().general.extensionToken;
  const tokenOk = (request: http.IncomingMessage, bodyToken?: unknown): boolean => {
    const expected = bridgeToken();
    if (!expected) return true;
    const header = request.headers['x-mobdi-token'];
    const provided = Array.isArray(header) ? header[0] : header;
    return provided === expected || bodyToken === expected;
  };

  const broadcast = (snapshot: EngineSnapshot) => {
    if (clients.size === 0) return;
    const payload = `event: update\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const client of clients) writeClient(client, payload);
  };

  const offUpdate = engine.onUpdate(broadcast);
  const offCompleted = engine.onCompleted((job) => {
    const payload = `event: completed\ndata: ${JSON.stringify(job)}\n\n`;
    for (const client of clients) writeClient(client, payload);
  });

  const broadcastPlaylist = (state: unknown) => {
    if (clients.size === 0) return;
    const payload = `event: playlist\ndata: ${JSON.stringify(state)}\n\n`;
    for (const client of clients) writeClient(client, payload);
  };
  const offPlaylist = playlist?.onUpdate(broadcastPlaylist);

  const broadcastTorrent = (state: unknown) => {
    if (clients.size === 0) return;
    const payload = `event: torrent\ndata: ${JSON.stringify(state)}\n\n`;
    for (const client of clients) writeClient(client, payload);
  };
  // EventEmitter.on() returns the emitter, so the unsubscribe is built here.
  const offTorrent = torrent ? () => torrent.off('update', broadcastTorrent) : undefined;

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (isLocalOrigin(origin) && origin) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      response.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Mobdi-Token');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const route = url.pathname;
    const method = request.method ?? 'GET';

    try {
      if (route === '/api/health') {
        send(response, 200, { app: 'مبدع | Mobdi', status: 'ok', pid: process.pid });
        return;
      }

      if (route === '/api/state' && method === 'GET') {
        send(response, 200, engine.getSnapshot());
        return;
      }

      if (route === '/api/events' && method === 'GET') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        response.write(`retry: 1500\n\n`);
        response.write(`event: update\ndata: ${JSON.stringify(engine.getSnapshot())}\n\n`);
        if (playlist) response.write(`event: playlist\ndata: ${JSON.stringify(playlist.getState())}\n\n`);
        if (torrent) response.write(`event: torrent\ndata: ${JSON.stringify(torrent.state())}\n\n`);
        clients.add(response);
        const drop = (): void => {
          clearInterval(ping);
          clients.delete(response);
        };
        const ping = setInterval(() => writeClient(response, ': ping\n\n'), 15000);
        request.on('close', drop);
        response.on('close', drop);
        response.on('error', drop);
        return;
      }

      if (route === '/api/downloads' && method === 'POST') {
        const body = await readJson<JobInit>(request);
        // A link that arrived from the browser keeps its Cookie/Referer/UA so
        // the confirmation dialog can download cookie-protected files.
        const captured = host.headersForUrl?.(body.url);
        const job = await engine.add(captured ? { ...body, headers: { ...captured, ...body.headers } } : body);
        send(response, 201, job);
        return;
      }

      if ((route === '/api/handoff' || route === '/api/handoff/stream') && method === 'POST') {
        const body = await readJson<{
          url?: string;
          referer?: string;
          cookie?: string;
          userAgent?: string;
          filename?: string;
          headers?: Record<string, string>;
          token?: string;
          startNow?: boolean;
          /** The right-click menu queues at once instead of asking first. */
          autoQueue?: boolean;
          format?: 'mp4' | 'mkv';
          variantUrl?: string;
          /** Separate audio URL for a video-only rendition (YouTube adaptive). */
          audioUrl?: string;
          kind?: StreamJobKind;
          allowDuplicate?: boolean;
        }>(request);
        if (!tokenOk(request, body.token)) {
          send(response, 401, { error: 'invalid extension token' });
          return;
        }
        if (!body.url) {
          send(response, 400, { error: 'url is required' });
          return;
        }
        const headers: Record<string, string> = { ...(body.headers ?? {}) };
        if (body.referer) headers.Referer = body.referer;
        if (body.cookie) headers.Cookie = body.cookie;
        if (body.userAgent) headers['User-Agent'] = body.userAgent;
        if (route === '/api/handoff/stream') {
          const job = await engine.addStream({
            url: body.url,
            headers,
            filename: body.filename,
            format: body.format,
            kind: body.kind,
            variantUrl: body.variantUrl,
            audioUrl: body.audioUrl,
            startNow: body.startNow !== false,
          });
          send(response, 201, { job, queued: true, stream: true });
          return;
        }
        // "تحميل باستخدام مبدع" in the page's right-click menu is an explicit
        // request, so it queues and starts straight away like a download manager.
        if (body.autoQueue) {
          const job = await engine.add({
            url: body.url,
            headers,
            filename: body.filename,
            startNow: body.startNow !== false,
          });
          console.info('[mobdi bridge] menu download queued', { url: body.url, job: job.id });
          send(response, 201, { job, queued: true, auto: true });
          return;
        }
        // Browser interception never creates a job behind the user's back: the
        // desktop host opens "معلومات ملف التحميل", where metadata is probed and
        // the duplicate check runs before anything is queued.
        const conflict = body.allowDuplicate
          ? null
          : await engine.checkDuplicate({ url: body.url, filename: body.filename });
        if (conflict?.active) {
          host.onActive?.(conflict.active.id);
          send(response, 200, { queued: true, duplicate: true, job: conflict.active });
          return;
        }
        console.info('[mobdi bridge] intercepted download', { url: body.url, filename: body.filename });
        if (host.onIntercept) {
          host.onIntercept({
            url: body.url,
            filename: body.filename,
            headers,
            audioUrl: body.audioUrl,
            format: body.format,
          });
          send(response, 200, {
            queued: false,
            prompted: true,
            duplicate: Boolean(conflict && (conflict.existing || conflict.completed || conflict.recorded)),
          });
          return;
        }
        // Headless host (CLI/native only): queue it directly so nothing is lost.
        // A video-only YouTube rendition still carries its audio URL, so queue
        // the direct video+audio job instead of dropping the audio track.
        const job = body.audioUrl
          ? await engine.addStream({
              url: body.url,
              headers,
              filename: body.filename,
              format: body.format,
              kind: 'direct',
              audioUrl: body.audioUrl,
              startNow: body.startNow !== false,
            })
          : await engine.add({
              url: body.url,
              headers,
              filename: body.filename,
              startNow: body.startNow !== false,
            });
        send(response, 201, { job, queued: true });
        return;
      }

      if (route === '/api/streams/probe' && method === 'POST') {
        const body = await readJson<{ url?: string; headers?: Record<string, string>; token?: string }>(request);
        if (!body.url) {
          send(response, 400, { error: 'url is required' });
          return;
        }
        send(response, 200, await probeStream(body.url, body.headers ?? {}));
        return;
      }

      if (route === '/api/streams' && method === 'POST') {
        const body = await readJson<StreamInit>(request);
        const captured = host.headersForUrl?.(body.url);
        send(response, 201, await engine.addStream(captured ? { ...body, headers: { ...captured, ...body.headers } } : body));
        return;
      }

      /* ---------------------------------------------------- YouTube playlists */

      if (route === '/api/playlist/state' && method === 'GET') {
        if (!playlist) {
          send(response, 503, { error: 'playlists are only available in the desktop app' });
          return;
        }
        send(response, 200, playlist.getState());
        return;
      }

      if (route === '/api/playlist/fetch' && method === 'POST') {
        if (!playlist) {
          send(response, 503, { error: 'playlists are only available in the desktop app' });
          return;
        }
        const body = await readJson<{ url?: string }>(request);
        const parsed = parsePlaylistUrl(body.url ?? '');
        send(response, 200, await playlist.fetch(parsed.url));
        return;
      }

      if (route === '/api/playlist/start' && method === 'POST') {
        if (!playlist) {
          send(response, 503, { error: 'playlists are only available in the desktop app' });
          return;
        }
        const body = await readJson<{
          url?: string;
          title?: string;
          uploader?: string;
          items?: { index: number; videoId: string; url: string; title: string; duration: number; thumbnail: string }[];
          format?: PlaylistFormat;
          quality?: PlaylistQuality;
          subtitles?: boolean;
          subfolder?: boolean;
          dir?: string;
          workers?: number;
          retries?: number;
        }>(request);
        if (!Array.isArray(body.items) || body.items.length === 0) {
          send(response, 400, { error: 'Choose at least one video' });
          return;
        }
        const prefs = playlist.getState().prefs;
        send(
          response,
          201,
          playlist.start({
            url: parsePlaylistUrl(body.url ?? '').url,
            title: String(body.title ?? 'YouTube playlist'),
            uploader: body.uploader,
            items: body.items,
            format: (body.format ?? prefs.format) as PlaylistFormat,
            quality: (body.quality ?? prefs.quality) as PlaylistQuality,
            subtitles: Boolean(body.subtitles),
            subfolder: body.subfolder !== false,
            dir: String(body.dir ?? prefs.dir),
            workers: body.workers ?? prefs.workers,
            retries: body.retries ?? prefs.retries,
          }),
        );
        return;
      }

      if (route === '/api/playlist/prefs' && method === 'POST') {
        if (!playlist) {
          send(response, 503, { error: 'playlists are only available in the desktop app' });
          return;
        }
        const patch = await readJson<Partial<PlaylistPrefs>>(request);
        send(response, 200, playlist.updatePrefs(patch));
        return;
      }

      if (route === '/api/playlist/history/clear' && method === 'POST') {
        if (!playlist) {
          send(response, 503, { error: 'playlists are only available in the desktop app' });
          return;
        }
        send(response, 200, { history: playlist.clearHistory() });
        return;
      }

      if (route === '/api/playlist/action' && method === 'POST') {
        if (!playlist) {
          send(response, 503, { error: 'playlists are only available in the desktop app' });
          return;
        }
        const body = await readJson<{ type?: string; id?: string; action?: string }>(request);
        switch (body.type) {
          case 'pauseAll':
            playlist.pauseAll();
            break;
          case 'resumeAll':
            playlist.resumeAll();
            break;
          case 'cancel':
            playlist.cancelSession();
            break;
          case 'item': {
            if (!body.id || !body.action) {
              send(response, 400, { error: 'id and action are required' });
              return;
            }
            playlist.itemAction(body.id, body.action);
            break;
          }
          default:
            send(response, 400, { error: 'unknown action' });
            return;
        }
        send(response, 200, playlist.getState());
        return;
      }

      // Every quality, the audio and the subtitles of a video page (yt-dlp).
      if (route === '/api/video/probe' && method === 'POST') {
        const body = await readJson<{ url?: string; token?: string }>(request);
        if (!tokenOk(request, body.token)) {
          send(response, 401, { error: 'invalid extension token' });
          return;
        }
        if (!body.url) {
          send(response, 400, { error: 'url is required' });
          return;
        }
        send(response, 200, await engine.probeVideo(body.url));
        return;
      }

      if (route === '/api/video' && method === 'POST') {
        const body = await readJson<VideoInit>(request);
        send(response, 201, await engine.addVideo(body));
        return;
      }

      // The browser button's subtitle rows: the chosen track is saved as .srt.
      if (route === '/api/video/subtitles' && method === 'POST') {
        const body = await readJson<{ url?: string; lang?: string; title?: string; token?: string }>(request);
        if (!tokenOk(request, body.token)) {
          send(response, 401, { error: 'invalid extension token' });
          return;
        }
        if (!body.url || !body.lang) {
          send(response, 400, { error: 'url and lang are required' });
          return;
        }
        const saved = await engine.downloadSubtitles({ url: body.url, lang: body.lang, title: body.title });
        send(response, 200, { ok: true, ...saved });
        return;
      }

      // The browser extension's "Download this video" button: the desktop app
      // opens its video dialog for that page, where the qualities are listed.
      if (route === '/api/video/handoff' && method === 'POST') {
        const body = await readJson<{ url?: string; formatId?: string; token?: string }>(request);
        if (!tokenOk(request, body.token)) {
          send(response, 401, { error: 'invalid extension token' });
          return;
        }
        if (!body.url || !/^https?:\/\//i.test(body.url)) {
          send(response, 400, { error: 'url is required' });
          return;
        }
        if (!host.onVideoPage) {
          send(response, 400, { error: 'not available outside the desktop app' });
          return;
        }
        host.onVideoPage({ url: body.url, formatId: typeof body.formatId === 'string' ? body.formatId : undefined });
        send(response, 200, { opened: true });
        return;
      }

      if (route === '/api/probe' && method === 'POST') {
        const body = await readJson<{ url?: string }>(request);
        if (!body.url) {
          send(response, 400, { error: 'url is required' });
          return;
        }
        send(response, 200, await engine.probe(body.url));
        return;
      }

      if (route === '/api/settings') {
        if (method === 'GET') {
          send(response, 200, engine.getSettings());
          return;
        }
        if (method === 'POST') {
          const patch = await readJson<Partial<Settings>>(request);
          send(response, 200, engine.updateSettings(patch));
          return;
        }
      }

      if (route === '/api/options') {
        if (method === 'GET') {
          send(response, 200, engine.getOptions());
          return;
        }
        if (method === 'POST') {
          const patch = await readJson<Partial<Options>>(request);
          const updated = engine.setOptions(patch);
          // A changed Save To path also creates its per-category folders.
          void engine.ensureCategoryDirs();
          send(response, 200, updated);
          return;
        }
      }

      if (route === '/api/queues') {
        if (method === 'GET') {
          send(response, 200, engine.getQueues());
          return;
        }
        if (method === 'POST') {
          const body = await readJson<Partial<QueueConfig>>(request);
          if (!body.name) {
            send(response, 400, { error: 'queue name is required' });
            return;
          }
          send(response, 200, engine.setQueueConfig(body.name, body));
          return;
        }
      }

      if (route === '/api/queues/remove' && method === 'POST') {
        const body = await readJson<{ name?: string }>(request);
        if (!body.name || typeof body.name !== 'string') {
          send(response, 400, { error: 'queue name is required' });
          return;
        }
        send(response, 200, engine.removeQueue(body.name));
        return;
      }

      if (route === '/api/batch' && method === 'POST') {
        const body = await readJson<{
          pattern?: string;
          from?: string;
          to?: string;
          queue?: string;
          startNow?: boolean;
          headers?: Record<string, string>;
          dir?: string;
        }>(request);
        const expanded = expandBatch({ pattern: body.pattern ?? '', from: body.from ?? '', to: body.to ?? '' });
        if ('error' in expanded) {
          send(response, 400, { error: expanded.error });
          return;
        }
        const jobs = await engine.addMany(
          expanded.result.urls.map((url) => ({
            url,
            queue: body.queue,
            dir: body.dir,
            headers: body.headers,
            startNow: body.startNow !== false,
          })),
        );
        send(response, 201, { jobs, count: jobs.length, truncated: expanded.result.truncated });
        return;
      }

      if (route === '/api/grabber/crawl' && method === 'POST') {
        const body = await readJson<Partial<GrabberOptions>>(request);
        send(response, 200, await crawlSite(body));
        return;
      }

      if (route === '/api/scheduler') {
        if (method === 'GET') {
          send(response, 200, engine.getScheduler());
          return;
        }
        if (method === 'POST') {
          const body = await readJson<Partial<SchedulerTask>>(request);
          send(response, 201, engine.addSchedulerTask(body));
          return;
        }
      }

      const schedulerRoute = /^\/api\/scheduler\/([\w-]+)(?:\/([\w-]+))?$/.exec(route);
      if (schedulerRoute && method === 'POST') {
        const [, id, action] = schedulerRoute;
        if (action === 'remove') {
          engine.removeSchedulerTask(id);
          send(response, 200, engine.getScheduler());
          return;
        }
        const body = await readJson<Partial<SchedulerTask>>(request);
        const updated = engine.updateSchedulerTask(id, body);
        if (!updated) {
          send(response, 404, { error: 'task not found' });
          return;
        }
        send(response, 200, updated);
        return;
      }

      if (route === '/api/queue' && method === 'POST') {
        // With a name only that queue starts/stops; without one it is the
        // master switch for every queue (the toolbar button and tray menu).
        const body = await readJson<{ running?: boolean; name?: string }>(request);
        if (body.name) {
          if (body.running) engine.startQueue(body.name);
          else engine.stopQueue(body.name);
        } else {
          engine.setQueueRunning(Boolean(body.running));
        }
        send(response, 200, engine.getStats());
        return;
      }

      if (route === '/api/actions' && method === 'POST') {
        const body = await readJson<{ type?: string }>(request);
        switch (body.type) {
          case 'startAll':
            await engine.startAll();
            break;
          case 'stopAll':
            engine.pauseAll();
            break;
          case 'removeCompleted':
            await engine.removeCompleted();
            break;
          default:
            send(response, 400, { error: 'unknown action' });
            return;
        }
        send(response, 200, engine.getSnapshot());
        return;
      }

      if (route === '/api/pick' && method === 'POST') {
        const body = await readJson<{ mode?: 'file' | 'dir'; initial?: string }>(request);
        if (body.mode === 'dir' && host.pickDirectory) {
          send(response, 200, { path: await host.pickDirectory(body.initial ?? '') });
          return;
        }
        if (host.pickSavePath) {
          send(response, 200, { path: await host.pickSavePath(body.initial ?? '') });
          return;
        }
        send(response, 200, { path: null, unsupported: true });
        return;
      }

      /* --------------------------------------------------------- BitTorrent */

      if (route === '/api/torrent/state' && method === 'GET') {
        if (!torrent) {
          send(response, 503, { error: 'the torrent engine is only available in the desktop app' });
          return;
        }
        send(response, 200, torrent.state());
        return;
      }

      if (route === '/api/torrent/inspect' && method === 'POST') {
        if (!torrent) {
          send(response, 503, { error: 'the torrent engine is only available in the desktop app' });
          return;
        }
        const body = await readJson<{ magnet?: string; data?: string }>(request);
        if (body.data) {
          const parsed = parseTorrentFile(Buffer.from(body.data, 'base64'));
          send(response, 200, {
            source: 'file',
            name: parsed.meta.name,
            infoHash: parsed.meta.infoHash,
            totalLength: parsed.files.reduce((sum, file) => sum + file.length, 0),
            files: parsed.files.map((file) => ({ ...file, selected: true, priority: 'normal' })),
            trackers: parsed.trackers,
            meta: parsed.meta,
          });
          return;
        }
        const parsed = parseMagnet(body.magnet ?? '');
        if (!parsed) {
          send(response, 400, { error: 'رابط magnet غير صالح' });
          return;
        }
        send(response, 200, {
          source: 'magnet',
          name: parsed.name || parsed.infoHash.slice(0, 12),
          infoHash: parsed.infoHash,
          totalLength: 0,
          files: [],
          trackers: parsed.trackers,
          meta: null,
        });
        return;
      }

      if (route === '/api/torrent/add' && method === 'POST') {
        if (!torrent) {
          send(response, 503, { error: 'the torrent engine is only available in the desktop app' });
          return;
        }
        const body = await readJson<{
          magnet?: string;
          name?: string;
          data?: string;
          dir?: string;
          start?: boolean;
          sequential?: boolean;
          files?: number[];
        }>(request);
        const options = { dir: body.dir, start: body.start, sequential: body.sequential, selectedFiles: body.files };
        const item = body.data
          ? await torrent.addTorrentFile(Buffer.from(body.data, 'base64'), body.name || 'upload.torrent', options)
          : await torrent.addMagnet(body.magnet ?? '', options);
        send(response, 201, item);
        return;
      }

      if (route === '/api/torrent/action' && method === 'POST') {
        if (!torrent) {
          send(response, 503, { error: 'the torrent engine is only available in the desktop app' });
          return;
        }
        const body = await readJson<{
          action?: string;
          id?: string;
          deleteData?: boolean;
          sequential?: boolean;
          files?: number[];
          index?: number;
          priority?: 'low' | 'normal' | 'high';
          url?: string;
          download?: number;
          upload?: number;
          patch?: Partial<TorrentSettings>;
        }>(request);
        if (body.action === 'settings' && body.patch) {
          // The renderer stores this reply as the whole torrent state, so it must
          // be a state snapshot. Returning the settings object made `state.stats`
          // undefined and blanked the torrent window on every save.
          await torrent.setSettings(body.patch);
          send(response, 200, torrent.state());
          return;
        }
        if (body.action === 'pauseAll') {
          await torrent.pauseAll();
          send(response, 200, torrent.state());
          return;
        }
        if (body.action === 'resumeAll') {
          await torrent.resumeAll();
          send(response, 200, torrent.state());
          return;
        }
        const id = body.id ?? '';
        switch (body.action) {
          case 'pause':
            await torrent.pause(id);
            break;
          case 'resume':
            await torrent.resume(id);
            break;
          case 'remove':
            await torrent.remove(id, body.deleteData === true);
            break;
          case 'recheck':
            await torrent.recheck(id);
            break;
          case 'moveUp':
            await torrent.move(id, 'up');
            break;
          case 'moveDown':
            await torrent.move(id, 'down');
            break;
          case 'sequential':
            await torrent.setSequential(id, body.sequential === true);
            break;
          case 'files':
            await torrent.setFiles(id, Array.isArray(body.files) ? body.files : []);
            break;
          case 'priority':
            await torrent.setPriority(id, Number(body.index), body.priority ?? 'normal');
            break;
          case 'priorityAll':
            await torrent.setPriorityAll(id, body.priority ?? 'normal');
            break;
          case 'limit':
            await torrent.setLimit(id, { download: Number(body.download), upload: Number(body.upload) });
            break;
          case 'addTracker':
            await torrent.addTracker(id, body.url ?? '');
            break;
          case 'removeTracker':
            await torrent.removeTracker(id, body.url ?? '');
            break;
          default:
            send(response, 400, { error: 'unknown action' });
            return;
        }
        send(response, 200, torrent.state());
        return;
      }

      if (route === '/api/torrent/details' && method === 'GET') {
        if (!torrent) {
          send(response, 503, { error: 'the torrent engine is only available in the desktop app' });
          return;
        }
        send(response, 200, await torrent.details(url.searchParams.get('id') ?? ''));
        return;
      }

      if (route === '/api/torrent/magnet' && method === 'GET') {
        if (!torrent) {
          send(response, 503, { error: 'the torrent engine is only available in the desktop app' });
          return;
        }
        send(response, 200, { magnet: torrent.magnetFor(url.searchParams.get('id') ?? '') });
        return;
      }

      if (route === '/api/duplicates/check' && method === 'POST') {
        const body = await readJson<{ url?: string; dir?: string; filename?: string }>(request);
        if (!body.url) {
          send(response, 400, { error: 'url is required' });
          return;
        }
        send(response, 200, await engine.checkDuplicate({ url: body.url, dir: body.dir, filename: body.filename }));
        return;
      }

      // Opens a path reported by the duplicate check that is not one of the jobs.
      if (route === '/api/reveal' && method === 'POST') {
        const body = await readJson<{ path?: string; mode?: 'open' | 'folder' }>(request);
        if (!body.path) {
          send(response, 400, { error: 'path is required' });
          return;
        }
        if (body.mode === 'folder') {
          if (!host.showItemInFolder) {
            send(response, 400, { error: 'not available outside the desktop app' });
            return;
          }
          host.showItemInFolder(body.path);
          send(response, 200, { ok: true });
          return;
        }
        if (!host.openPath) {
          send(response, 400, { error: 'not available outside the desktop app' });
          return;
        }
        const error = await host.openPath(body.path);
        if (error) {
          send(response, 400, { error });
          return;
        }
        send(response, 200, { ok: true });
        return;
      }

      const jobRoute = /^\/api\/downloads\/([\w-]+)(?:\/([\w-]+))?$/.exec(route);
      if (jobRoute) {
        const [, id, action] = jobRoute;
        const job = engine.getJob(id);
        if (!job) {
          send(response, 404, { error: 'download not found' });
          return;
        }

        if (method === 'GET' && !action) {
          send(response, 200, job);
          return;
        }

        if (method === 'POST' && action) {
          switch (action) {
            case 'start':
            case 'resume': {
              // `queue: true` starts the item the way its queue does: in the
              // background, behind its own tray icon.
              const body = await readJson<{ queue?: boolean }>(request).catch(() => ({}) as { queue?: boolean });
              void engine.start(id, body.queue ? 'queue' : 'manual');
              break;
            }
            case 'pause':
            case 'stop':
              engine.pause(id);
              break;
            case 'restart':
              void engine.restart(id);
              break;
            case 'remove': {
              const body = await readJson<{ deleteFile?: boolean }>(request);
              await engine.remove(id, { deleteFile: Boolean(body.deleteFile) });
              send(response, 200, { removed: true });
              return;
            }
            case 'move': {
              const body = await readJson<{ direction?: 'up' | 'down' }>(request);
              const moved = engine.moveJob(id, body.direction === 'down' ? 'down' : 'up');
              if (!moved) {
                send(response, 400, { error: 'already at the edge of its queue' });
                return;
              }
              send(response, 200, engine.getSnapshot());
              return;
            }
            case 'refresh-check': {
              const body = await readJson<{ url?: string; headers?: Record<string, string> }>(request);
              if (!body.url) {
                send(response, 400, { error: 'url is required' });
                return;
              }
              send(response, 200, await engine.checkRefreshAddress(id, body.url, body.headers ?? {}));
              return;
            }
            case 'location': {
              const body = await readJson<{ dir?: string; filename?: string; path?: string }>(request);
              const targetPath = typeof body.path === 'string' ? body.path : '';
              if (targetPath.trim()) {
                // The properties dialog's Browse/Move action: move a finished
                // file, or retarget an unfinished download.
                send(response, 200, await engine.changeSavePath(id, targetPath));
                return;
              }
              const dir = typeof body.dir === 'string' ? body.dir : '';
              const filename = typeof body.filename === 'string' ? body.filename : '';
              if (!dir.trim() && !filename.trim()) {
                send(response, 400, { error: 'path, dir or filename is required' });
                return;
              }
              send(response, 200, await engine.relocateJobFile(id, { dir, filename }));
              return;
            }
            case 'unqueue':
              engine.unqueue(id);
              send(response, 200, engine.getSnapshot());
              return;
            case 'refresh': {
              const body = await readJson<{ url?: string; headers?: Record<string, string>; start?: boolean }>(request);
              if (!body.url) {
                send(response, 400, { error: 'url is required' });
                return;
              }
              // `start: false` repairs the address only; the dialog then just
              // confirms the reception and starts no download.
              await engine.refreshAddress(id, body.url, body.headers ?? {}, body.start !== false);
              send(response, 200, engine.getSnapshot());
              return;
            }
            case 'options': {
              const body = await readJson<{
                maxConnections?: number;
                speedLimit?: number;
                queue?: string;
                completion?: Partial<JobCompletion>;
              }>(request);
              engine.setJobOptions(id, body);
              break;
            }
            case 'openWith': {
              if (!host.openWith) {
                send(response, 400, { error: 'not available outside the desktop app' });
                return;
              }
              host.openWith(job.savePath);
              break;
            }
            case 'open': {
              if (!host.openPath) {
                send(response, 400, { error: 'not available outside the desktop app' });
                return;
              }
              const error = await host.openPath(job.savePath);
              if (error) {
                send(response, 400, { error });
                return;
              }
              break;
            }
            case 'folder': {
              if (!host.showItemInFolder) {
                send(response, 400, { error: 'not available outside the desktop app' });
                return;
              }
              host.showItemInFolder(job.savePath);
              break;
            }
            default:
              send(response, 400, { error: 'unknown action' });
              return;
          }
          send(response, 200, engine.getSnapshot());
          return;
        }
      }

      if (route === '/api/state' && method === 'POST') {
        send(response, 405, { error: 'method not allowed' });
        return;
      }

      if (method === 'GET') {
        await serveStatic(route, response, staticDir);
        return;
      }

      send(response, 404, { error: 'not found' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      log?.(`[bridge] request ${method} ${route} failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      send(response, 400, { error: message });
    }
  });

  const port = await listen(server, options.port ?? 0);
  const origin = `http://127.0.0.1:${port}`;

  return {
    port,
    origin,
    close: async () => {
      offUpdate();
      offCompleted();
      offPlaylist?.();
      offTorrent?.();
      for (const client of clients) client.end();
      clients.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function serveStatic(
  route: string,
  response: http.ServerResponse,
  staticDir: string | undefined,
): Promise<void> {
  if (!staticDir) {
    send(response, 404, { error: 'not found' });
    return;
  }
  const root = path.resolve(staticDir);
  const relative = route === '/' ? 'index.html' : decodeURIComponent(route).replace(/^\/+/, '');
  let file = path.resolve(root, relative);
  if (!file.startsWith(root)) {
    send(response, 403, { error: 'forbidden' });
    return;
  }
  let stat = await fsp.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) {
    file = path.join(root, 'index.html');
    stat = await fsp.stat(file).catch(() => null);
  }
  if (!stat) {
    send(response, 404, { error: 'not found' });
    return;
  }
  response.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': file.endsWith('index.html') ? 'no-store' : 'public, max-age=3600',
  });
  fs.createReadStream(file).pipe(response);
}
