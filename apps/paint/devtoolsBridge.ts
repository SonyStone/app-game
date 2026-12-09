import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Plugin } from 'vite';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { removeDevtoolsCredential, writeDevtoolsCredential } from './scripts/paint-devtools/credential.mjs';
import { devtoolsClientProtocolPrefix, maxPayloadBytes } from './scripts/paint-devtools/limits.mjs';
import { authorizeDevtoolsUpgrade, parseWebSocketProtocols, tokenFromProtocols } from './src/features/debug/devtoolsAuth';
import { paintDevtoolsSocketPath } from './src/features/debug/devtoolsPath';
import { createDevtoolsRouter, type DevtoolsPeer } from './src/features/debug/devtoolsRouter';

const protocolToken = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;

/**
 * Dev-only WebSocket bridge at {@link paintDevtoolsSocketPath}. Browser tabs and the
 * stdio MCP server meet here. `apply: 'serve'` keeps it out of `vite build`.
 *
 * On listen, writes `{ url, token, pid }` to `os.tmpdir()/paint-devtools/<port>.json`
 * with mode 0600 and deletes that file when the server closes. The file is outside
 * Vite's served tree. MCP clients connect from loopback and offer
 * `paint-devtools.<token>` as a WebSocket subprotocol (`PAINT_DEVTOOLS_TOKEN`
 * overrides the file for the client). The token is not accepted from the query
 * string.
 *
 * Tabs must send an `Origin` equal to the Host they were served from, or to Vite's
 * `server.origin` when that is set, and must connect from loopback. Set
 * `PAINT_DEVTOOLS_LAN=1` to also accept tabs from other machines on the LAN, such
 * as a tablet opened against this dev server. Clients stay loopback-only even then.
 * Other upgrades are closed with 1008 and a reason. A socket accepted as a tab
 * cannot register as a client.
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
      };

      const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        const pathname = requestPath(request);

        if (pathname !== paintDevtoolsSocketPath) {
          return;
        }

        const decision = authorizeDevtoolsUpgrade({
          originHeader: headerValue(request.headers.origin),
          hostHeader: headerValue(request.headers.host),
          encrypted: socketIsEncrypted(request),
          configuredOrigin: typeof server.config.server.origin === 'string' ? server.config.server.origin : undefined,
          remoteAddress: request.socket.remoteAddress,
          protocols: parseWebSocketProtocols(request.headers['sec-websocket-protocol']),
          token,
          allowLanTabs: process.env.PAINT_DEVTOOLS_LAN === '1'
        });

        sockets.handleUpgrade(request, socket, head, (ws) => {
          if (!decision.ok) {
            server.config.logger.warn(`Paint DevTools closed a WebSocket (${decision.code}): ${decision.reason}`);
            ws.close(decision.code, decision.reason);
            return;
          }

          const peer = peerFor(ws);
          router.bind(peer, decision.role);
          ws.on('message', (data) => router.receive(peer, frameText(data)));
          ws.on('close', () => router.disconnect(peer));
          ws.on('error', () => router.disconnect(peer));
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

    if (presented !== undefined && sameToken(presented, token) && protocolToken.test(protocol)) {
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

function sameToken(presented: string, token: string) {
  const left = Buffer.from(presented);
  const right = Buffer.from(token);

  if (left.length !== right.length || left.length === 0) {
    return false;
  }

  return timingSafeEqual(left, right);
}
