import {
  encodedPixelBytes,
  maxPayloadBytes,
  pixelFrameOverheadBytes,
  pixelRectFits
} from '../../../scripts/paint-devtools/limits.mjs';
import { paintDevtoolsSocketPath } from './devtoolsPath';
import { observePaintBreadcrumbs, recentPaintBreadcrumbs, syncPaintFrameBreadcrumbs } from './paintBreadcrumbs';
import type { PaintDebugApi, PaintDebugState } from './paintDebug';

/**
 * Forwards DevTools bridge calls to `window.__paintDebug`.
 * Load this module only from an `import.meta.env.DEV` branch so production builds omit it.
 */

/** Debug methods a DevTools client may call. Anything else is rejected. */
const devtoolsMethods = [
  'getState',
  'getTelemetry',
  'getRenderGraph',
  'waitSettled',
  'getDocumentHash',
  'getLayerTileHashes',
  'readPresentedPixels',
  'readComposedPixels',
  'readLayerPixels',
  'inspectPixel',
  'getTrace',
  'getLastReceipt',
  'clearTrace',
  'synthStroke',
  'replayRecording',
  'replayPenStroke',
  'replayIntents',
  'startIntents',
  'stopIntents',
  'exportIntents',
  'injectFault',
  'exportPaintFile',
  'exportPaintFileWithHash',
  'loadPaintFile',
  'executionMode',
  'listOperators',
  'listProperties',
  'setProperty',
  'dispatch'
] as const;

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

  if (typeof call.method !== 'string' || (!allowedMethods.has(call.method) && !legoMethods.has(call.method))) {
    return result(id, false, `${typeof call.method === 'string' ? call.method : 'This method'} is not allowed.`);
  }

  if (call.args !== undefined && !Array.isArray(call.args)) {
    return result(id, false, 'Call arguments must be an array.');
  }

  if (legoMethods.has(call.method)) {
    const lego = globalThis.__paintLegoDebug;
    if (!lego) {
      return result(id, false, 'The LEGO studio is not mounted.', 'unavailable');
    }

    return callDebugMethod(id, call.method, lego, call.args);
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

  return callDebugMethod(id, call.method, api, call.args);
}

/** How often a dev page checks that `window.__paintDebug` is still installed. */
export const devtoolsHostPollMs = 100;

/**
 * Connects this document to the Vite dev server once `window.__paintDebug` exists,
 * and drops the socket when that API is removed. Per-frame breadcrumbs stay off until the dev server reports a
 * DevTools client reading this tab (`bridge.clients`: a client that called this tab recently), so an idle dev tab, or
 * one no client addressed, runs the production frame path. Routes without a Paint debug host, including the parts
 * showcase, never register a tab.
 *
 * The session id lives on this document's connector. A window opened from this one
 * does not inherit it, so the two tabs do not evict each other. A hot reload of this
 * document reuses the id. `stop` tears the connector down.
 */
