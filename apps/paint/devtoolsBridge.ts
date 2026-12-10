import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Plugin } from 'vite';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { canonicalWorktreeRoot, removeDevtoolsCredential, writeDevtoolsCredential } from './scripts/paint-devtools/credential.mjs';
import { launchLeaseProtocol, maxPayloadBytes } from './scripts/paint-devtools/limits.mjs';
import { authorizeDevtoolsUpgrade, devtoolsTokensEqual, parseWebSocketProtocols, tokenFromProtocols } from './src/features/debug/devtoolsAuth';
import { paintDevtoolsSocketPath } from './src/features/debug/devtoolsPath';
import { createDevtoolsRouter, type DevtoolsPeer } from './src/features/debug/devtoolsRouter';

const protocolToken = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;

/**
 * Dev-only WebSocket bridge at {@link paintDevtoolsSocketPath}. Browser tabs and the
 * stdio MCP server meet here. `apply: 'serve'` keeps it out of `vite build`.
 *
 * On listen, writes `{ url, token, pid, instance, worktreeRoot }` to
 * `os.tmpdir()/paint-devtools-<uid>/<port>.json` with mode 0600. On close, that
 * file is removed only when it still holds this server's `instance`, so a new
 * server on the same port keeps its own credential. The directory is 0700 and
 * lives outside Vite's served tree. MCP clients connect from loopback and offer
 * `paint-devtools.<token>` plus `paint-devtools-instance.<instance>`
 * (an MCP started with `--url` can override the token via `PAINT_DEVTOOLS_TOKEN`). The token is
 * not accepted from the query string, and the `Host` header is not used to
 * authorize an `Origin`.
 *
 * Tabs and clients must connect from loopback. A tab's `Origin` must be
 * `localhost`, `127.0.0.1`, or `[::1]` on this port, or Vite's `server.origin`
 * when that is set. A phone or tablet on a USB cable can still attach as that
 * loopback tab: `adb reverse tcp:<port> tcp:<port>`, then open
 * `http://localhost:<port>` on the device. Rejected upgrades get HTTP 401 or
 * 403 before the WebSocket handshake. A socket's role is fixed at upgrade time.
 *
 * The bridge pings each MCP command socket every {@link clientPingMs} and terminates one that missed
 * {@link clientMissedPongs} pongs in a row, so a hung or suspended MCP process releases its attachment. `ws`
 * answers protocol-level pings automatically; tab sockets are not pinged.
 */
export function devtoolsBridge(options: { clientPingMs?: number } = {}): Plugin {
  const pingMs = options.clientPingMs ?? clientPingMs;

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
      const instance = randomBytes(16).toString('hex');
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
        const url = `${https ? 'https' : 'http'}://${loopbackHost(typeof address === 'object' ? address?.address : undefined)}:${port}`;

        try {
          const worktreeRoot = canonicalWorktreeRoot(server.config.root);
          writeDevtoolsCredential(port, { url, token, pid: process.pid, instance, worktreeRoot });
        } catch (error) {
          server.config.logger.error(
            `Paint DevTools could not write its credential file: ${error instanceof Error ? error.message : String(error)}`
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

        const protocols = parseWebSocketProtocols(request.headers['sec-websocket-protocol']);
        const decision = authorizeDevtoolsUpgrade({
          originHeader: headerValue(request.headers.origin),
          encrypted: socketIsEncrypted(request),
          port,
          configuredOrigin: typeof server.config.server.origin === 'string' ? server.config.server.origin : undefined,
          remoteAddress: request.socket.remoteAddress,
          protocols,
          token,
          instance
        });

        if (!decision.ok) {
          server.config.logger.warn(`Paint DevTools rejected a WebSocket (${decision.status}): ${decision.reason}`);
          rejectUpgrade(socket, decision.status, decision.reason);
          return;
        }

        sockets.handleUpgrade(request, socket, head, (ws) => {
          if (decision.role === 'client' && protocols.includes(launchLeaseProtocol)) {
            // A suspended MCP can still own a live Chrome. Its local socket closes when the process exits.
            ws.on('error', () => ws.terminate());
            httpServer.emit(launchLeaseProtocol, ws);
            return;
          }

          const peer = peerFor(ws);
          router.bind(peer, decision.role);
          ws.on('error', () => router.disconnect(peer));
          ws.on('message', (data) => router.receive(peer, frameText(data)));
          ws.on('close', () => router.disconnect(peer));

          if (decision.role === 'client') {
            watchClientLiveness(ws, pingMs);
          }
        });
      };

      const closeBridge = () => {
        httpServer.off('upgrade', onUpgrade);

        if (credentialPort !== undefined) {
          const port = credentialPort;
          credentialPort = undefined;

          try {
            removeDevtoolsCredential(port, instance);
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

/** Ping interval for MCP client sockets. */
export const clientPingMs = 15_000;

/** Consecutive unanswered pings after which a client socket is dropped. */
export const clientMissedPongs = 2;

/** Pings `ws` every `intervalMs` and terminates it once {@link clientMissedPongs} pings in a row went unanswered. */
function watchClientLiveness(ws: WebSocket, intervalMs: number) {
  let missed = 0;
  ws.on('pong', () => {
    missed = 0;
  });
  const timer = setInterval(() => {
    if (missed >= clientMissedPongs) {
      ws.terminate();
      return;
    }

    missed += 1;
    ws.ping();
  }, intervalMs);
  timer.unref();
  ws.on('close', () => clearInterval(timer));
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

/**
 * The loopback host an MCP client dials for a server bound to `bound`: `[::1]` for an IPv6-only loopback bind,
 * otherwise `127.0.0.1`, which reaches IPv4 and wildcard binds (Node's `::` wildcard also accepts IPv4).
 */
export function loopbackHost(bound: string | undefined) {
  return bound === '::1' ? '[::1]' : '127.0.0.1';
}
