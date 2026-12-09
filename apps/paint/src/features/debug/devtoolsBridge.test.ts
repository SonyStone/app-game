import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import type { Plugin } from 'vite';
import { WebSocket } from 'ws';
import { devtoolsBridge, loopbackHost } from '../../../devtoolsBridge';
import { devtoolsCredentialPath } from '../../../scripts/paint-devtools/credential.mjs';
import { devtoolsClientProtocolPrefix, devtoolsInstanceProtocolPrefix } from '../../../scripts/paint-devtools/limits.mjs';
import { paintDevtoolsSocketPath } from './devtoolsPath';

const servers: { close(): Promise<void> }[] = [];

afterEach(async () => {
  const open = servers.splice(0);
  await Promise.all(open.map((server) => server.close()));
});

it('warns and skips the bridge when Vite has no HTTP server', () => {
  const warnings: string[] = [];
  configureBridge(devtoolsBridge(), {
    httpServer: undefined,
    config: {
      logger: { info() {}, warn(message: string) { warnings.push(message); }, error() {} },
      server: {}
    }
  });
  expect(warnings.join('\n')).toMatch(/middleware mode/);
});

it('writes a private credential and rejects unauthenticated or foreign-origin upgrades', async () => {
  const bridge = await startBridge();
  const file = devtoolsCredentialPath(bridge.port);
  expect(statSync(file).mode & 0o777).toBe(0o600);

  const unauthenticated = await rejectedSocket(bridge.port);
  expect(unauthenticated.status).toBe(403);
  expect(unauthenticated.body).toMatch(/token|Origin/);

  const wrongOrigin = await rejectedSocket(bridge.port, { origin: 'https://evil.example' });
  expect(wrongOrigin.status).toBe(403);
  expect(wrongOrigin.body).toMatch(/Origin/);

  const rebound = await rawUpgrade(bridge.port, [
    `Host: evil.test:${bridge.port}`,
    `Origin: http://evil.test:${bridge.port}`
  ]);
  expect(rebound.status).toBe(403);
  expect(rebound.body).toMatch(/Origin/);

  const badToken = await rawUpgrade(bridge.port, [
    `Host: 127.0.0.1:${bridge.port}`,
    `Origin: http://127.0.0.1:${bridge.port}`,
    `Sec-WebSocket-Protocol: ${devtoolsClientProtocolPrefix}not-the-token`
  ]);
  expect(badToken.status).toBe(401);
  expect(badToken.body).toMatch(/token/);

  const credential = JSON.parse(readFileSync(file, 'utf8')) as { token: string; instance: string };
  const wrongInstance = await rawUpgrade(bridge.port, [
    `Host: 127.0.0.1:${bridge.port}`,
    `Origin: http://127.0.0.1:${bridge.port}`,
    `Sec-WebSocket-Protocol: ${devtoolsClientProtocolPrefix}${credential.token}, ${devtoolsInstanceProtocolPrefix}not-the-instance`
  ]);
  expect(wrongInstance.status).toBe(401);
  expect(wrongInstance.body).toMatch(/instance/);

  const client = new WebSocket(socketUrl(bridge.port), [
    `${devtoolsClientProtocolPrefix}${credential.token}`,
    `${devtoolsInstanceProtocolPrefix}${credential.instance}`
  ]);
  client.on('error', () => {});
  await opened(client);
  client.send(JSON.stringify({ type: 'client.hello' }));
  await delay(30);
  expect(client.readyState).toBe(WebSocket.OPEN);
  client.close();

  const tab = new WebSocket(socketUrl(bridge.port), { origin: `http://127.0.0.1:${bridge.port}` });
  await opened(tab);
  tab.send(JSON.stringify({ type: 'tab.hello', sessionId: 'tab-1', url: `http://127.0.0.1:${bridge.port}/`, title: 'Paint' }));
  await delay(30);
  expect(tab.readyState).toBe(WebSocket.OPEN);
  tab.close();
  await Promise.all([onceClose(client), onceClose(tab)]);

  await bridge.close();
  expect(() => statSync(file)).toThrow();
});

