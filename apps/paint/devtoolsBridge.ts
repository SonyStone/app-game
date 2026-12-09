import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { Duplex } from 'node:stream';
import type { Plugin } from 'vite';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { removeDevtoolsCredential, writeDevtoolsCredential } from './scripts/paint-devtools/credential.mjs';
import { devtoolsPairFragmentKey, maxPayloadBytes } from './scripts/paint-devtools/limits.mjs';
import { authorizeDevtoolsUpgrade, devtoolsTokensEqual, parseWebSocketProtocols, tokenFromProtocols } from './src/features/debug/devtoolsAuth';
import { paintDevtoolsSocketPath } from './src/features/debug/devtoolsPath';
import { createDevtoolsRouter, type DevtoolsPeer } from './src/features/debug/devtoolsRouter';

const protocolToken = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;

/**
 * Dev-only WebSocket bridge at {@link paintDevtoolsSocketPath}. Browser tabs and the
 * stdio MCP server meet here. `apply: 'serve'` keeps it out of `vite build`.
 *
 * On listen, writes `{ url, token, pid }` to `os.tmpdir()/paint-devtools-<uid>/<port>.json`
 * with mode 0600 and deletes that file when the server closes. The directory is
 * 0700. The file is outside Vite's served tree. MCP clients connect from loopback
 * and offer `paint-devtools.<token>` as a WebSocket subprotocol (`PAINT_DEVTOOLS_TOKEN`
 * overrides the file for the client). The token is not accepted from the query
 * string, and the `Host` header is not used to authorize an `Origin`.
 *
 * Loopback tabs must send an `Origin` of `localhost`, `127.0.0.1`, or `[::1]` on
 * this port, or Vite's `server.origin` when that is set. Set `PAINT_DEVTOOLS_LAN=1`
 * to also accept tabs from other machines. The terminal then prints
 * `http://<lan-ip>:<port>/#paint-devtools-pair=<token>`. The page stores that token
 * and offers it as `paint-devtools-pair.<token>`. LAN tabs without it are rejected.
 * Clients stay loopback-only. Rejected upgrades get HTTP 401 or 403 before the
 * WebSocket handshake. A socket's role is fixed at upgrade time.
 */
