import { WebSocket as TransportWebSocket } from 'ws';
import { readDevtoolsCredential } from './credential.mjs';
import {
  clientTimerDelay,
  devtoolsClientProtocolPrefix,
  devtoolsInstanceProtocolPrefix,
  maxPayloadBytes
} from './limits.mjs';

/** Must match `paintDevtoolsSocketPath` in src/features/debug/devtoolsPath.ts. */
export const paintDevtoolsSocketPath = '/__paint_devtools_ws';

/**
 * @param {string} url Dev server origin, for example `http://127.0.0.1:3030`.
 */
export function devServerUnreachable(url) {
  return `Paint dev server not reachable at ${url}; start it with pnpm --filter @app-game/paint dev`;
}

/** @param {string} url */
export function noPaintTab(url) {
  return `No Paint browser tab connected; open ${url} in a browser`;
}

/** @param {string} pageUrl */
export function devtoolsWebSocketUrl(pageUrl) {
  const parsed = new URL(pageUrl);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  parsed.pathname = paintDevtoolsSocketPath;
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

/**
 * WebSocket client for the Vite dev bridge. `call` resolves to the tab's JSON value.
 * Connection failures and a missing tab throw the messages agents should show.
 *
 * @param {{
 *   url: string,
 *   token?: string,
 *   instance?: string,
 *   env?: Record<string, string | undefined>,
 *   WebSocket?: typeof WebSocket,
 *   openTimeoutMs?: number
 * }} options
 */
export function createPaintBridge(options) {
  const WebSocketImpl = options.WebSocket ?? TransportWebSocket;
  const httpUrl = options.url;
  const openTimeoutMs = options.openTimeoutMs ?? 5_000;
  /** @type {WebSocket | undefined} */
  let socket;
  /** @type {Promise<WebSocket> | undefined} */
  let opening;
  let sequence = 0;
  /** @type {Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
  const pending = new Map();

  return { call, close };

  /**
   * @param {string} method
   * @param {unknown[]} [args]
   * @param {number} [timeoutMs]
   * @param {string} [sessionId]
   */
  async function call(method, args = [], timeoutMs = 30_000, sessionId) {
    const ws = await open();
    const id = `c${++sequence}`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out after ${timeoutMs} ms waiting for ${method}.`));
      }, clientTimerDelay(timeoutMs));
      pending.set(id, { resolve, reject, timer });

      /** @type {Record<string, unknown>} */
      const message = { type: 'client.call', id, method, args, timeoutMs };

      if (sessionId !== undefined) {
        message.sessionId = sessionId;
      }

      try {
        ws.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function close() {
    socket?.close();
    socket = undefined;
    failPending(new Error('Paint DevTools connection closed.'));
  }

  function open() {
    if (socket && socket.readyState === WebSocketImpl.OPEN) {
      return Promise.resolve(socket);
    }

    if (opening) {
      return opening;
    }

    /** @type {{ token: string, instance?: string, url?: string }} */
    let auth;

    try {
      auth = resolveAuth();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }

    opening = new Promise((resolve, reject) => {
      let settled = false;
      /** @type {WebSocket} */
      let ws;

      try {
        ws = new WebSocketImpl(devtoolsWebSocketUrl(auth.url ?? httpUrl), clientProtocols(auth), {
          maxPayload: maxPayloadBytes
        });
      } catch {
        settled = true;
        opening = undefined;
        reject(new Error(devServerUnreachable(httpUrl)));
        return;
      }

      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let openTimer;
      /** @param {unknown} [event] The `ws` error event names the HTTP status of a refused upgrade. */
      const fail = (event) => {
        if (settled) {
          return;
        }

        settled = true;
        clearTimeout(openTimer);
        opening = undefined;
        const refused = refusedUpgrade(event);
        reject(new Error(
          refused === 401
            ? credentialRejected(httpUrl)
            : refused === 403
              ? `Paint dev server at ${httpUrl} refused the DevTools connection: only loopback clients may connect`
              : devServerUnreachable(httpUrl)
        ));
      };
      openTimer = setTimeout(fail, openTimeoutMs);
      ws.addEventListener('error', fail);
      ws.addEventListener('close', fail);
      ws.addEventListener('open', () => {
        if (settled) {
          ws.close();
          return;
        }

        settled = true;
        clearTimeout(openTimer);
        opening = undefined;
        socket = ws;
        ws.send(JSON.stringify({ type: 'client.hello' }));
        ws.addEventListener('message', onMessage);
        ws.addEventListener('close', () => {
          if (socket === ws) {
            socket = undefined;
          }

          failPending(new Error('Paint DevTools connection closed.'));
        });
        resolve(ws);
      });
    });

    return opening;
  }

  function resolveAuth() {
    if (typeof options.token === 'string' && options.token.length > 0) {
      return { token: options.token, instance: options.instance };
    }

    return readDevtoolsCredential(options.url, options.env ?? process.env);
  }

  /**
   * The token subprotocol, and the instance subprotocol when the credential
   * file named this server. The bridge rejects a missing or different instance.
   *
   * @param {{ token: string, instance?: string }} auth
   */
  function clientProtocols(auth) {
    const protocols = [`${devtoolsClientProtocolPrefix}${auth.token}`];

    if (typeof auth.instance === 'string' && auth.instance.length > 0) {
      protocols.push(`${devtoolsInstanceProtocolPrefix}${auth.instance}`);
    }

    return protocols;
  }

  /** @param {MessageEvent} event */
  function onMessage(event) {
    const data = event.data;
    const text = typeof data === 'string' ? data : String(data);
    /** @type {Record<string, unknown>} */
    let message;

    try {
      message = JSON.parse(text);
    } catch {
      return;
    }

    if (!message || message.type !== 'bridge.result' || typeof message.id !== 'string') {
      return;
    }

    const call = pending.get(message.id);

    if (!call) {
      return;
    }

    clearTimeout(call.timer);
    pending.delete(message.id);

    if (message.ok === true) {
      call.resolve(message.result);
      return;
    }

    if (message.code === 'no-tab') {
      call.reject(new Error(noPaintTab(httpUrl)));
      return;
    }

    call.reject(new Error(typeof message.error === 'string' ? message.error : 'Paint DevTools call failed.'));
  }

  /** @param {Error} error */
  function failPending(error) {
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }

    pending.clear();
  }
}

/**
 * The HTTP status with which the bridge refused the upgrade, from a WebSocket error event: 401 when the credential does
 * not match the server (as after a restart that replaced the token file), 403 for a peer that is not loopback.
 *
 * @param {unknown} event
 * @returns {401 | 403 | undefined}
 */
function refusedUpgrade(event) {
  const error = /** @type {{ message?: unknown, error?: { message?: unknown } } | undefined} */ (event);
  const message = String(error?.error?.message ?? error?.message ?? '');
  const status = /Unexpected server response: (40[13])\b/.exec(message)?.[1];
  return status === '401' ? 401 : status === '403' ? 403 : undefined;
}

/** @param {string} url */
function credentialRejected(url) {
  return `Paint dev server at ${url} rejected the DevTools credential; restart the MCP client after restarting the dev server`;
}