it('drops a client socket that stops answering pings, and keeps one that answers', async () => {
  const bridge = await startBridge({ clientPingMs: 40 });
  const credential = JSON.parse(readFileSync(devtoolsCredentialPath(bridge.port), 'utf8')) as { token: string; instance: string };
  const protocols = [`${devtoolsClientProtocolPrefix}${credential.token}`, `${devtoolsInstanceProtocolPrefix}${credential.instance}`];
  const responsive = new WebSocket(socketUrl(bridge.port), protocols);
  const hung = new WebSocket(socketUrl(bridge.port), protocols, { autoPong: false });
  const tab = new WebSocket(socketUrl(bridge.port), { origin: `http://127.0.0.1:${bridge.port}`, autoPong: false });
  await Promise.all([opened(responsive), opened(hung), opened(tab)]);
  tab.send(JSON.stringify({ type: 'tab.hello', sessionId: 'tab-1', url: `http://127.0.0.1:${bridge.port}/`, title: 'Paint' }));
  await delay(300);

  expect(hung.readyState).toBe(WebSocket.CLOSED);
  expect(responsive.readyState).toBe(WebSocket.OPEN);
  expect(tab.readyState).toBe(WebSocket.OPEN);
  responsive.close();
  tab.close();
});

async function startBridge(options: Parameters<typeof devtoolsBridge>[0] = {}) {
  const httpServer = createServer();
  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const address = httpServer.address() as AddressInfo;
  configureBridge(devtoolsBridge(options), {
    httpServer,
    config: {
      logger: { info() {}, warn() {}, error(message: string) { throw new Error(message); } },
      server: { https: false }
    }
  } as never);

  let closed = false;
  const handle = {
    port: address.port,
    async close() {
      if (closed || !httpServer.listening) {
        closed = true;
        return;
      }

      closed = true;
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => error ? reject(error) : resolve());
      });
    }
  };
  servers.push(handle);
  return handle;
}

function configureBridge(plugin: Plugin, server: unknown) {
  const configure = plugin.configureServer;

  if (typeof configure !== 'function') {
    throw new Error('Paint DevTools bridge is missing configureServer.');
  }

  const hook = configure as unknown as (this: void, server: unknown) => void;
  hook(server);
}

function socketUrl(port: number) {
  return `ws://127.0.0.1:${port}${paintDevtoolsSocketPath}`;
}

function rejectedSocket(port: number, options?: { origin?: string }) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const ws = new WebSocket(socketUrl(port), { handshakeTimeout: 2_000, origin: options?.origin });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for the DevTools upgrade to be rejected.'));
    }, 2_000);
    ws.on('error', () => {
      // unexpected-response carries the HTTP status.
    });
    ws.on('unexpected-response', (_request, response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      });
      response.on('end', () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    ws.on('open', () => {
      clearTimeout(timer);
      ws.terminate();
      reject(new Error('DevTools upgrade opened.'));
    });
  });
}

function rawUpgrade(port: number, headers: string[]) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timed out waiting for the raw DevTools upgrade.'));
    }, 2_000);
    let data = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      data = Buffer.concat([data, bytes]);
      const text = data.toString('utf8');
      const split = text.indexOf('\r\n\r\n');

      if (split < 0) {
        return;
      }

      clearTimeout(timer);
      socket.end();
      const status = Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1]);
      resolve({ status, body: text.slice(split + 4) });
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on('connect', () => {
      socket.write([
        `GET ${paintDevtoolsSocketPath} HTTP/1.1`,
        ...headers,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        '',
        ''
      ].join('\r\n'));
    });
  });
}

function opened(ws: WebSocket) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for the DevTools socket to open.')), 2_000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('close', (code, reason) => {
      clearTimeout(timer);
      reject(new Error(`Closed ${code} ${reason.toString()} before open.`));
    });
  });
}

function onceClose(ws: WebSocket) {
  if (ws.readyState === WebSocket.CLOSED) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => ws.once('close', () => resolve()));
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

it('publishes the loopback address a client can dial for the address Vite bound', () => {
  expect(loopbackHost('::1')).toBe('[::1]');
  expect(loopbackHost('127.0.0.1')).toBe('127.0.0.1');
  expect(loopbackHost('0.0.0.0')).toBe('127.0.0.1');
  expect(loopbackHost('::')).toBe('127.0.0.1');
  expect(loopbackHost(undefined)).toBe('127.0.0.1');
});
