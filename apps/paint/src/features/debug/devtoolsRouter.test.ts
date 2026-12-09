import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { breadcrumbCapacity, maxBridgeTimeoutMs } from '../../../scripts/paint-devtools/limits.mjs';
import type { PaintDebugApi } from './paintDebug';
import { answerDevtoolsCall } from './devtoolsConnector';
import { paintDevtoolsSocketPath } from './devtoolsPath';
import { createDevtoolsRouter, frameDemandLeaseMs, type DevtoolsPeer } from './devtoolsRouter';

function matchesResult(message: unknown, id?: string) {
  const result = message as { type?: string; id?: string };
  return result.type === 'bridge.result' && (id === undefined || result.id === id);
}

it('forwards an allowlisted call and encodes undefined as null', async () => {
  const api = {
    getState: () => ({ revision: 3 }),
    clearTrace: () => undefined
  } as unknown as PaintDebugApi;

  const state = await answerDevtoolsCall(api, { type: 'bridge.call', id: 'a', method: 'getState', args: [] });
  expect(JSON.parse(state!)).toEqual({ type: 'tab.result', id: 'a', ok: true, result: { revision: 3 } });

  const cleared = await answerDevtoolsCall(api, { type: 'bridge.call', id: 'b', method: 'clearTrace' });
  expect(JSON.parse(cleared!)).toEqual({ type: 'tab.result', id: 'b', ok: true, result: null });
});

it('rejects methods outside the allowlist and methods this build does not have', async () => {
  const api = { getState: () => ({}) } as unknown as PaintDebugApi;
  const denied = await answerDevtoolsCall(api, { type: 'bridge.call', id: '1', method: 'eval', args: ['1'] });
  expect(JSON.parse(denied!).error).toMatch(/not allowed/);

  const missing = await answerDevtoolsCall(api, {
    type: 'bridge.call', id: '2', method: 'inspectPixel', args: [{ x: 1, y: 2 }]
  });
  expect(JSON.parse(missing!).error).toMatch(/not available/);
  expect(await answerDevtoolsCall(undefined, { type: 'bridge.call', id: '3', method: 'getState' }))
    .toContain('not installed');
});

it('serializes thrown errors and refuses non-JSON results', async () => {
  const api = {
    dispatch: () => {
      throw new Error('The canvas is busy.');
    },
    getState: () => {
      const cycle: { self?: unknown } = {};
      cycle.self = cycle;
      return cycle;
    }
  } as unknown as PaintDebugApi;

  expect(JSON.parse((await answerDevtoolsCall(api, call('dispatch')))!).error).toBe('The canvas is busy.');
  expect(JSON.parse((await answerDevtoolsCall(api, call('getState')))!).error).toMatch(/not JSON-serializable/);
  expect(await answerDevtoolsCall(api, { type: 'tab.hello' })).toBeUndefined();
  expect(await answerDevtoolsCall(api, { type: 'bridge.call', method: 'getState' })).toBeUndefined();
});

