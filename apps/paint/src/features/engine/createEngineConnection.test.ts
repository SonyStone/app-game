// @vitest-environment jsdom
import { ok, type Result } from 'neverthrow';
import type { PaintError } from '../../shared/errors';
import { createEffect, createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createEngineConnection } from './createEngineConnection';
import { createEngineEvents } from './createEngineEvents';
import { createEngineRpc } from './createEngineRpc';
import { openPaintTransport, type EngineHandlers, type EngineInit, type PaintTransport } from './openPaintTransport';

vi.mock('./openPaintTransport', () => ({ openPaintTransport: vi.fn() }));

const transports: ReturnType<typeof fakeTransport>[] = [];
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  for (const transport of transports.splice(0)) {
    transport.handlers.message({ type: 'disposed' });
  }

  history.replaceState(null, '', '/');
  vi.useRealTimers();
});

it('settles requests on switch and ignores stale replies for a new request ID', async () => {
  const { connection, rpc, download } = mount();
  const first = transports[0]!;
  first.handlers.message({ type: 'ready' });
  flush();

  const pending = download();
  expect(rpc.pendingCount()).toBe(1);
  expect(connection.switchMode('main')).toBe(true);
  connection.send({ type: 'save' });
  expect(first.post).toHaveBeenLastCalledWith({ type: 'checkpoint', includeTools: true });
  first.handlers.message({ type: 'checkpointed' });
  first.handlers.message({ type: 'disposed' });
  flush();
  expect((await pending)._unsafeUnwrapErr()).toMatchObject({ kind: 'engine', code: 'disconnected' });

  const second = transports[1]!;
  second.handlers.message({ type: 'ready' });
  const next = download();
  const command = second.post.mock.lastCall?.[0];
  if (command?.type !== 'download' || command.requestId === undefined) {
    throw new Error('Expected a correlated download');
  }

  const blob = new Blob(['new drawing']);
  const reply = { type: 'download', requestId: command.requestId, blob, name: 'drawing.paint' } as const;
  first.handlers.message(reply);
  expect(rpc.pendingCount()).toBe(1);
  second.handlers.message(reply);
  expect(await next).toEqual(ok(blob));
});

it('reads staged readiness and refuses a duplicate switch in the same event', () => {
  const { connection } = mount();
  const first = transports[0]!;
  first.handlers.message({ type: 'ready' });
  expect(connection.canEdit()).toBe(true);
  expect(connection.switchMode('main')).toBe(true);
  expect(connection.switchMode('main')).toBe(false);
  expect(connection.canEdit()).toBe(false);
  connection.send({ type: 'save' });
  expect(first.post.mock.calls.filter(([command]) => command.type === 'checkpoint')).toHaveLength(1);
  expect(first.post).toHaveBeenLastCalledWith({ type: 'checkpoint', includeTools: true });
});

it.each(['worker', 'main'] as const)('binds a preview before a same-turn %s receipt and ignores its retired connection', async (mode) => {
  history.replaceState(null, '', `/?paintThread=${mode}`);
  const { connection, events, rpc } = mount();
  const first = transports[0]!;
  first.handlers.message({ type: 'ready' });
  const received: number[] = [];
  const accepted = vi.fn((opId: number) => { received.push(opId); });
  const unsubscribe = events.onReceipt(({ opId }) => { received.push(-opId); });
  first.post.mockImplementationOnce((command) => {
    if (command.type !== 'edit' || command.requestId === undefined) {
      throw new Error('Expected an edit request');
    }
    const { requestId } = command;
    first.handlers.message({ type: 'receipt', lifecycle: {
      generation: 1, opId: 2, requestId, revision: 4, kind: 'edit', milestone: 'accepted', preview: true
    } });
    first.handlers.message({ type: 'receipt', receipt: {
      opId: 2, revision: 4, kind: 'edit', status: 'rolled-back', dirtyLayers: []
    } });
    first.handlers.message({ type: 'edited', requestId, previewOpId: 2, result: { ok: true, value: undefined } });
    return ok();
  });
  const opening = rpc.request('other', (requestId) =>
    connection.post({ type: 'edit', edit: 'local-undo', command: undefined, requestId }), { onPreviewAccepted: accepted });
  expect(received).toEqual([2, -2]);
  expect((await opening).isOk()).toBe(true);

  connection.takeOver();
  flush();
  const next = transports[1]!;
  next.handlers.message({ type: 'ready' });
  const pending = rpc.request('other', (requestId) =>
    connection.post({ type: 'edit', edit: 'local-undo', command: undefined, requestId }), { onPreviewAccepted: accepted });
  const command = next.post.mock.lastCall?.[0];
  if (command?.type !== 'edit' || command.requestId === undefined) {
    throw new Error('Expected a replacement edit request');
  }

  first.handlers.message({ type: 'receipt', lifecycle: {
    generation: 1, opId: 2, requestId: command.requestId, revision: 4, kind: 'edit', milestone: 'accepted', preview: true
  } });
  expect(accepted).toHaveBeenCalledOnce();
  next.handlers.message({ type: 'edited', requestId: command.requestId, result: { ok: true, value: undefined } });
  await pending;
  unsubscribe();
});