export function connectPaintDevtools() {
  const host = window as Window & { paintDevtoolsConnector?: { stop(): void; sessionId: string } };
  const sessionId = host.paintDevtoolsConnector?.sessionId ?? createSessionId();
  host.paintDevtoolsConnector?.stop();

  let socket: WebSocket | undefined;
  let registered: WebSocket | undefined;
  /** DevTools clients the dev server reports as reading this tab; per-frame diagnostics run only while one does. */
  let clients = 0;
  let generation = 0;
  let attempt = 0;
  let stopped = false;
  let linked = false;
  let listening = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let watchTimer: ReturnType<typeof setInterval> | undefined;

  const onMetadataChange = () => announce();
  const stopBreadcrumbs = observePaintBreadcrumbs((events) => forwardBreadcrumbs(events));
  let lastAnnouncement = 0;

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
    stopBreadcrumbs();
    socket?.close();
    socket = undefined;
    setRegistered(undefined);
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

      // Backoff resets only after `bridge.registered`. A rejected handshake never opens.
      send(opened, {
        type: 'tab.hello',
        sessionId,
        ...metadata()
      });
    });
    opened.addEventListener('message', (event) => {
      if (stopped || current !== generation) {
        return;
      }

      void respond(opened, event.data);
    });
    opened.addEventListener('error', () => {
      // A 401 or 403 fails the handshake. The browser reports that once.
      // `close` schedules the single backoff retry; this listener does not log again.
    });
    opened.addEventListener('close', () => {
      if (stopped || current !== generation) {
        return;
      }

      setRegistered(undefined);
      scheduleReconnect();
    });
  }

  function announce() {
    if (!registered) {
      return;
    }

    lastAnnouncement = Date.now();
    send(registered, { type: 'tab.active', ...metadata() });
  }

  function metadata() {
    return {
      url: location.href.slice(0, 2_000),
      title: document.title.slice(0, 500),
      visibility: document.visibilityState,
      executionMode: window.__paintDebug?.executionMode?.()
    };
  }

  function forwardBreadcrumbs(events: ReturnType<typeof recentPaintBreadcrumbs>) {
    if (registered && events.length && (registered.bufferedAmount ?? 0) < 1024 * 1024) {
      send(registered, { type: 'tab.breadcrumbs', timeOrigin: performance.timeOrigin, events });
    }
  }

  function setRegistered(socket: WebSocket | undefined, attached = 0) {
    registered = socket;
    clients = socket ? attached : 0;
    syncFrameBreadcrumbs();
  }

  function syncFrameBreadcrumbs() {
    syncPaintFrameBreadcrumbs(registered !== undefined && clients > 0);
  }

  async function respond(opened: WebSocket, data: unknown) {
    let message: unknown;

    try {
      message = JSON.parse(await textData(data));
    } catch {
      return;
    }

    if (stopped || socket !== opened || opened.readyState !== WebSocket.OPEN) {
      return;
    }

    const type = message && typeof message === 'object' && !Array.isArray(message) ? (message as { type?: unknown }).type : undefined;

    if (type === 'bridge.registered') {
      attempt = 0;
      setRegistered(opened, readClients(message));
      lastAnnouncement = Date.now();
      forwardBreadcrumbs(recentPaintBreadcrumbs());
      return;
    }

    if (type === 'bridge.clients') {
      if (registered === opened) {
        clients = readClients(message);
        syncFrameBreadcrumbs();
      }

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

    syncFrameBreadcrumbs();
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
      setRegistered(undefined);
    }

    if (present && Date.now() - lastAnnouncement >= 5_000) {
      announce();
    }
  }

  function listen() {
    if (listening) {
      return;
    }

    listening = true;
    document.addEventListener('visibilitychange', onMetadataChange);
    window.addEventListener('focus', onMetadataChange);
  }

  function unlisten() {
    if (!listening) {
      return;
    }

    listening = false;
    document.removeEventListener('visibilitychange', onMetadataChange);
    window.removeEventListener('focus', onMetadataChange);
  }
}

function readClients(message: unknown) {
  const { clients } = message as { clients?: unknown };
  return typeof clients === 'number' && clients > 0 ? clients : 0;
}

const legoMethods = new Set(['getUiState', 'hitTest', 'act']);

async function callDebugMethod(id: string, method: string, api: object, args: unknown[] = []) {
  const fn: unknown = Reflect.get(api, method);
  if (typeof fn !== 'function') {
    return result(id, false, `${method} is not available on this Paint build.`);
  }

  try {
    const value: unknown = await Reflect.apply(fn, api, args);
    return result(id, true, toJson(value));
  } catch (error) {
    return result(id, false, errorText(error));
  }
}

function socketUrl() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}${paintDevtoolsSocketPath}`;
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
      // randomUUID is missing outside a secure context.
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

function result(id: string, ok: boolean, payload: unknown, code?: 'unavailable') {
  if (ok) {
    return JSON.stringify({ type: 'tab.result', id, ok: true, result: payload });
  }

  return JSON.stringify({ type: 'tab.result', id, ok: false, error: payload, code });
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