it('keeps the socket path and call names aligned across the bridge', () => {
  const connector = readFileSync(new URL('./devtoolsConnector.ts', import.meta.url), 'utf8');
  const pathSource = readFileSync(new URL('./devtoolsPath.ts', import.meta.url), 'utf8');
  const router = readFileSync(new URL('./devtoolsRouter.ts', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../../../scripts/paint-devtools/bridgeClient.mjs', import.meta.url), 'utf8');

  expect(pathSource).toContain(`'${paintDevtoolsSocketPath}'`);
  expect(connector).toContain('paintDevtoolsSocketPath');
  expect(client).toContain(paintDevtoolsSocketPath);

  for (const token of ['tab.hello', 'tab.active', 'tab.result', 'bridge.call', 'bridge.registered', 'bridge.clients']) {
    expect(connector).toContain(`'${token}'`);
    expect(router).toContain(`'${token}'`);
  }

  for (const token of ['client.hello', 'client.call', 'bridge.result', 'no-tab']) {
    expect(client).toContain(`'${token}'`);
    expect(router).toContain(`'${token}'`);
  }
});

it('requires a tab id when several are present, lists metadata, and ignores late replies', () => {
  const { router, timers, fire } = manualRouter();
  const first = peer();
  const second = peer();
  const client = peer();
  router.bind(first, 'tab');
  router.bind(second, 'tab');
  router.bind(client, 'client');
  router.receive(first, hello('tab-a', 'http://a', 'A'));
  router.receive(second, hello('tab-b', 'http://b', 'B'));
  router.receive(client, JSON.stringify({ type: 'client.hello' }));

  router.receive(client, callMessage('1', 'getState'));
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.result', code: 'ambiguous-session', error: expect.stringMatching(/tab-a, tab-b/) });
  expect(first.sent).toEqual([{ type: 'bridge.registered', sessionId: 'tab-a', clients: 0 }]);
  expect(second.sent).toEqual([{ type: 'bridge.registered', sessionId: 'tab-b', clients: 0 }]);

  router.receive(first, JSON.stringify({ type: 'tab.active', url: 'http://a/next', title: 'A2', visibility: 'hidden', executionMode: 'main' }));
  router.receive(client, JSON.stringify({ type: 'client.sessions', id: 'list', sessionId: 'tab-a' }));
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.sessions', id: 'list', sessions: [{
    sessionId: 'tab-a', url: 'http://a/next', title: 'A2', visibility: 'hidden', executionMode: 'main',
    connectedAt: expect.any(Number), lastSeen: expect.any(Number)
  }] });
  router.receive(client, callMessage('2', 'listOperators', 'tab-a'));
  expect(first.sent.at(-1)).toMatchObject({ type: 'bridge.call', method: 'listOperators' });

  router.receive(client, callMessage('3', 'getTrace', 'tab-b'));
  expect(second.sent.at(-1)).toMatchObject({ type: 'bridge.call', method: 'getTrace' });

  const pending = second.sent.at(-1) as { id: string };
  expect(timers.at(-1)?.ms).toBe(30_000);
  fire();
  expect(client.sent.at(-1)).toMatchObject({
    type: 'bridge.result', id: '3', ok: false, code: 'timeout'
  });

  router.receive(second, JSON.stringify({ type: 'tab.result', id: pending.id, ok: true, result: { late: true } }));
  expect(client.sent.filter((message) => matchesResult(message, '3'))).toHaveLength(1);
});

it('wakes only the tab a client addresses, and sleeps it when the client detaches or goes quiet', () => {
  const { router, timers } = manualRouter();
  const tabA = peer();
  const tabB = peer();
  const client = peer();
  const second = peer();
  router.bind(tabA, 'tab');
  router.bind(tabB, 'tab');
  router.bind(client, 'client');
  router.bind(second, 'client');
  router.receive(tabA, hello('tab-a', 'http://a', 'A'));
  router.receive(tabB, hello('tab-b', 'http://b', 'B'));
  router.receive(client, JSON.stringify({ type: 'client.hello' }));
  router.receive(client, JSON.stringify({ type: 'client.sessions', id: 'list' }));
  expect(tabA.sent).toEqual([{ type: 'bridge.registered', sessionId: 'tab-a', clients: 0 }]);
  expect(tabB.sent).toEqual([{ type: 'bridge.registered', sessionId: 'tab-b', clients: 0 }]);

  router.receive(client, callMessage('1', 'getState', 'tab-a'));
  router.receive(client, callMessage('2', 'getState', 'tab-a'));
  router.receive(second, JSON.stringify({ type: 'client.hello' }));
  router.receive(second, callMessage('3', 'getState', 'tab-a'));
  expect(demandAnnouncements(tabA)).toEqual([1, 2]);
  expect(demandAnnouncements(tabB)).toEqual([]);

  router.disconnect(client);
  router.disconnect(second);
  expect(demandAnnouncements(tabA)).toEqual([1, 2, 1, 0]);
  expect(demandAnnouncements(tabB)).toEqual([]);

  const later = peer();
  const attached = peer();
  router.bind(attached, 'client');
  router.bind(later, 'tab');
  router.receive(attached, callMessage('4', 'getState', 'tab-a'));
  router.disconnect(tabA);
  router.receive(later, hello('tab-a', 'http://a', 'A'));
  expect(later.sent).toEqual([{ type: 'bridge.registered', sessionId: 'tab-a', clients: 1 }]);
});

it('renews a client lease on each call and drops it when the lease expires', () => {
  const { router, timers } = manualRouter();
  const tab = peer();
  const client = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  const leases = () => timers.filter(({ ms }) => ms === frameDemandLeaseMs);

  router.receive(client, callMessage('1', 'getState'));
  answer(router, tab, 0);
  expect(leases()).toHaveLength(1);

  router.receive(client, callMessage('2', 'getState'));
  answer(router, tab, 1);
  expect(leases()).toHaveLength(2);
  expect(leases()[0]?.cancelled).toBe(true);
  expect(demandAnnouncements(tab)).toEqual([1]);

  leases()[1]?.callback();
  expect(demandAnnouncements(tab)).toEqual([1, 0]);
  leases()[1]?.callback();
  expect(demandAnnouncements(tab)).toEqual([1, 0]);
});