export function devtoolsBridge(): Plugin {
  return {
    name: 'paint-devtools-bridge',
    apply: 'serve',
    configureServer(server) {
      const httpServer = server.httpServer;

      if (!httpServer) {
        server.config.logger.warn(
          'Paint DevTools bridge skipped: Vite has no HTTP server (middleware mode). MCP clients cannot attach.'
        );
        return;
      }

      const token = randomBytes(32).toString('hex');
      const pairToken = randomBytes(32).toString('hex');
      const allowLanTabs = process.env.PAINT_DEVTOOLS_LAN === '1';
      const router = createDevtoolsRouter();
      const sockets = new WebSocketServer({
        noServer: true,
        maxPayload: maxPayloadBytes,
        handleProtocols(protocols) {
          return selectProtocol(protocols, token);
        }
      });
      let credentialPort: number | undefined;

      const publishCredential = () => {
        const address = httpServer.address();
        const port = address && typeof address === 'object' ? address.port : undefined;

        if (!port) {
          server.config.logger.warn('Paint DevTools bridge has no listening port; the credential file was not written.');
          return;
        }

        credentialPort = port;
        const https = Boolean(server.config.server.https);
        const url = `${https ? 'https' : 'http'}://127.0.0.1:${port}`;

        try {
          writeDevtoolsCredential(port, { url, token, pid: process.pid });
        } catch (error) {
          server.config.logger.error(
            `Paint DevTools could not write its credential file: ${error instanceof Error ? error.message : String(error)}`
          );
        }

        if (!allowLanTabs) {
          return;
        }

        const hosts = devtoolsLanHosts();

        if (hosts.length === 0) {
          server.config.logger.warn('Paint DevTools LAN mode is on, but no LAN address was found to print a pairing URL.');
          return;
        }

        for (const host of hosts) {
          const scheme = https ? 'https' : 'http';
          server.config.logger.info(
            `Paint DevTools LAN pairing: ${scheme}://${host}:${port}/#${devtoolsPairFragmentKey}=${pairToken}`
          );
        }
      };

      const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        const pathname = requestPath(request);

        if (pathname !== paintDevtoolsSocketPath) {
          return;
        }

        const address = httpServer.address();
        const port = address && typeof address === 'object' ? address.port : undefined;

        if (!port) {
          rejectUpgrade(socket, 403, 'Paint DevTools bridge is not listening.');
          return;
        }

        const decision = authorizeDevtoolsUpgrade({
          originHeader: headerValue(request.headers.origin),
          encrypted: socketIsEncrypted(request),
          port,
          configuredOrigin: typeof server.config.server.origin === 'string' ? server.config.server.origin : undefined,
          allowedHosts: server.config.server.allowedHosts,
          lanHosts: allowLanTabs ? devtoolsLanHosts() : [],
          remoteAddress: request.socket.remoteAddress,
          protocols: parseWebSocketProtocols(request.headers['sec-websocket-protocol']),
          token,
          pairToken,
          allowLanTabs
        });

        if (!decision.ok) {
          server.config.logger.warn(`Paint DevTools rejected a WebSocket (${decision.status}): ${decision.reason}`);
          rejectUpgrade(socket, decision.status, decision.reason);
          return;
        }

        sockets.handleUpgrade(request, socket, head, (ws) => {
          const peer = peerFor(ws);
          router.bind(peer, decision.role);
          ws.on('error', () => router.disconnect(peer));
          ws.on('message', (data) => router.receive(peer, frameText(data)));
          ws.on('close', () => router.disconnect(peer));
        });
      };

      const closeBridge = () => {
        httpServer.off('upgrade', onUpgrade);

        if (credentialPort !== undefined) {
          const port = credentialPort;
          credentialPort = undefined;

          try {
            removeDevtoolsCredential(port);
          } catch (error) {
            server.config.logger.error(
              `Paint DevTools could not remove its credential file: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }

        sockets.close();
      };

      if (httpServer.listening) {
        publishCredential();
      } else {
        httpServer.once('listening', publishCredential);
      }

      httpServer.on('upgrade', onUpgrade);
      httpServer.once('close', closeBridge);
      server.config.logger.info(`Paint DevTools WebSocket listening on ${paintDevtoolsSocketPath}`);
    }
  };
}

function selectProtocol(protocols: Set<string>, token: string) {
  for (const protocol of protocols) {
    const presented = tokenFromProtocols([protocol]);

    if (presented !== undefined && devtoolsTokensEqual(presented, token) && protocolToken.test(protocol)) {
      return protocol;
    }
  }

  for (const protocol of protocols) {
    if (protocolToken.test(protocol)) {
      return protocol;
    }
  }

  return false;
}

function peerFor(socket: WebSocket): DevtoolsPeer {
  return {
    send(payload) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(payload);
      }
    },
    close() {
      socket.close();
    }
  };
}

function frameText(data: RawData) {
  if (typeof data === 'string') {
    return data;
  }

  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }

  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }

  return Buffer.from(new Uint8Array(data)).toString('utf8');
}

function requestPath(request: IncomingMessage) {
  try {
    return new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  } catch {
    return undefined;
  }
}

function headerValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0];
  }

  return value;
}

function socketIsEncrypted(request: IncomingMessage) {
  const socket = request.socket as { encrypted?: boolean };
  return socket.encrypted === true;
}

/**
 * Answers a rejected upgrade on the raw socket. The WebSocket handshake has not
 * started, so a protocol error during close cannot escape as an unhandled
 * `error` event. The socket is destroyed if the write does not finish.
 */
function rejectUpgrade(socket: Duplex, status: 401 | 403, reason: string) {
  const fail = () => {
    if (!socket.destroyed) {
      socket.destroy();
    }
  };

  socket.on('error', fail);
  const body = Buffer.from(reason, 'utf8');
  const statusText = status === 401 ? 'Unauthorized' : 'Forbidden';
  const payload = Buffer.concat([
    Buffer.from(
      `HTTP/1.1 ${status} ${statusText}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${body.length}\r\n` +
      '\r\n',
      'ascii'
    ),
    body
  ]);
  const force = setTimeout(fail, 1_000);
  socket.end(payload, () => {
    clearTimeout(force);
    fail();
  });
}

/** Non-internal IPv4 addresses, for the LAN pairing URL. */
function devtoolsLanHosts() {
  const hosts: string[] = [];
  const interfaces = networkInterfaces();

  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      const family = entry.family as string | number;

      if (entry.internal || (family !== 'IPv4' && family !== 4)) {
        continue;
      }

      if (!hosts.includes(entry.address)) {
        hosts.push(entry.address);
      }
    }
  }

  return hosts;
}
