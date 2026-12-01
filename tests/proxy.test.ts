import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { proxiedFetch, proxyUrlFromCustom, setProxyUrl } from '../src/core/proxy';
import type { OptionsProxy, ProxyEntry } from '../src/core/types';

const emptyEntry = (): ProxyEntry => ({ host: '', port: 0, username: '', password: '' });

const options = (patch: Partial<OptionsProxy>): OptionsProxy => ({
  mode: 'custom',
  http: emptyEntry(),
  https: emptyEntry(),
  ftp: emptyEntry(),
  socks4: emptyEntry(),
  socks5: emptyEntry(),
  ...patch,
});

let origin: http.Server;
let proxy: http.Server;
let originPort = 0;
let proxyPort = 0;
let proxyHits = 0;
let originHits = 0;

beforeAll(async () => {
  origin = http.createServer((_request, response) => {
    originHits += 1;
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('proxied-ok');
  });
  await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve));
  originPort = (origin.address() as AddressInfo).port;

  // A tiny HTTP proxy that supports both absolute-form requests and CONNECT.
  proxy = http.createServer((request, response) => {
    proxyHits += 1;
    const target = new URL(String(request.url));
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: request.method,
        headers: request.headers,
      },
      (upstreamResponse) => {
        response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      },
    );
    upstream.on('error', () => response.destroy());
    request.pipe(upstream);
  });
  proxy.on('connect', (request, clientSocket, head) => {
    proxyHits += 1;
    const [host, port] = String(request.url).split(':');
    const upstream = net.connect(Number(port) || 80, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  proxyPort = (proxy.address() as AddressInfo).port;
});

afterAll(async () => {
  setProxyUrl(null);
  await new Promise<void>((resolve) => proxy.close(() => resolve()));
  await new Promise<void>((resolve) => origin.close(() => resolve()));
});

describe('engine proxy', () => {
  it('fetches directly while no proxy is configured', async () => {
    setProxyUrl(null);
    const response = await proxiedFetch(`http://127.0.0.1:${originPort}/file`);
    expect(await response.text()).toBe('proxied-ok');
    expect(proxyHits).toBe(0);
  });

  it('tunnels engine traffic through the configured proxy', async () => {
    setProxyUrl(`http://127.0.0.1:${proxyPort}`);
    const response = await proxiedFetch(`http://127.0.0.1:${originPort}/file`);
    expect(await response.text()).toBe('proxied-ok');
    expect(proxyHits).toBeGreaterThan(0);
    expect(originHits).toBeGreaterThan(0);
    setProxyUrl(null);
  });

  it('builds the proxy URL from the custom HTTP/HTTPS entries', () => {
    expect(proxyUrlFromCustom(options({}))).toBeNull();
    expect(
      proxyUrlFromCustom(
        options({ http: { host: 'proxy.local', port: 3128, username: '', password: '' } }),
      ),
    ).toBe('http://proxy.local:3128');
    expect(
      proxyUrlFromCustom(
        options({
          http: { host: 'proxy.local', port: 3128, username: '', password: '' },
          https: { host: 'secure.local', port: 8443, username: 'u', password: 'p@ss' },
        }),
      ),
    ).toBe('http://u:p%40ss@secure.local:8443');
    // A bare https:// prefix in the host field is accepted.
    expect(
      proxyUrlFromCustom(options({ http: { host: 'https://proxy.local', port: 8080, username: '', password: '' } })),
    ).toBe('http://proxy.local:8080');
  });
});
