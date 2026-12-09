// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { PaintDebugApi } from './paintDebug';
import { connectPaintDevtools, devtoolsHostPollMs } from './devtoolsConnector';

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 0;
  sent: string[] = [];

  constructor(public url: string) {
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

it('drops the socket when the debug host is removed', async () => {
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.useFakeTimers();
  window.__paintDebug = {} as PaintDebugApi;
  connectPaintDevtools();
  await flush();
  expect(sockets).toHaveLength(1);

  delete window.__paintDebug;
  await vi.advanceTimersByTimeAsync(devtoolsHostPollMs);
  expect(sockets[0]!.readyState).toBe(FakeSocket.CLOSED);
  expect(sockets).toHaveLength(1);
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