it('holds the lease while a call outlives frameDemandLeaseMs and expires it after the call finishes', () => {
  vi.useFakeTimers();

  try {
    const router = createDevtoolsRouter();
    const tab = peer();
    const client = peer();
    router.bind(tab, 'tab');
    router.bind(client, 'client');
    router.receive(tab, hello('tab-a', 'http://a', 'A'));

    router.receive(client, JSON.stringify({ type: 'client.call', id: 'long', method: 'replay', timeoutMs: 600_000 }));
    router.receive(client, callMessage('short', 'getState'));
    answer(router, tab, 1);
    vi.advanceTimersByTime(frameDemandLeaseMs * 3);
    expect(demandAnnouncements(tab)).toEqual([1]);

    answer(router, tab, 0);
    vi.advanceTimersByTime(frameDemandLeaseMs - 1);
    expect(demandAnnouncements(tab)).toEqual([1]);
    vi.advanceTimersByTime(1);
    expect(demandAnnouncements(tab)).toEqual([1, 0]);
  } finally {
    vi.useRealTimers();
  }
});

it('starts the lease expiry when a pending call times out or the client detaches', () => {
  const { router, timers, fire } = manualRouter();
  const tab = peer();
  const client = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  const leases = () => timers.filter(({ ms }) => ms === frameDemandLeaseMs);

  router.receive(client, callMessage('1', 'getState'));
  expect(leases()).toHaveLength(0);
  fire(0);
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.result', id: '1', code: 'timeout' });
  expect(leases()).toHaveLength(1);

  router.receive(client, callMessage('2', 'getState'));
  expect(leases()[0]?.cancelled).toBe(true);
  router.disconnect(client);
  expect(demandAnnouncements(tab)).toEqual([1, 0]);
});

it('renews an existing lease on a breadcrumb read of a connected tab without creating one', () => {
  const { router, timers } = manualRouter();
  const tab = peer();
  const client = peer();
  const poller = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.bind(poller, 'client');
  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  const leases = () => timers.filter(({ ms }) => ms === frameDemandLeaseMs);

  router.receive(poller, callMessage('1', 'getBreadcrumbs'));
  expect(leases()).toHaveLength(0);
  expect(demandAnnouncements(tab)).toEqual([]);

  router.receive(client, callMessage('1', 'getState'));
  answer(router, tab, 0);
  expect(leases()).toHaveLength(1);

  router.receive(client, callMessage('2', 'getBreadcrumbs'));
  expect(leases()).toHaveLength(2);
  expect(leases()[0]?.cancelled).toBe(true);
  expect(leases()[1]?.cancelled).toBe(false);
  expect(demandAnnouncements(tab)).toEqual([1]);
});

it('creates no demand for breadcrumb reads of a disconnected tab', () => {
  const { router, timers } = manualRouter();
  const tab = peer();
  const client = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  router.disconnect(tab);
  router.receive(client, callMessage('1', 'getBreadcrumbs', 'tab-a'));
  expect(timers.filter(({ ms }) => ms === frameDemandLeaseMs)).toHaveLength(0);
});

it('pushes bounded per-tab breadcrumbs and serves them before a stuck tab replies', () => {
  const { router } = manualRouter();
  const tab = peer();
  const client = peer();
  const late = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.bind(late, 'client');
  router.receive(client, JSON.stringify({ type: 'client.hello' }));
  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  const events = Array.from({ length: breadcrumbCapacity + 1 }, (_, i) => ({ seq: i + 1, t: i, kind: 'phase', phase: 'settle' }));
  router.receive(tab, JSON.stringify({ type: 'tab.breadcrumbs', events: events.slice(0, -1) }));
  router.receive(tab, JSON.stringify({ type: 'tab.breadcrumbs', events: events.slice(-2) }));
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.breadcrumbs', sessionId: 'tab-a', events: events.slice(-1) });

  router.receive(late, JSON.stringify({ type: 'client.hello' }));
  expect(late.sent.at(-1)).toMatchObject({ type: 'bridge.breadcrumbs', sessionId: 'tab-a', replace: true, events: events.slice(1) });
  router.receive(client, callMessage('hung', 'getState'));
  const lastTabMessage = tab.sent.at(-1);
  router.receive(client, callMessage('diagnostics', 'getBreadcrumbs'));
  expect(tab.sent.at(-1)).toBe(lastTabMessage);
  expect(client.sent.at(-1)).toMatchObject({ id: 'diagnostics', result: { sessionId: 'tab-a', breadcrumbs: events.slice(1) } });
});

