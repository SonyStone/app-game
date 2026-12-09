import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import type { Plugin } from 'vite';
import { WebSocket } from 'ws';
import { devtoolsBridge } from '../../../devtoolsBridge';
import { devtoolsCredentialPath } from '../../../scripts/paint-devtools/credential.mjs';
import { devtoolsClientProtocolPrefix } from '../../../scripts/paint-devtools/limits.mjs';
import { devtoolsAuthCloseCode } from './devtoolsAuth';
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

  const unauthenticated = await closedSocket(bridge.port);
  expect(unauthenticated.code).toBe(devtoolsAuthCloseCode);
  expect(unauthenticated.reason).toMatch(/token|Origin/);

  const wrongOrigin = await closedSocket(bridge.port, { origin: 'https://evil.example' });
  expect(wrongOrigin.code).toBe(devtoolsAuthCloseCode);
  expect(wrongOrigin.reason).toMatch(/Origin/);

  const credential = JSON.parse(readFileSync(file, 'utf8')) as { token: string };
  const client = new WebSocket(socketUrl(bridge.port), [`${devtoolsClientProtocolPrefix}${credential.token}`]);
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

async function startBridge() {
  const httpServer = createServer();
  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const address = httpServer.address() as AddressInfo;
  configureBridge(devtoolsBridge(), {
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

function closedSocket(port: number, options?: { origin?: string }) {
  return new Promise<{ code: number; reason: string }>((resolve, reject) => {
    const ws = new WebSocket(socketUrl(port), { handshakeTimeout: 2_000, origin: options?.origin });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for the DevTools socket to close.'));
    }, 2_000);
    ws.on('error', () => {
      // The close event carries the code.
    });
    ws.on('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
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
