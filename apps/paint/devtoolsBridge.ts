import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Plugin } from 'vite';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { paintDevtoolsSocketPath } from './src/features/debug/devtoolsPath';
import { createDevtoolsRouter, type DevtoolsPeer } from './src/features/debug/devtoolsRouter';

/**
 * Dev-only WebSocket bridge at {@link paintDevtoolsSocketPath}. Browser tabs and the
 * stdio MCP server meet here. `apply: 'serve'` keeps it out of `vite build`.
 */
export function devtoolsBridge(): Plugin {
  return {
    name: 'paint-devtools-bridge',
    apply: 'serve',
    configureServer(server) {
      const httpServer = server.httpServer;

      if (!httpServer) {
        return;
      }

      const router = createDevtoolsRouter();
      const sockets = new WebSocketServer({ noServer: true });

      const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;

        if (pathname !== paintDevtoolsSocketPath) {
          return;
        }

        sockets.handleUpgrade(request, socket, head, (ws) => {
          const peer = peerFor(ws);
          ws.on('message', (data) => router.receive(peer, frameText(data)));
          ws.on('close', () => router.disconnect(peer));
          ws.on('error', () => router.disconnect(peer));
        });
      };

      httpServer.on('upgrade', onUpgrade);
      httpServer.once('close', () => {
        httpServer.off('upgrade', onUpgrade);
        sockets.close();
      });
      server.config.logger.info(`Paint DevTools WebSocket listening on ${paintDevtoolsSocketPath}`);
    }
  };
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