it.each(['disposed', 'error', 'timeout'] as const)('settles a storage handoff on %s and can take storage back', async (outcome) => {
  vi.useFakeTimers();
  const { connection, download } = mount();
  const first = transports[0]!;
  expect(first.init.storageWaitMs).toBe(13_500);
  first.handlers.message({ type: 'ready' });
  const pending = download();

  const moved = connection.moveOut();
  flush();
  expect(connection.storageLock()).toBe('moved');
  expect(connection.ready()).toBe(false);
  expect(first.post).toHaveBeenLastCalledWith({ type: 'dispose', handoff: true });
  expect(first.close).not.toHaveBeenCalled();
  expect((await pending)._unsafeUnwrapErr()).toMatchObject({ kind: 'engine', code: 'disconnected' });
  expect(await connection.moveOut()).toBe(false);

  if (outcome === 'timeout') {
    vi.runOnlyPendingTimers();
  } else if (outcome === 'error') {
    first.handlers.message({ type: 'error', message: 'Could not save', recoverable: false });
  } else {
    first.handlers.message({ type: 'disposed' });
  }

  expect(await moved).toBe(outcome === 'disposed');
  expect(first.close).toHaveBeenCalledOnce();

  const previous = connection.session();
  connection.takeOver();
  flush();
  expect(connection.session()).toEqual(previous);
  expect(connection.session()).not.toBe(previous);
  expect(connection.storageLock()).toBeUndefined();
  expect(transports[1]!.init).toMatchObject({ takeOver: true });
  expect(transports[1]!.init).not.toHaveProperty('storageWaitMs');
});

it('keeps the first preparation handler until its owner is disposed', () => {
  const { connection } = mount();
  const first = vi.fn(() => undefined);
  const second = vi.fn(() => undefined);
  const release = createRoot((stop) => {
    connection.onPrepare(first);
    return stop;
  });
  try {
    expect(() => connection.onPrepare(second)).toThrow('Engine preparation already has an owner');
    transports[0]!.handlers.message({ type: 'ready' });
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
  } finally {
    release();
  }

  const releaseSecond = createRoot((stop) => {
    connection.onPrepare(second);
    return stop;
  });
  try {
    transports[0]!.handlers.message({ type: 'ready' });
    expect(second).toHaveBeenCalledOnce();
  } finally {
    releaseSecond();
  }
});

it('awaits preparation after recovery and reconnection, ignoring superseded ready handshakes', async () => {
  const prepare = vi.fn(() => Promise.withResolvers<Result<void, PaintError>>());
  const { connection } = mount(() => prepare().promise);
  const first = transports[0]!;
  first.handlers.message({ type: 'ready' });
  first.handlers.message({ type: 'error', message: 'Device lost', recoverable: true });
  first.handlers.message({ type: 'ready' });
  expect(prepare).toHaveBeenCalledTimes(2);

  async function finish(index: number) {
    const work = prepare.mock.results[index]!.value;
    work.resolve(ok());
    await work.promise;
    flush();
  }

  await finish(0);
  expect(connection.canEdit()).toBe(false);
  await finish(1);
  expect(connection.canEdit()).toBe(true);

  first.handlers.message({ type: 'ready' });
  connection.takeOver();
  flush();
  transports[1]!.handlers.message({ type: 'ready' });
  expect(prepare).toHaveBeenCalledTimes(4);
  await finish(2);
  expect(connection.canEdit()).toBe(false);
  await finish(3);
  expect(connection.canEdit()).toBe(true);
});

it('keeps the engine unready when preparation resolves after a transport failure', async () => {
  const pending = Promise.withResolvers<Result<void, PaintError>>();
  const { connection } = mount(() => pending.promise);
  const { handlers } = transports[0]!;
  handlers.message({ type: 'ready' });
  handlers.error({ kind: 'error', cause: new ErrorEvent('error', { message: 'Worker stopped' }) });
  pending.resolve(ok());
  await pending.promise;
  flush();
  expect(connection.ready()).toBe(false);
});

function mount(prepare?: Parameters<ReturnType<typeof createEngineConnection>['onPrepare']>[0]) {
  vi.mocked(openPaintTransport).mockImplementation((_mode, _canvas, init, handlers) => {
    const transport = fakeTransport(init, handlers);
    transports.push(transport);
    return ok(transport);
  });

  const mounted = createRoot((stop) => {
    dispose = stop;
    const options = {
      settings: { debug: () => false, liveTail: () => false, adaptiveQuality: () => false },
      onError: vi.fn(),
      storageWaitMs: 13_500
    };
    const rpc = createEngineRpc<{ export: Blob; other: unknown }>({ timeoutMs: 30_000 });
    const events = createEngineEvents(options, undefined, rpc.receive, rpc.receivePreview);
    const connection = createEngineConnection(options, {
      events,
      disconnectRequests: rpc.disconnect,
      clearResources: vi.fn()
    });
    if (prepare) {
      connection.onPrepare(prepare);
    }

    createEffect(connection.session, ({ mode }) => connection.connect(document.createElement('canvas'), mode));

    return {
      connection,
      events,
      rpc,
      download: () => rpc.request('export', (requestId) => connection.post({ type: 'download', requestId }))
    };
  });
  flush();
  return mounted;
}

function fakeTransport(init: EngineInit, handlers: EngineHandlers) {
  return { init, handlers, generation: 1, post: vi.fn<PaintTransport['post']>(() => ok()), close: vi.fn() };
}
