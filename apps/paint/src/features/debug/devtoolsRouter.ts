import { breadcrumbCapacity, maxBridgeTimeoutMs } from '../../../scripts/paint-devtools/limits.mjs';
import { readPaintBreadcrumb, type PaintBreadcrumb } from './paintBreadcrumbSchema';

/**
 * Pairs Paint browser tabs with DevTools clients on one WebSocket endpoint.
 * Clients address a tab by `sessionId`, which can be omitted for a single connected tab.
 *
 * The role is fixed by {@link DevtoolsRouter.bind} at upgrade time and does not
 * change. `client.*` frames require the client role. `tab.*` frames require the
 * tab role. A socket that is closing or has been replaced is retired: its
 * later frames are dropped, so it cannot register as the other role while `ws`
 * is still delivering messages.
 */

/** One socket. The router identifies peers by object identity. */
export type DevtoolsPeer = {
  /** Sends one text frame. Drop the payload when the socket is already closed. */
  send(payload: string): void;
  /** Closes the socket. Called when a newer connection replaces a tab session. */
  close(): void;
};

/** A connected editor tab. */
export type DevtoolsSession = {
  sessionId: string;
  url: string;
  title: string;
  visibility?: 'visible' | 'hidden';
  executionMode?: 'main' | 'worker';
  /** Server wall-clock time, in milliseconds since the Unix epoch. */
  connectedAt: number;
  lastSeen: number;
};

/** Cancels a pending call timeout. */
export type DevtoolsTimer = {
  cancel(): void;
};

/** Clock and timer hooks so tests can fire timeouts without waiting. */
export type DevtoolsRouterOptions = {
  /**
   * Schedules `callback` after `ms`. The default uses `setTimeout`.
   * A test can record the callback and run it to simulate a timeout.
   */
  schedule?: (callback: () => void, ms: number) => DevtoolsTimer;
  /** Used when a call omits `timeoutMs`. Defaults to 30 seconds. */
  defaultTimeoutMs?: number;
};

/**
 * Routes tab and client frames. `disconnect` is safe to call more than once.
 *
 * A tab produces per-frame diagnostics only while some client reads it. A call routed to a tab starts a lease for its
 * client. The lease is held while that client has any call pending on the tab, then lasts {@link frameDemandLeaseMs}
 * after the last one finishes (answered, timed out, or failed), so a long `paint_replay` keeps its frames. A breadcrumb
 * read (`paint_trace` with `breadcrumbsOnly`) of a connected tab renews an existing lease but never starts one: an
 * agent that called the tab once keeps its frames while it polls more often than {@link frameDemandLeaseMs}, and
 * reads without an earlier call create no demand. A detaching client releases every lease at once.
 * Attaching, listing sessions, and reading a disconnected tab's breadcrumbs create no demand. The tab learns its reader
 * count from `bridge.registered` and `bridge.clients`.
 */
export type DevtoolsRouter = {
  receive(peer: DevtoolsPeer, raw: string): void;
  /**
   * Locks the role chosen at the WebSocket upgrade. A second call is ignored,
   * including one that asks for the other role.
   */
  bind(peer: DevtoolsPeer, role: 'client' | 'tab'): void;
  disconnect(peer: DevtoolsPeer): void;
  /** Connected tabs, in connection order. */
  sessions(): DevtoolsSession[];
};

/**
 * Creates a router. Pass `schedule` in tests; production uses `setTimeout`.
 * Call timeouts are capped at {@link maxBridgeTimeoutMs} (10 minutes).
 */
