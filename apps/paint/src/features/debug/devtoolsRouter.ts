import { maxBridgeTimeoutMs } from '../../../scripts/paint-devtools/limits.mjs';

/**
 * Pairs Paint browser tabs with DevTools clients on one WebSocket endpoint.
 * Clients address a tab by `sessionId` or, when they omit it, reach the tab
 * that most recently connected or reported activity.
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
  /** True for the tab a call reaches when it does not name a session. */
  active: boolean;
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

/** Routes tab and client frames. `disconnect` is safe to call more than once. */
export type DevtoolsRouter = {
  receive(peer: DevtoolsPeer, raw: string): void;
  /**
   * Locks the role chosen at the WebSocket upgrade. A second call is ignored,
   * including one that asks for the other role.
   */
  bind(peer: DevtoolsPeer, role: 'client' | 'tab'): void;
  disconnect(peer: DevtoolsPeer): void;
  /** Connected tabs, most recently active first. */
  sessions(): DevtoolsSession[];
};

const defaultTimeoutMs = 30_000;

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
  const tabs = new Map<string, TabRecord>();
  const pending = new Map<string, PendingCall>();
  let activity = 0;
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

    if (role.kind === 'client' && message.type === 'client.sessions') {
      const id = readId(message.id);

      if (!id) {
        reply(peer, { type: 'bridge.error', error: 'Session list id must be a non-empty string.' });
        return;
      }

      reply(peer, { type: 'bridge.sessions', id, sessions: sessions() });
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
    failTab(peer, 'tab-disconnected', 'The Paint tab disconnected before answering.');
  }

  function sessions(): DevtoolsSession[] {
    const activeId = newestTab()?.sessionId;

    return [...tabs.values()]
      .sort((left, right) => right.lastActive - left.lastActive)
      .map((tab) => ({
        sessionId: tab.sessionId,
        url: tab.url,
        title: tab.title,
        active: tab.sessionId === activeId
      }));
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
        failTab(peer, 'tab-reconnected', 'The Paint tab reconnected before answering.');
      }
    }

    const previous = tabs.get(sessionId);

    if (previous?.peer === peer) {
      previous.url = url;
      previous.title = title;
      touch(previous);
      registered(peer, sessionId);
      return;
    }

    const record: TabRecord = { peer, sessionId, url, title, lastActive: 0 };
    touch(record);
    tabs.set(sessionId, record);
    sessionsByPeer.set(peer, sessionId);

    if (previous) {
      retire(previous.peer);
      failTab(previous.peer, 'tab-reconnected', 'The Paint tab reconnected before answering.');
      previous.peer.close();
    }

    registered(peer, sessionId);
  }

  function noteActive(peer: DevtoolsPeer, message: Record<string, unknown>) {
    const sessionId = sessionsByPeer.get(peer);
    const tab = sessionId ? tabs.get(sessionId) : undefined;

    if (!sessionId || !tab || tab.peer !== peer) {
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

    touch(tab);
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

    const tab = sessionId ? tabs.get(sessionId) : newestTab();

    if (!tab) {
      const missing = sessionId
        ? { code: 'unknown-session', error: `No Paint tab "${sessionId}" is connected.` }
        : { code: 'no-tab', error: 'No Paint browser tab is connected.' };
      finishClient(peer, id, { ok: false, ...missing });
      return;
    }

    const bridgeId = `b${++sequence}`;
    const timer = schedule(() => {
      finish(bridgeId, {
        ok: false,
        code: 'timeout',
        error: `Timed out after ${timeoutMs} ms waiting for ${method}.`
      });
    }, timeoutMs);
    pending.set(bridgeId, { client: peer, clientId: id, tab: tab.peer, timer });
    reply(tab.peer, { type: 'bridge.call', id: bridgeId, method, args });
  }

  function acceptResult(peer: DevtoolsPeer, message: Record<string, unknown>) {
    const id = readId(message.id);
    const call = id ? pending.get(id) : undefined;

    if (!id || !call || call.tab !== peer) {
      return;
    }

    if (message.ok === true) {
      finish(id, { ok: true, result: message.result === undefined ? null : message.result });
      return;
    }

    if (message.ok === false && typeof message.error === 'string') {
      finish(id, { ok: false, code: 'call-failed', error: message.error });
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

  function newestTab() {
    let selected: TabRecord | undefined;

    for (const tab of tabs.values()) {
      if (!selected || tab.lastActive > selected.lastActive) {
        selected = tab;
      }
    }

    return selected;
  }

  function touch(tab: TabRecord) {
    activity += 1;
    tab.lastActive = activity;
  }

  function retire(peer: DevtoolsPeer) {
    retired.add(peer);
    sessionsByPeer.delete(peer);
  }

  function registered(peer: DevtoolsPeer, sessionId: string) {
    reply(peer, { type: 'bridge.registered', sessionId });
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

type TabRecord = {
  peer: DevtoolsPeer;
  sessionId: string;
  url: string;
  title: string;
  lastActive: number;
};

type Role = { kind: 'tab' } | { kind: 'client' };

type PendingCall = {
  client: DevtoolsPeer;
  clientId: string;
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
