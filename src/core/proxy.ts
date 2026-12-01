/**
 * Proxy support for the download engine.
 *
 * Node's built-in `fetch` cannot be pointed at a proxy without swapping the
 * global dispatcher, so only the engine's own requests go through `undici`'s
 * fetch with a `ProxyAgent`. Everything else (the loopback bridge, the aria2
 * RPC, the UI) keeps talking directly.
 *
 * HTTP and HTTPS proxies (a CONNECT tunnel) are supported, which covers the
 * "HTTP/HTTPS" entries of Options → Proxy. SOCKS has no dispatcher here yet.
 */
import { ProxyAgent, fetch as undiciFetch } from 'undici';

import type { OptionsProxy } from './types';

type Dispatcher = InstanceType<typeof ProxyAgent>;

let agent: Dispatcher | null = null;

/** Builds `http://user:pass@host:port` from the custom proxy options. */
export function proxyUrlFromCustom(proxy: OptionsProxy): string | null {
  const entry = proxy.https.host ? proxy.https : proxy.http.host ? proxy.http : null;
  if (!entry) return null;
  const host = entry.host.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
  if (!host) return null;
  const port = entry.port || 8080;
  const auth = entry.username ? `${encodeURIComponent(entry.username)}:${encodeURIComponent(entry.password)}@` : '';
  return `http://${auth}${host}:${port}`;
}

/** Activates (or clears) the proxy used by every engine request. */
export function setProxyUrl(url: string | null): void {
  if (agent) {
    void agent.close().catch(() => undefined);
  }
  agent = url ? new ProxyAgent(url) : null;
}

/** True while engine requests are being tunneled through a proxy. */
export function proxyEnabled(): boolean {
  return agent !== null;
}

/**
 * `fetch` for engine traffic. With no proxy configured it is Node's own fetch
 * (identical to before this module existed); with one it uses undici's fetch
 * carrying the ProxyAgent dispatcher.
 */
export async function proxiedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!agent) return fetch(url, init);
  const response = await undiciFetch(url, { ...init, dispatcher: agent } as never);
  return response as unknown as Response;
}
