// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { PaintDebugApi } from './paintDebug';
import { answerDevtoolsCall, connectPaintDevtools, devtoolsHostPollMs } from './devtoolsConnector';
import { paintFrameBreadcrumbsEnabled } from './paintBreadcrumbs';

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 0;
  sent: string[] = [];

  constructor(public url: string, public protocols?: string | string[]) {
    super();
    sockets.push(this);
    queueMicrotask(() => {
      if (this.readyState === FakeSocket.CLOSED) {
        return;
      }

      this.readyState = FakeSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    });
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    if (this.readyState === FakeSocket.CLOSED) {
      return;
    }

    this.readyState = FakeSocket.CLOSED;
    this.dispatchEvent(new Event('close'));
  }
}

const sockets: FakeSocket[] = [];

afterEach(() => {
  const host = window as Window & { paintDevtoolsConnector?: { stop(): void } };
  host.paintDevtoolsConnector?.stop();
  delete window.__paintDebug;
  sessionStorage.clear();
  window.location.hash = '';
  sockets.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('does not register until a Paint debug host exists, and ignores a copied session id', async () => {
  vi.stubGlobal('WebSocket', FakeSocket);
  sessionStorage.setItem('paint-devtools-session', 'copied-from-opener');
  connectPaintDevtools();
  expect(sockets).toHaveLength(0);

  window.__paintDebug = {} as PaintDebugApi;
  connectPaintDevtools();
  await flush();
  expect(sockets).toHaveLength(1);
  const hello = JSON.parse(sockets[0]!.sent[0]!) as { sessionId: string };
  expect(hello.sessionId).not.toBe('copied-from-opener');
  expect(sessionStorage.getItem('paint-devtools-session')).toBe('copied-from-opener');

  connectPaintDevtools();
  await flush();
  const again = JSON.parse(sockets.at(-1)!.sent[0]!) as { sessionId: string };
  expect(again.sessionId).toBe(hello.sessionId);
});

it('makes frame breadcrumbs follow the attached DevTools clients and drops the socket when the debug host is removed', async () => {
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.useFakeTimers();
  window.__paintDebug = {} as PaintDebugApi;
  connectPaintDevtools();
  await flush();
  expect(sockets).toHaveLength(1);
  expect(paintFrameBreadcrumbsEnabled()).toBe(false);
  const tell = (message: object) => {
    sockets[0]!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
    return flush();
  };
  await tell({ type: 'bridge.registered', clients: 0 });
  expect(paintFrameBreadcrumbsEnabled()).toBe(false);
  await tell({ type: 'bridge.clients', clients: 1 });
  expect(paintFrameBreadcrumbsEnabled()).toBe(true);
  await tell({ type: 'bridge.clients', clients: 0 });
  expect(paintFrameBreadcrumbsEnabled()).toBe(false);
  await tell({ type: 'bridge.clients', clients: 2 });
  expect(paintFrameBreadcrumbsEnabled()).toBe(true);

  delete window.__paintDebug;
  await vi.advanceTimersByTimeAsync(devtoolsHostPollMs);
  expect(sockets[0]!.readyState).toBe(FakeSocket.CLOSED);
  expect(sockets).toHaveLength(1);
  expect(paintFrameBreadcrumbsEnabled()).toBe(false);
  vi.stubGlobal('__paintBreadcrumbSink', vi.fn());
  expect(paintFrameBreadcrumbsEnabled()).toBe(true);
});

it('returns a structured unavailable error when a tab has no LEGO debug host', async () => {
  vi.stubGlobal('__paintLegoDebug', undefined);
  const call = { type: 'bridge.call', id: 'ui', method: 'getUiState' };
  expect(JSON.parse((await answerDevtoolsCall(undefined, call))!)).toMatchObject({ ok: false, code: 'unavailable' });
});

it('does not log a rejected handshake more than once per reconnect', async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const created: ManualSocket[] = [];

  class ManualSocket extends EventTarget {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;

    constructor(public url: string) {
      super();
      created.push(this);
    }

    close() {
      this.readyState = ManualSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }
  }

  vi.stubGlobal('WebSocket', ManualSocket);
  window.__paintDebug = {} as PaintDebugApi;
  connectPaintDevtools();
  await flush();
  expect(created).toHaveLength(1);
  created[0]!.dispatchEvent(new Event('error'));
  created[0]!.dispatchEvent(new Event('error'));
  created[0]!.readyState = ManualSocket.CLOSED;
  created[0]!.dispatchEvent(new Event('close'));
  await vi.advanceTimersByTimeAsync(299);
  expect(created).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(created).toHaveLength(2);
  expect(errorSpy).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

it('does not reset reconnect backoff until the tab is registered', async () => {
  vi.useFakeTimers();
  const created: ManualSocket[] = [];

  class ManualSocket extends EventTarget {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    sent: string[] = [];

    constructor(public url: string) {
      super();
      created.push(this);
    }

    send(data: string) {
      this.sent.push(data);
    }

    close() {
      this.readyState = ManualSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }
  }

  vi.stubGlobal('WebSocket', ManualSocket);
  window.__paintDebug = {} as PaintDebugApi;
  connectPaintDevtools();
  await flush();
  expect(created).toHaveLength(1);
  created[0]!.readyState = ManualSocket.CLOSED;
  created[0]!.dispatchEvent(new Event('close'));
  await vi.advanceTimersByTimeAsync(299);
  expect(created).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(created).toHaveLength(2);

  created[1]!.readyState = ManualSocket.OPEN;
  created[1]!.dispatchEvent(new Event('open'));
  await flush();
  created[1]!.readyState = ManualSocket.CLOSED;
  created[1]!.dispatchEvent(new Event('close'));
  await vi.advanceTimersByTimeAsync(599);
  expect(created).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(created).toHaveLength(3);

  created[2]!.readyState = ManualSocket.OPEN;
  created[2]!.dispatchEvent(new Event('open'));
  await flush();
  created[2]!.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ type: 'bridge.registered', sessionId: 'x' })
  }));
  await flush();
  created[2]!.readyState = ManualSocket.CLOSED;
  created[2]!.dispatchEvent(new Event('close'));
  await vi.advanceTimersByTimeAsync(299);
  expect(created).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(created).toHaveLength(4);
});

it('refuses a presented read that exceeds the payload budget before calling the editor', async () => {
  let read = false;
  const huge = {
    getState: () => ({ presented: { width: 5120, height: 4096 } }),
    readPresentedPixels() {
      read = true;
      return { width: 1, height: 1 };
    }
  } as unknown as PaintDebugApi;
  const denied = JSON.parse((await answerDevtoolsCall(huge, {
    type: 'bridge.call', id: '1', method: 'readPresentedPixels', args: []
  }))!);
  expect(denied.ok).toBe(false);
  expect(denied.error).toMatch(/presented frame/);
  expect(denied.error).toMatch(/smaller rect/);
  expect(read).toBe(false);

  const small = {
    getState: () => ({ presented: { width: 2, height: 2 } }),
    readPresentedPixels: () => ({ width: 2, height: 2, data: 'aa' })
  } as unknown as PaintDebugApi;
  const allowed = JSON.parse((await answerDevtoolsCall(small, {
    type: 'bridge.call', id: '2', method: 'readPresentedPixels'
  }))!);
  expect(allowed.ok).toBe(true);
});

it('mints a session id when randomUUID is unavailable', async () => {
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
    throw new Error('insecure context');
  });
  window.__paintDebug = {} as PaintDebugApi;
  connectPaintDevtools();
  await flush();
  const hello = JSON.parse(sockets[0]!.sent[0]!) as { sessionId: string };
  expect(hello.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}