it('fails in-flight calls when the tab disconnects or reconnects', () => {
  const { router } = manualRouter();
  const tab = peer();
  const client = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  router.receive(client, JSON.stringify({ type: 'client.hello' }));
  router.receive(client, callMessage('1', 'getState'));
  router.receive(client, callMessage('2', 'getTrace'));

  const replacement = peer();
  router.bind(replacement, 'tab');
  router.receive(replacement, hello('tab-a', 'http://a', 'A'));
  expect(tab.closed).toBe(true);
  expect(client.sent.filter((message) => matchesResult(message))).toEqual([
    expect.objectContaining({ id: '1', ok: false, code: 'tab-reconnected' }),
    expect.objectContaining({ id: '2', ok: false, code: 'tab-reconnected' })
  ]);

  router.receive(client, callMessage('3', 'getState'));
  expect(replacement.sent.at(-1)).toMatchObject({ type: 'bridge.call', method: 'getState' });
  const bridgeId = (replacement.sent.at(-1) as { id: string }).id;
  router.receive(replacement, JSON.stringify({ type: 'tab.result', id: bridgeId, ok: true, result: { revision: 4 } }));
  expect(client.sent.at(-1)).toEqual({ type: 'bridge.result', id: '3', ok: true, result: { revision: 4 } });

  router.disconnect(replacement);
  router.receive(client, callMessage('4', 'getState'));
  expect(client.sent.at(-1)).toMatchObject({ id: '4', ok: false, code: 'no-tab' });
  router.disconnect(client);
  router.disconnect(client);
});

it('keeps disconnected breadcrumbs within the retention limit and continues the history on reconnect', () => {
  vi.useFakeTimers({ now: 1_000 });
  try {
    const { router } = manualRouter();
    const client = peer();
    router.bind(client, 'client');
    router.receive(client, JSON.stringify({ type: 'client.hello' }));
    const attach = (id: string, timeOrigin: number) => {
      const tab = peer();
      router.bind(tab, 'tab');
      router.receive(tab, hello(id, 'http://a', 'A'));
      router.receive(tab, JSON.stringify({
        type: 'tab.breadcrumbs', timeOrigin, events: [{ seq: 1, t: 0, kind: 'phase' }]
      }));
      return tab;
    };

    for (let i = 0; i < 5; i++) {
      router.disconnect(attach(`tab-${i}`, 21));
    }

    const read = (sessionId: string) => {
      router.receive(client, callMessage('history', 'getBreadcrumbs', sessionId));
      return client.sent.at(-1);
    };

    expect(read('tab-0')).toMatchObject({ code: 'unknown-session' });
    expect(read('tab-1')).toMatchObject({ result: {
      disconnectedAt: 1_000, breadcrumbs: [{ seq: 1, t: 0, connectionGeneration: 1 }]
    } });

    const sameDocument = attach('tab-1', 21);
    expect(read('tab-1')).toMatchObject({ ok: true, result: {
      breadcrumbs: [{ seq: 1, t: 0, connectionGeneration: 1 }]
    } });

    router.disconnect(sameDocument);
    attach('tab-1', 25);
    expect(read('tab-1')).toMatchObject({ ok: true, result: { breadcrumbs: [
      { seq: 1, t: 0, connectionGeneration: 1 }, { seq: 1, t: 0, connectionGeneration: 3 }
    ] } });

    vi.setSystemTime(1_000 + 5 * 60_000);
    expect(read('tab-2')).toMatchObject({ code: 'unknown-session' });
  } finally {
    vi.useRealTimers();
  }
});

it('caps call timeouts at the shared bridge limit', () => {
  const { router, timers } = manualRouter();
  const tab = peer();
  const client = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  router.receive(client, JSON.stringify({ type: 'client.hello' }));
  router.receive(client, JSON.stringify({
    type: 'client.call', id: '1', method: 'getState', timeoutMs: maxBridgeTimeoutMs + 50_000
  }));
  expect(timers.at(-1)?.ms).toBe(maxBridgeTimeoutMs);
});