export function createDevtoolsRouter(options: DevtoolsRouterOptions = {}): DevtoolsRouter {
  const schedule = options.schedule ?? defaultSchedule;
  const fallbackTimeout = options.defaultTimeoutMs ?? defaultTimeoutMs;
  const roles = new WeakMap<DevtoolsPeer, Role>();
  const sessionsByPeer = new WeakMap<DevtoolsPeer, string>();
  const retired = new WeakSet<DevtoolsPeer>();
  const clients = new Set<DevtoolsPeer>();
  /** Per session id, the clients that called it recently and each client's lease. Survives a tab reconnect. */
  const frameReaders = new Map<string, Map<DevtoolsPeer, FrameLease>>();
  const tabs = new Map<string, TabRecord>();
  const disconnected = new Map<string, BreadcrumbHistory & { disconnectedAt: number }>();
  const pending = new Map<string, PendingCall>();
  let sequence = 0;

  return { receive, bind, disconnect, sessions };

  function receive(peer: DevtoolsPeer, raw: string) {
    if (retired.has(peer)) {
      return;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(raw);
    } catch {
      reply(peer, { type: 'bridge.error', error: 'Malformed JSON.' });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      reply(peer, { type: 'bridge.error', error: 'Expected a JSON object.' });
      return;
    }

    const message = parsed as Record<string, unknown>;

    if (typeof message.type !== 'string') {
      reply(peer, { type: 'bridge.error', error: 'Message type must be a string.' });
      return;
    }

    pruneBreadcrumbs();
    const role = roles.get(peer);

    if (!role) {
      reply(peer, { type: 'bridge.error', error: 'This connection has no DevTools role.' });
      return;
    }

    if (message.type.startsWith('client.') && role.kind !== 'client') {
      reply(peer, { type: 'bridge.error', error: 'This connection is a Paint tab.' });
      return;
    }

    if (message.type.startsWith('tab.') && role.kind !== 'tab') {
      reply(peer, { type: 'bridge.error', error: 'This connection is a DevTools client.' });
      return;
    }

    if (message.type === 'tab.hello') {
      registerTab(peer, message);
      return;
    }

    if (message.type === 'client.hello') {
      clients.add(peer);

      for (const history of [...tabs.values(), ...disconnected.values()]) {
        reply(peer, breadcrumbMessage(history, history.breadcrumbs, true));
      }
      return;
    }

    if (role.kind === 'tab' && message.type === 'tab.active') {
      noteActive(peer, message);
      return;
    }

    if (role.kind === 'tab' && message.type === 'tab.result') {
      acceptResult(peer, message);
      return;
    }

    if (role.kind === 'tab' && message.type === 'tab.breadcrumbs') {
      acceptBreadcrumbs(peer, message);
      return;
    }

    if (role.kind === 'client' && message.type === 'client.sessions') {
      const id = readId(message.id);

      if (!id) {
        reply(peer, { type: 'bridge.error', error: 'Session list id must be a non-empty string.' });
        return;
      }

      const requested = message.sessionId;
      const sessionId = readId(requested);
      if (requested !== undefined && !sessionId) {
        finishClient(peer, id, { ok: false, code: 'invalid-request', error: 'Invalid sessionId.' });
        return;
      }

      reply(peer, { type: 'bridge.sessions', id, sessions: sessions().filter((tab) => !sessionId || tab.sessionId === sessionId) });
      return;
    }

    if (role.kind === 'client' && message.type === 'client.call') {
      acceptCall(peer, message);
      return;
    }

    reply(peer, { type: 'bridge.error', error: `Unexpected message "${message.type}".` });
  }

  function bind(peer: DevtoolsPeer, role: 'client' | 'tab') {
    if (roles.has(peer) || retired.has(peer)) {
      return;
    }

    roles.set(peer, { kind: role });
  }

  function disconnect(peer: DevtoolsPeer) {
    if (retired.has(peer)) {
      return;
    }

    const role = roles.get(peer);
    const sessionId = sessionsByPeer.get(peer);
    retire(peer);

    if (!role) {
      return;
    }

    if (role.kind === 'client') {
      clients.delete(peer);

      for (const sessionId of [...frameReaders.keys()]) {
        releaseFrameReader(peer, sessionId);
      }

      for (const [bridgeId, call] of pending) {
        if (call.client === peer) {
          call.timer.cancel();
          pending.delete(bridgeId);
        }
      }

      return;
    }

    const tab = sessionId ? tabs.get(sessionId) : undefined;

    if (!sessionId || tab?.peer !== peer) {
      return;
    }

    tabs.delete(sessionId);
    retainBreadcrumbs(tab);
    failTab(peer, 'tab-disconnected', 'The Paint tab disconnected before answering.');
  }

  function sessions(): DevtoolsSession[] {
    return [...tabs.values()].map(({
      peer: _peer, breadcrumbs: _breadcrumbs, connectionGeneration: _connectionGeneration,
      breadcrumbTimeOrigin: _breadcrumbTimeOrigin, ...tab
    }) => tab);
  }

  function registerTab(peer: DevtoolsPeer, message: Record<string, unknown>) {
    const sessionId = readId(message.sessionId);
    const url = readText(message.url, 2_000);
    const title = readText(message.title, 500);

    if (!sessionId || url === undefined || title === undefined) {
      reply(peer, { type: 'bridge.error', error: 'tab.hello needs sessionId, url, and title strings.' });
      return;
    }

    const previousSession = sessionsByPeer.get(peer);

    if (previousSession && previousSession !== sessionId) {
      const owned = tabs.get(previousSession);

      if (owned?.peer === peer) {
        tabs.delete(previousSession);
        retainBreadcrumbs(owned);
        failTab(peer, 'tab-reconnected', 'The Paint tab reconnected before answering.');
      }
    }

    const previous = tabs.get(sessionId);

    if (previous?.peer === peer) {
      noteActive(peer, message);
      registered(peer, sessionId);
      return;
    }

    const now = Date.now();
    const history = previous ?? disconnected.get(sessionId);
    disconnected.delete(sessionId);
    const record: TabRecord = {
      peer, sessionId, url, title, connectedAt: now, lastSeen: now,
      breadcrumbs: history?.breadcrumbs ?? [],
      connectionGeneration: (history?.connectionGeneration ?? 0) + 1,
      breadcrumbTimeOrigin: history?.breadcrumbTimeOrigin
    };
    tabs.set(sessionId, record);
    sessionsByPeer.set(peer, sessionId);
    noteActive(peer, message);

    if (previous) {
      retire(previous.peer);
      failTab(previous.peer, 'tab-reconnected', 'The Paint tab reconnected before answering.');
      previous.peer.close();
    }

    broadcastBreadcrumbs(record, record.breadcrumbs, true);
    registered(peer, sessionId);
  }

  function noteActive(peer: DevtoolsPeer, message: Record<string, unknown>) {
    const tab = tabFor(peer);
    if (!tab) {
      return;
    }

    const url = message.url === undefined ? undefined : readText(message.url, 2_000);
    const title = message.title === undefined ? undefined : readText(message.title, 500);

    if (message.url !== undefined && url === undefined) {
      reply(tab.peer, { type: 'bridge.error', error: 'tab.active url must be a string.' });
      return;
    }

    if (message.title !== undefined && title === undefined) {
      reply(tab.peer, { type: 'bridge.error', error: 'tab.active title must be a string.' });
      return;
    }

    if (url !== undefined) {
      tab.url = url;
    }

    if (title !== undefined) {
      tab.title = title;
    }

    if (message.visibility === 'hidden' || message.visibility === 'visible') {
      tab.visibility = message.visibility;
    }

    if (message.executionMode === 'main' || message.executionMode === 'worker') {
      tab.executionMode = message.executionMode;
    }

    tab.lastSeen = Date.now();
  }

  function acceptBreadcrumbs(peer: DevtoolsPeer, { events: payload, timeOrigin }: Record<string, unknown>) {
    const tab = tabFor(peer);
    if (!tab || !Array.isArray(payload) || payload.length > breadcrumbCapacity) {
      return;
    }

    const previous = tab.breadcrumbs.at(-1);
    let last = previous?.connectionGeneration === tab.connectionGeneration ? previous.seq : 0;
    const pageTimeOrigin = typeof timeOrigin === 'number' && Number.isFinite(timeOrigin) ? timeOrigin : undefined;
    // A reconnect can replay old events from the same document. A new document
    // can also start from the same relative timestamp and sequence.
    const sameDocument = pageTimeOrigin !== undefined && pageTimeOrigin === tab.breadcrumbTimeOrigin;
    const replayThrough = last > 0 || !sameDocument ? -1 : payload.findIndex((value) => {
      const event = readPaintBreadcrumb(value);
      return event && event.seq === previous?.seq && event.t === previous.t;
    });

    const events: RoutedBreadcrumb[] = [];
    for (const value of payload.slice(replayThrough + 1)) {
      const event = readPaintBreadcrumb(value);
      if (event && event.seq > last) {
        events.push({ ...event, connectionGeneration: tab.connectionGeneration });
        last = event.seq;
      }
    }

    if (events.length) {
      tab.breadcrumbs = [...tab.breadcrumbs, ...events].slice(-breadcrumbCapacity);
      tab.breadcrumbTimeOrigin = pageTimeOrigin;
      tab.lastSeen = Date.now();
      broadcastBreadcrumbs(tab, events);
    }
  }

  function tabFor(peer: DevtoolsPeer) {
    const id = sessionsByPeer.get(peer);
    const tab = id ? tabs.get(id) : undefined;
    return tab?.peer === peer ? tab : undefined;
  }

  function broadcastBreadcrumbs(history: BreadcrumbHistory, events: RoutedBreadcrumb[], replace = false) {
    for (const client of clients) {
      reply(client, breadcrumbMessage(history, events, replace));
    }
  }

  function retainBreadcrumbs(tab: TabRecord) {
    const { sessionId, breadcrumbs, connectionGeneration, breadcrumbTimeOrigin } = tab;
    const history = { sessionId, breadcrumbs, connectionGeneration, breadcrumbTimeOrigin, disconnectedAt: Date.now() };
    disconnected.set(sessionId, history);
    broadcastBreadcrumbs(history, [], false);
    pruneBreadcrumbs();
  }

  function pruneBreadcrumbs() {
    for (const [sessionId, history] of disconnected) {
      if (Date.now() - history.disconnectedAt < disconnectedBreadcrumbGraceMs &&
        disconnected.size <= disconnectedBreadcrumbCapacity) {
        break;
      }

      disconnected.delete(sessionId);
      for (const client of clients) {
        reply(client, { type: 'bridge.breadcrumbs-forgotten', sessionId });
      }
    }
  }

  function acceptCall(peer: DevtoolsPeer, message: Record<string, unknown>) {
    const id = readId(message.id);

    if (!id) {
      reply(peer, { type: 'bridge.error', error: 'Call id must be a non-empty string.' });
      return;
    }

    const method = readMethod(message.method);
    const args = readArgs(message.args);
    const timeoutMs = readTimeout(message.timeoutMs, fallbackTimeout);
    const sessionId = message.sessionId === undefined ? undefined : readId(message.sessionId);

    if (!method || !args || timeoutMs === undefined || (message.sessionId !== undefined && !sessionId)) {
      finishClient(peer, id, {
        ok: false,
        code: 'invalid-request',
        error: 'Call needs a method name, an args array, and an optional positive timeoutMs.'
      });
      return;
    }

    for (const call of pending.values()) {
      if (call.client === peer && call.clientId === id) {
        reply(peer, { type: 'bridge.error', error: `Call "${id}" is already in flight.` });
        return;
      }
    }

    if (!sessionId && tabs.size > 1) {
      finishClient(peer, id, {
        ok: false, code: 'ambiguous-session', error: `Choose a sessionId: ${[...tabs.keys()].join(', ')}.`
      });
      return;
    }

    const tab = sessionId ? tabs.get(sessionId) : tabs.values().next().value;

    if (method === 'getBreadcrumbs') {
      const history = tab ?? (sessionId ? disconnected.get(sessionId) : undefined);
      if (history) {
        if (tab) {
          renewFrameReader(peer, tab.sessionId);
        }

        const { sessionId, breadcrumbs, disconnectedAt } = history;
        reply(peer, { type: 'bridge.selected', id, sessionId });
        finishClient(peer, id, { ok: true, result: { sessionId, breadcrumbs, disconnectedAt } });
        return;
      }
    }

    if (!tab) {
      const missing = sessionId
        ? { code: 'unknown-session', error: `No Paint tab "${sessionId}" is connected.` }
        : { code: 'no-tab', error: 'No Paint browser tab is connected.' };
      finishClient(peer, id, { ok: false, ...missing });
      return;
    }

    reply(peer, { type: 'bridge.selected', id, sessionId: tab.sessionId });

    const bridgeId = `b${++sequence}`;
    const timer = schedule(() => {
      finish(bridgeId, {
        ok: false,
        code: 'timeout',
        error: `Timed out after ${timeoutMs} ms waiting for ${method}.`
      });
    }, timeoutMs);
    pending.set(bridgeId, { client: peer, clientId: id, sessionId: tab.sessionId, tab: tab.peer, timer });
    leaseFrameReader(peer, tab.sessionId);
    reply(tab.peer, { type: 'bridge.call', id: bridgeId, method, args });
  }

  function acceptResult(peer: DevtoolsPeer, message: Record<string, unknown>) {
    const id = readId(message.id);
    const call = id ? pending.get(id) : undefined;

    if (!id || !call || call.tab !== peer) {
      return;
    }

    const tab = tabFor(peer);
    if (tab) {
      tab.lastSeen = Date.now();
    }

    if (message.ok === true) {
      finish(id, { ok: true, result: message.result === undefined ? null : message.result });
      return;
    }

    if (message.ok === false && typeof message.error === 'string') {
      finish(id, { ok: false, code: message.code === 'unavailable' ? 'unavailable' : 'call-failed', error: message.error });
      return;
    }

    finish(id, { ok: false, code: 'bad-result', error: 'The Paint tab sent a malformed result.' });
  }

  function finish(bridgeId: string, outcome: CallOutcome) {
    const call = pending.get(bridgeId);

    if (!call) {
      return;
    }

    call.timer.cancel();
    pending.delete(bridgeId);
    renewFrameReader(call.client, call.sessionId);
    finishClient(call.client, call.clientId, outcome);
  }

  function finishClient(client: DevtoolsPeer, id: string, outcome: CallOutcome) {
    if (outcome.ok) {
      reply(client, { type: 'bridge.result', id, ok: true, result: outcome.result });
      return;
    }

    reply(client, { type: 'bridge.result', id, ok: false, code: outcome.code, error: outcome.error });
  }

  function failTab(tab: DevtoolsPeer, code: string, error: string) {
    for (const [bridgeId, call] of pending) {
      if (call.tab === tab) {
        finish(bridgeId, { ok: false, code, error });
      }
    }
  }

  function retire(peer: DevtoolsPeer) {
    retired.add(peer);
    sessionsByPeer.delete(peer);
  }

  /** Tells a tab how many clients read it, so it produces per-frame diagnostics only while one can use them. */
  function registered(peer: DevtoolsPeer, sessionId: string) {
    reply(peer, { type: 'bridge.registered', sessionId, clients: frameReaders.get(sessionId)?.size ?? 0 });
  }

  /** Starts or renews `client`'s lease on `sessionId`; a new reader is announced to the tab. */
  function leaseFrameReader(client: DevtoolsPeer, sessionId: string) {
    const readers = frameReaders.get(sessionId) ?? new Map<DevtoolsPeer, FrameLease>();
    const lease = readers.get(client) ?? {};
    const created = !readers.has(client);
    readers.set(client, lease);
    frameReaders.set(sessionId, readers);
    armLease(client, sessionId, lease);

    if (created) {
      announceReaders(sessionId);
    }
  }

  /** Renews `client`'s lease on `sessionId` if it has one. It never starts a lease. */
  function renewFrameReader(client: DevtoolsPeer, sessionId: string) {
    const lease = frameReaders.get(sessionId)?.get(client);

    if (lease) {
      armLease(client, sessionId, lease);
    }
  }

  /** Restarts the expiry, which only runs while `client` has no call pending on the tab. */
  function armLease(client: DevtoolsPeer, sessionId: string, lease: FrameLease) {
    lease.expiry?.cancel();
    lease.expiry = holdsCall(client, sessionId)
      ? undefined
      : schedule(() => releaseFrameReader(client, sessionId), frameDemandLeaseMs);
  }

  function holdsCall(client: DevtoolsPeer, sessionId: string) {
    for (const call of pending.values()) {
      if (call.client === client && call.sessionId === sessionId) {
        return true;
      }
    }

    return false;
  }

  function releaseFrameReader(client: DevtoolsPeer, sessionId: string) {
    const readers = frameReaders.get(sessionId);
    const lease = readers?.get(client);

    if (!readers || !lease) {
      return;
    }

    lease.expiry?.cancel();
    readers.delete(client);

    if (!readers.size) {
      frameReaders.delete(sessionId);
    }

    announceReaders(sessionId);
  }

  function announceReaders(sessionId: string) {
    const tab = tabs.get(sessionId);

    if (tab) {
      reply(tab.peer, { type: 'bridge.clients', clients: frameReaders.get(sessionId)?.size ?? 0 });
    }
  }

  function reply(peer: DevtoolsPeer, message: unknown) {
    if (retired.has(peer)) {
      return;
    }

    try {
      peer.send(JSON.stringify(message));
    } catch {
      // The socket closed between the event and the write.
    }
  }
}

