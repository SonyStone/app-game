import {
  devtoolsPairFragmentKey,
  devtoolsPairProtocolPrefix,
  encodedPixelBytes,
  maxPayloadBytes,
  pixelFrameOverheadBytes,
  pixelRectFits
} from '../../../scripts/paint-devtools/limits.mjs';
import type { PaintDebugApi, PaintDebugState } from './paintDebug';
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

  if (call.method === 'readPresentedPixels') {
    const refusal = refusePresentedRead(api, Array.isArray(call.args) ? call.args[0] : undefined);

    if (refusal) {
      return result(id, false, refusal);
    }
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

/** How often a dev page checks that `window.__paintDebug` is still installed. */
export const devtoolsHostPollMs = 100;

/**
 * Connects this document to the Vite dev server once `window.__paintDebug` exists,
 * and drops the socket when that API is removed. Routes without a Paint debug host,
 * including the parts showcase, never register a tab.
 *
 * The session id lives on this document's connector. A window opened from this one
 * does not inherit it, so the two tabs do not evict each other. A hot reload of this
 * document reuses the id. `stop` tears the connector down.
 */
export function connectPaintDevtools() {
  takePairToken();
  const host = window as Window & { paintDevtoolsConnector?: { stop(): void; sessionId: string } };
  const sessionId = host.paintDevtoolsConnector?.sessionId ?? createSessionId();
  host.paintDevtoolsConnector?.stop();

  let socket: WebSocket | undefined;
  let generation = 0;
  let attempt = 0;
  let stopped = false;
  let linked = false;
  let listening = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let watchTimer: ReturnType<typeof setInterval> | undefined;

  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      announce();
    }
  };
  const onFocus = () => announce();

  const stop = () => {
    stopped = true;
    linked = false;
    generation += 1;

    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }

    if (watchTimer !== undefined) {
      clearInterval(watchTimer);
      watchTimer = undefined;
    }

    unlisten();
    socket?.close();
    socket = undefined;
  };

  host.paintDevtoolsConnector = { stop, sessionId };
  watchTimer = setInterval(syncHost, devtoolsHostPollMs);
  syncHost();
  return stop;

  function connect() {
    if (stopped || !linked) {
      return;
    }

    const current = ++generation;
    let opened: WebSocket;

    try {
      const protocols = pairProtocols();
      opened = protocols ? new WebSocket(socketUrl(), protocols) : new WebSocket(socketUrl());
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

      // Backoff resets only after `bridge.registered`. A rejected handshake never opens.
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

    if (message && typeof message === 'object' && !Array.isArray(message) && (message as { type?: unknown }).type === 'bridge.registered') {
      attempt = 0;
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
    if (stopped || !linked || reconnectTimer !== undefined) {
      return;
    }

    const delay = Math.min(300 * 2 ** attempt, 5_000);
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, delay);
  }

  function syncHost() {
    if (stopped) {
      return;
    }

    const present = window.__paintDebug != null;

    if (present && !linked) {
      linked = true;
      listen();
      connect();
      return;
    }

    if (!present && linked) {
      linked = false;
      generation += 1;
      attempt = 0;

      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }

      unlisten();
      socket?.close();
      socket = undefined;
    }
  }

  function listen() {
    if (listening) {
      return;
    }

    listening = true;
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
  }

  function unlisten() {
    if (!listening) {
      return;
    }

    listening = false;
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onFocus);
  }
}

function socketUrl() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}${paintDevtoolsSocketPath}`;
}

const pairStorageKey = 'paint-devtools-pair';
const pairProtocolToken = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;

/**
 * Reads `#paint-devtools-pair=<token>` once, stores it for this tab, and removes
 * the fragment so the token does not stay in the address bar or a copied link.
 * Later connections reuse sessionStorage. Returns the subprotocol, if any.
 */
function takePairToken() {
  const hash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  const prefix = `${devtoolsPairFragmentKey}=`;

  if (hash.startsWith(prefix)) {
    const raw = hash.slice(prefix.length).split('&')[0] ?? '';
    let value = '';

    try {
      value = decodeURIComponent(raw);
    } catch {
      value = '';
    }

    if (value) {
      sessionStorage.setItem(pairStorageKey, value);
    }

    try {
      history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    } catch {
      location.hash = '';
    }
  }
}

function pairProtocols() {
  takePairToken();
  const token = sessionStorage.getItem(pairStorageKey);

  if (!token) {
    return undefined;
  }

  const protocol = `${devtoolsPairProtocolPrefix}${token}`;

  if (!pairProtocolToken.test(protocol)) {
    return undefined;
  }

  return [protocol];
}

function refusePresentedRead(api: PaintDebugApi, rect: unknown) {
  if (isPixelRect(rect)) {
    if (!pixelRectFits(rect.width, rect.height, 4)) {
      return pixelBudgetError(rect.width, rect.height, 'rect');
    }

    return undefined;
  }

  if (rect !== undefined) {
    return undefined;
  }

  const frame = presentedSize(api.getState());

  if (!frame) {
    return 'paint_state did not report the presented frame size, so the whole frame was not read.';
  }

  if (!pixelRectFits(frame.width, frame.height, 4)) {
    return pixelBudgetError(frame.width, frame.height, 'presented frame');
  }

  return undefined;
}

function presentedSize(state: PaintDebugState) {
  const presented = state.presented;

  if (!presented || !Number.isFinite(presented.width) || !Number.isFinite(presented.height)) {
    return undefined;
  }

  return presented;
}

function isPixelRect(value: unknown): value is { width: number; height: number } {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const rect = value as { width?: unknown; height?: unknown };
  return typeof rect.width === 'number' && typeof rect.height === 'number';
}

function pixelBudgetError(width: number, height: number, label: string) {
  const encoded = encodedPixelBytes(width, height, 4);
  const budget = maxPayloadBytes - pixelFrameOverheadBytes;
  const size = Number.isFinite(encoded) ? String(encoded) : 'too many';
  return `paint_read_pixels ${label} ${width}×${height} encodes to about ${size} bytes, above the ${budget}-byte budget. Request a smaller rect.`;
}

function createSessionId() {
  const cryptoApi = globalThis.crypto;

  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID();
    } catch {
      // Plain HTTP on a LAN host is not a secure context, so randomUUID throws.
    }
  }

  if (!cryptoApi?.getRandomValues) {
    throw new Error('crypto.getRandomValues is required to identify this Paint tab.');
  }

  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  const sixth = bytes[6] ?? 0;
  const eighth = bytes[8] ?? 0;
  bytes[6] = (sixth & 0x0f) | 0x40;
  bytes[8] = (eighth & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
