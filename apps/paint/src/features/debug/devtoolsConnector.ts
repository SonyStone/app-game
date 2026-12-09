import type { PaintDebugApi } from './paintDebug';
import { paintDevtoolsSocketPath } from './devtoolsPath';

/**
 * Forwards DevTools bridge calls to `window.__paintDebug`.
 * Load this module only from an `import.meta.env.DEV` branch so production builds omit it.
 */

/** Debug methods a DevTools client may call. Anything else is rejected. */
const devtoolsMethods = [
  'getState',
  'getTelemetry',
  'waitSettled',
  'getDocumentHash',
  'getLayerTileHashes',
  'readPresentedPixels',
  'readLayerPixels',
  'inspectPixel',
  'getTrace',
  'getLastReceipt',
  'clearTrace',
  'synthStroke',
  'replayRecording',
  'injectFault',
  'exportPaintFile',
  'loadPaintFile',
  'executionMode',
  'listOperators',
  'dispatch'
] as const;

type DevtoolsMethod = typeof devtoolsMethods[number];

const allowedMethods = new Set<string>(devtoolsMethods);

/**
 * Answers one bridge frame. Returns the JSON reply, or `undefined` when the frame is not a call.
 * `api` is read at call time so a session that mounts later still answers.
 */
export async function answerDevtoolsCall(api: PaintDebugApi | undefined, message: unknown): Promise<string | undefined> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return undefined;
  }

  const call = message as Record<string, unknown>;

  if (call.type !== 'bridge.call') {
    return undefined;
  }

  const id = typeof call.id === 'string' ? call.id : undefined;

  if (!id) {
    return undefined;
  }

  if (typeof call.method !== 'string' || !allowedMethods.has(call.method)) {
    return result(id, false, `${typeof call.method === 'string' ? call.method : 'This method'} is not allowed.`);
  }

  if (call.args !== undefined && !Array.isArray(call.args)) {
    return result(id, false, 'Call arguments must be an array.');
  }

  if (!api) {
    return result(id, false, 'Paint debug API is not installed.');
  }

  const method = call.method as DevtoolsMethod;
  const fn = (api as unknown as Record<DevtoolsMethod, unknown>)[method];

  if (typeof fn !== 'function') {
    return result(id, false, `${method} is not available on this Paint build.`);
  }

  try {
    const value = await (fn as (...args: unknown[]) => unknown).apply(api, call.args ?? []);
    return result(id, true, toJson(value));
  } catch (error) {
    return result(id, false, errorText(error));
  }
}

/**
 * Connects this tab to the Vite dev server and reconnects with backoff until `stop` runs.
 * A hot reload replaces the previous connection. The session id stays in `sessionStorage`.
 */
export function connectPaintDevtools() {
  const host = window as Window & { paintDevtoolsConnector?: { stop(): void } };
  host.paintDevtoolsConnector?.stop();

  const sessionId = readSessionId();
  let socket: WebSocket | undefined;
  let generation = 0;
  let attempt = 0;
  let stopped = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      announce();
    }
  };
  const onFocus = () => announce();
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onFocus);

  host.paintDevtoolsConnector = {
    stop() {
      stopped = true;
      generation += 1;

      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }

      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      socket?.close();
      socket = undefined;
    }
  };
  connect();

  function connect() {
    if (stopped) {
      return;
    }

    const current = ++generation;
    let opened: WebSocket;

    try {
      opened = new WebSocket(socketUrl());
    } catch {
      scheduleReconnect();
      return;
    }

    socket = opened;
    opened.addEventListener('open', () => {
      if (stopped || current !== generation) {
        opened.close();
        return;
      }

      attempt = 0;
      send(opened, {
        type: 'tab.hello',
        sessionId,
        url: location.href,
        title: document.title
      });
    });
    opened.addEventListener('message', (event) => {
      if (stopped || current !== generation) {
        return;
      }

      void respond(opened, event.data);
    });
    opened.addEventListener('close', () => {
      if (stopped || current !== generation) {
        return;
      }

      scheduleReconnect();
    });
  }

  function announce() {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    send(socket, { type: 'tab.active', url: location.href, title: document.title });
  }

  async function respond(opened: WebSocket, data: unknown) {
    let message: unknown;

    try {
      message = JSON.parse(await textData(data));
    } catch {
      return;
    }

    const reply = await answerDevtoolsCall(window.__paintDebug, message);

    if (!reply || stopped || opened.readyState !== WebSocket.OPEN) {
      return;
    }

    try {
      opened.send(reply);
    } catch {
      // The socket closed while the debug call was running.
    }
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer !== undefined) {
      return;
    }

    const delay = Math.min(300 * 2 ** attempt, 5_000);
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, delay);
  }
}

function socketUrl() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}${paintDevtoolsSocketPath}`;
}

function readSessionId() {
  const key = 'paint-devtools-session';

  try {
    const existing = sessionStorage.getItem(key);

    if (existing) {
      return existing;
    }

    const created = crypto.randomUUID();
    sessionStorage.setItem(key, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

function send(socket: WebSocket, message: unknown) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

async function textData(data: unknown) {
  if (typeof data === 'string') {
    return data;
  }

  if (data instanceof Blob) {
    return data.text();
  }

  return String(data);
}

function result(id: string, ok: boolean, payload: unknown) {
  if (ok) {
    return JSON.stringify({ type: 'tab.result', id, ok: true, result: payload });
  }

  return JSON.stringify({ type: 'tab.result', id, ok: false, error: payload });
}

function toJson(value: unknown): unknown {
  if (value === undefined) {
    return null;
  }

  try {
    return JSON.parse(JSON.stringify(value));
  } catch (error) {
    throw new Error(`Result is not JSON-serializable. ${errorText(error)}`);
  }
}

function errorText(error: unknown) {
  if (error instanceof Error) {
    return error.message || error.name;
  }

  return String(error);
}