type TabRecord = DevtoolsSession & BreadcrumbHistory & {
  peer: DevtoolsPeer;
};

type RoutedBreadcrumb = PaintBreadcrumb & { connectionGeneration: number };

type BreadcrumbHistory = {
  sessionId: string;
  breadcrumbs: RoutedBreadcrumb[];
  connectionGeneration: number;
  breadcrumbTimeOrigin?: number;
  disconnectedAt?: number;
};

/** How long a client keeps a tab producing frame diagnostics after its last pending call to that tab finishes. */
export const frameDemandLeaseMs = 60_000;

const defaultTimeoutMs = 30_000;
const disconnectedBreadcrumbCapacity = 4;
const disconnectedBreadcrumbGraceMs = 5 * 60_000;

type Role = { kind: 'tab' } | { kind: 'client' };

/** One client's claim on a tab's frames. `expiry` is unset while the client has a call pending on that tab. */
type FrameLease = { expiry?: DevtoolsTimer };

type PendingCall = {
  client: DevtoolsPeer;
  clientId: string;
  sessionId: string;
  tab: DevtoolsPeer;
  timer: DevtoolsTimer;
};

type CallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; code: string; error: string };

function defaultSchedule(callback: () => void, ms: number): DevtoolsTimer {
  const timer = setTimeout(callback, ms);

  return {
    cancel() {
      clearTimeout(timer);
    }
  };
}

function readId(value: unknown) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200 || /[\u0000-\u001f]/.test(value)) {
    return undefined;
  }

  return value;
}

function readMethod(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(value)) {
    return undefined;
  }

  return value;
}

function readText(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max) {
    return undefined;
  }

  return value;
}

function breadcrumbMessage(history: BreadcrumbHistory, events: RoutedBreadcrumb[], replace: boolean) {
  return { type: 'bridge.breadcrumbs', sessionId: history.sessionId, events, replace, disconnectedAt: history.disconnectedAt };
}

function readArgs(value: unknown) {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value) || value.length > 8) {
    return undefined;
  }

  return value;
}

/** Returns `undefined` when the caller supplied a timeout that is not a positive finite number. */
function readTimeout(value: unknown, fallback: number) {
  if (value === undefined) {
    return fallback;
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }

  return Math.min(value, maxBridgeTimeoutMs);
}