it('keeps an upgrade role from becoming the other role', () => {
  const { router } = manualRouter();
  const tab = peer();
  const client = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.receive(tab, JSON.stringify({ type: 'client.hello' }));
  expect(tab.sent.at(-1)).toMatchObject({ type: 'bridge.error' });
  router.receive(client, JSON.stringify({ type: 'tab.hello', sessionId: 'x', url: 'http://a', title: 'A' }));
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.error' });

  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  router.receive(client, JSON.stringify({ type: 'client.hello' }));
  router.receive(client, callMessage('1', 'getState'));
  expect(tab.sent.at(-1)).toMatchObject({ type: 'bridge.call', method: 'getState' });
});

it('reports a missing session and a call that arrives before a role', () => {
  const { router } = manualRouter();
  const client = peer();
  router.receive(client, '{');
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.error' });

  expect(() => router.receive(client, JSON.stringify({ type: { bad: true } }))).not.toThrow();
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.error', error: expect.stringMatching(/string/) });
  router.receive(client, JSON.stringify({ type: null }));
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.error' });

  router.receive(client, JSON.stringify({ type: 'client.call', id: '1', method: 'getState' }));
  expect(client.sent.at(-1)).toMatchObject({ type: 'bridge.error' });

  router.bind(client, 'client');
  router.receive(client, JSON.stringify({ type: 'client.hello' }));
  router.receive(client, callMessage('9', 'getState', 'missing'));
  expect(client.sent.at(-1)).toMatchObject({ id: '9', ok: false, code: 'unknown-session' });
});

it('drops client frames from a tab that is closing and does not grant that tab the client role', () => {
  const { router } = manualRouter();
  const tab = peer();
  const client = peer();
  router.bind(tab, 'tab');
  router.bind(client, 'client');
  router.receive(tab, hello('tab-a', 'http://a', 'A'));
  router.receive(tab, callMessage('8', 'getState'));
  expect(tab.sent.at(-1)).toMatchObject({ type: 'bridge.error', error: expect.stringMatching(/Paint tab/) });

  const replacement = peer();
  router.bind(replacement, 'tab');
  router.receive(replacement, hello('tab-a', 'http://a', 'A'));
  expect(tab.closed).toBe(true);

  const clientCount = client.sent.length;
  const tabCount = tab.sent.length;
  router.receive(tab, JSON.stringify({ type: 'client.hello' }));
  router.receive(tab, callMessage('9', 'getState'));
  router.receive(tab, hello('other', 'http://a', 'A'));
  expect(client.sent).toHaveLength(clientCount);
  expect(tab.sent).toHaveLength(tabCount);

  router.receive(client, callMessage('2', 'getState'));
  expect(replacement.sent.at(-1)).toMatchObject({ type: 'bridge.call', method: 'getState' });
  expect(tab.sent.some((message) => (message as { type?: string }).type === 'bridge.call')).toBe(false);
});

/** Answers the `index`th `bridge.call` the tab received. */
function answer(router: ReturnType<typeof createDevtoolsRouter>, tab: ReturnType<typeof peer>, index: number) {
  const calls = tab.sent.filter((message) => (message as { type?: string }).type === 'bridge.call') as { id: string }[];
  router.receive(tab, JSON.stringify({ type: 'tab.result', id: calls[index]?.id, ok: true, result: null }));
}

function demandAnnouncements(tab: { sent: unknown[] }) {
  return tab.sent
    .filter((message): message is { type: 'bridge.clients'; clients: number } => (message as { type?: string }).type === 'bridge.clients')
    .map(({ clients }) => clients);
}

function call(method: string) {
  return { type: 'bridge.call', id: '1', method, args: [] };
}

function hello(sessionId: string, url: string, title: string) {
  return JSON.stringify({ type: 'tab.hello', sessionId, url, title });
}

function callMessage(id: string, method: string, sessionId?: string) {
  return JSON.stringify({ type: 'client.call', id, method, ...(sessionId ? { sessionId } : {}) });
}

function manualRouter() {
  const timers: { callback: () => void; ms: number; cancelled: boolean }[] = [];
  const router = createDevtoolsRouter({
    schedule(callback, ms) {
      const timer = { callback, ms, cancelled: false };
      timers.push(timer);
      return {
        cancel() {
          timer.cancelled = true;
        }
      };
    }
  });

  return {
    router,
    timers,
    fire(index = timers.length - 1) {
      const timer = timers[index];

      if (!timer || timer.cancelled) {
        throw new Error('No pending timer.');
      }

      timer.callback();
    }
  };
}

function peer() {
  const sent: unknown[] = [];
  const handle: DevtoolsPeer & { sent: unknown[]; closed: boolean } = {
    sent,
    closed: false,
    send(payload) {
      sent.push(JSON.parse(payload));
    },
    close() {
      handle.closed = true;
    }
  };
  return handle;
}
