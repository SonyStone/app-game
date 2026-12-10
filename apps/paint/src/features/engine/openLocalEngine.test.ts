import { afterEach, expect, it, vi } from 'vitest';
import { openLocalEngine } from './openLocalEngine';
import { createPaintWireClient, type EngineHandlers, type EngineInit } from './openPaintTransport';
import { encodePaintOutput, type PaintConnectionEvent, type PaintInputEnvelope } from '@app-game/paint-core/protocol';
import * as canvasUpdates from '../../shared/paintCanvasUpdates';
import type { createStudioRuntime } from './studioRuntime';

const runtime = vi.hoisted(() => ({
  failStart: false,
  sent: [] as PaintInputEnvelope[],
  terminate: vi.fn(),
  emit: undefined as ((event: PaintConnectionEvent) => void) | undefined,
  present: undefined as Parameters<typeof createStudioRuntime>[2]
}));
vi.mock('./studioRuntime', () => ({
  createStudioRuntime: (...[post, , onPresent]: Parameters<typeof createStudioRuntime>) => {
    if (runtime.failStart) {
      throw new Error('No adapter');
    }

    let seq = 0;
    runtime.emit = (event) => post(encodePaintOutput(event, runtime.sent[0]!.generation, ++seq));
    runtime.present = onPresent;
    return { receive: (command: PaintInputEnvelope) => runtime.sent.push(command), terminate: runtime.terminate };
  }
}));

afterEach(() => {
  runtime.failStart = false;
  runtime.sent.length = 0;
  runtime.terminate.mockClear();
  runtime.emit = undefined;
  runtime.present = undefined;
  vi.restoreAllMocks();
});

it('queues commands, including init, until the engine module loads, and clones messages both ways', async () => {
  const handlers = { message: vi.fn(), error: vi.fn() };
  const canvas = {} as HTMLCanvasElement;
  const transport = open(canvas, { size: { width: 10, height: 10 }, dpr: 1 }, handlers);
  const command = { type: 'operation', operation: { id: 'history.undo' }, requestId: 'undo' } as const;
  transport.post(command);
  expect(runtime.sent).toEqual([]);

  await vi.waitFor(() => expect(runtime.sent).toHaveLength(2));
  expect(runtime.sent[0]).toMatchObject({ payload: { type: 'init', canvas }, seq: 1, generation: transport.generation });
  expect(runtime.sent[1]?.payload).toEqual(command);
  expect(runtime.sent[1]?.payload).not.toBe(command);

  const event = { type: 'ready' } as const;
  runtime.emit!(event);
  expect(handlers.message).toHaveBeenCalledWith(event);
  expect(handlers.message.mock.calls[0]![0]).not.toBe(event);

  transport.close();
  expect(runtime.terminate).toHaveBeenCalledOnce();
  runtime.emit!(event);
  expect(handlers.message).toHaveBeenCalledOnce();
});

it('reports a runtime that throws while starting, but not after the transport closed', async () => {
  runtime.failStart = true;
  const handlers = { message: vi.fn(), error: vi.fn() };
  open({} as HTMLCanvasElement, { size: { width: 1, height: 1 }, dpr: 1 }, handlers);
  await vi.waitFor(() => expect(handlers.error).toHaveBeenCalledOnce());
  expect(handlers.error.mock.calls[0]![0]).toMatchObject({ kind: 'create', cause: expect.any(Error) });

  const closed = { message: vi.fn(), error: vi.fn() };
  open({} as HTMLCanvasElement, { size: { width: 1, height: 1 }, dpr: 1 }, closed).close();
  await new Promise((resolve) => setTimeout(resolve));
  expect(closed.error).not.toHaveBeenCalled();
});

it('only publishes its own canvas while open and isolates a failing listener', async () => {
  const handlers = { message: vi.fn(), error: vi.fn() };
  const canvas = {} as HTMLCanvasElement;
  const otherCanvas = {} as HTMLCanvasElement;
  const error = new Error('listener failed');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const first = vi.fn(() => { throw error; });
  const remaining = vi.fn();
  const otherListener = vi.fn();
  canvasUpdates.observePaintCanvas(canvas, first);
  canvasUpdates.observePaintCanvas(canvas, remaining);
  canvasUpdates.observePaintCanvas(otherCanvas, otherListener);

  const transport = open(canvas, { size: { width: 10, height: 10 }, dpr: 1 }, handlers);
  await vi.waitFor(() => expect(runtime.present).toBeDefined());
  const present = runtime.present!;
  present(otherCanvas);
  expect(canvasUpdates.paintCanvasVersion(otherCanvas)).toBe(0);
  expect(canvasUpdates.paintCanvasVersion(canvas)).toBe(0);
  expect(otherListener).not.toHaveBeenCalled();

  expect(() => present(canvas)).not.toThrow();
  expect(first).toHaveBeenCalledExactlyOnceWith(1);
  expect(remaining).toHaveBeenCalledExactlyOnceWith(1);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), error);
  expect(handlers.error).not.toHaveBeenCalled();

  transport.close();
  present(canvas);
  expect(canvasUpdates.paintCanvasVersion(canvas)).toBe(1);
  expect(remaining).toHaveBeenCalledOnce();
});

it('guards the submit task if publishing itself throws', async () => {
  const error = new Error('could not publish');
  vi.spyOn(canvasUpdates, 'notifyPaintCanvas').mockImplementationOnce(() => { throw error; });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const canvas = {} as HTMLCanvasElement;
  const transport = open(canvas, { size: { width: 10, height: 10 }, dpr: 1 }, { message: vi.fn(), error: vi.fn() });
  await vi.waitFor(() => expect(runtime.present).toBeDefined());

  expect(() => runtime.present!(canvas)).not.toThrow();
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), error);
  transport.close();
});

function open(canvas: HTMLCanvasElement, init: EngineInit, handlers: EngineHandlers) {
  return openLocalEngine(canvas, init, handlers, createPaintWireClient(handlers.message));
}
