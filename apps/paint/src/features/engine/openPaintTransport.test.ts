// @vitest-environment jsdom
import { err, ok } from 'neverthrow';
import { afterEach, expect, it, vi } from 'vitest';
import { openPaintTransport, type EngineCommand } from './openPaintTransport';
import { encodePaintInput, encodePaintOutput, type PaintInputEnvelope } from '@app-game/paint-core/protocol';
import { createStudioRuntime } from './studioRuntime';
import type { PaintWorkerInput } from './sharedPaintSamples';

const worker = vi.hoisted(() => ({ close: vi.fn(), post: vi.fn(), message: vi.fn<(event: { data: unknown }) => void>() }));
vi.mock('@app-game/solid-gpu/worker/openWorker', () => ({
  openWorker: (_create: unknown, handlers: { message: typeof worker.message }) => {
    worker.message.mockImplementation(handlers.message);
    return ok(worker);
  }
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('transfers the canvas inside v1 init and drops old generations and replayed events', () => {
  vi.stubGlobal('navigator', { gpu: {} });
  worker.post.mockReturnValue(ok());
  const canvas = document.createElement('canvas');
  const offscreen = {} as OffscreenCanvas;
  canvas.transferControlToOffscreen = () => offscreen;
  const message = vi.fn();
  const opened = openPaintTransport('worker', canvas, { size: { width: 1, height: 1 }, dpr: 1 }, { message, error: vi.fn() });
  const { generation } = opened._unsafeUnwrap();
  expect(worker.post).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ version: 1, channel: 'command', generation, seq: 1, payload: expect.objectContaining({ canvas: offscreen }) }),
    [offscreen]
  );
  const ready = { type: 'ready' } as const;
  worker.message({ data: encodePaintOutput(ready, generation! + 1, 2) });
  expect(message).not.toHaveBeenCalled();
  const current = encodePaintOutput(ready, generation!, 1);
  worker.message({ data: current });
  worker.message({ data: current });
  expect(message).toHaveBeenCalledExactlyOnceWith(ready);
});

it('closes the newly opened worker when the primary canvas already has a context', () => {
  vi.stubGlobal('navigator', { gpu: {} });
  const canvas = document.createElement('canvas');
  const cause = new DOMException('Canvas is already in use', 'InvalidStateError');
  canvas.transferControlToOffscreen = () => {
    throw cause;
  };
  const result = openPaintTransport(
    'worker',
    canvas,
    { size: { width: 1, height: 1 }, dpr: 1 },
    {
      message: vi.fn(),
      error: vi.fn()
    }
  );
  expect(result.isErr() && result.error).toMatchObject({ code: 'stopped', cause });
  expect(worker.post).not.toHaveBeenCalled();
  expect(worker.close).toHaveBeenCalledOnce();
});

it.each(['init', 'sample-range'] as const)('retries a rejected shared %s on the ordinary wire with the same sequence', (reject) => {
  vi.stubGlobal('navigator', { gpu: {} });
  vi.stubGlobal('crossOriginIsolated', true);
  const canvas = document.createElement('canvas');
  const offscreen = {} as OffscreenCanvas;
  canvas.transferControlToOffscreen = () => offscreen;
  worker.post.mockImplementation((message: PaintWorkerInput) => {
    if (message.payload.type === reject && (reject !== 'init' || 'sampleBuffer' in message)) {
      return err({ kind: 'post', cause: new DOMException('Cannot share buffer', 'DataCloneError') });
    }
    return ok();
  });

  const transport = openPaintTransport('worker', canvas, { size: { width: 1, height: 1 }, dpr: 1 }, {
    message: vi.fn(), error: vi.fn()
  })._unsafeUnwrap();
  worker.message({ data: { ...encodePaintOutput({ type: 'ready' }, transport.generation, 1), sampleBufferAdopted: true } });
  const packet = { type: 'samples', samples: [{ x: 3, y: 2, pressure: 0.5, time: 1 }] } satisfies EngineCommand;
  transport.post(packet)._unsafeUnwrap();
  transport.post(packet)._unsafeUnwrap();

  const [startup, second, third, fourth] = worker.post.mock.calls.map(([message]) => message);
  expect(startup).toHaveProperty('sampleBuffer');
  expect(second).not.toHaveProperty('sampleBuffer');
  expect([third, fourth]).toEqual([2, 3].map((seq) => encodePaintInput(packet, transport.generation, seq)));
  if (reject === 'init') {
    expect(second).toEqual(encodePaintInput({ type: 'init', canvas: offscreen, size: { width: 1, height: 1 }, dpr: 1 },
      transport.generation, 1));
  } else {
    expect(second).toMatchObject({ seq: 2, payload: { type: 'sample-range' } });
  }
  transport.close();
});

it.each([true, false])('waits for the current ready envelope to confirm ring adoption (%s)', (adopted) => {
  vi.stubGlobal('navigator', { gpu: {} });
  vi.stubGlobal('crossOriginIsolated', true);
  worker.post.mockReturnValue(ok());
  const canvas = document.createElement('canvas');
  canvas.transferControlToOffscreen = () => ({} as OffscreenCanvas);
  const packet = { type: 'samples', samples: [{ x: 3, y: 2, pressure: 0.5, time: 1 }] } satisfies EngineCommand;
  const transport = openPaintTransport('worker', canvas, { size: { width: 1, height: 1 }, dpr: 1 }, {
    message: () => transport.post(packet)._unsafeUnwrap(),
    error: vi.fn()
  })._unsafeUnwrap();
  const { generation } = transport;
  worker.message({ data: { ...encodePaintOutput({ type: 'ready' }, generation + 1, 1), sampleBufferAdopted: true } });
  transport.post(packet)._unsafeUnwrap();
  const ready = encodePaintOutput({ type: 'ready' }, generation, 1);
  worker.message({ data: adopted ? { ...ready, sampleBufferAdopted: true } : ready });

  const [startup, before, after] = worker.post.mock.calls.map(([message]) => message);
  expect(startup).toHaveProperty('sampleBuffer');
  expect(before).toEqual(encodePaintInput(packet, generation, 2));
  expect(after).toMatchObject({ seq: 3, payload: { type: adopted ? 'sample-range' : 'samples' } });
  transport.close();
});

it('rejects an unwrapped init synchronously so the worker reports an error', async () => {
  const post = vi.fn();
  const runtime = createStudioRuntime(post, vi.fn());
  try {
    const init = { type: 'init', canvas: document.createElement('canvas'), size: { width: 1, height: 1 }, dpr: 1 };
    expect(() => runtime.receive(init)).toThrow('Expected a v1 Paint protocol envelope.');
    expect(post).not.toHaveBeenCalled();
  } finally {
    await runtime.terminate();
  }
});

it.each(['worker', 'main'] as const)('returns an error to the %s adapter when the init tools are invalid', async (mode) => {
  vi.stubGlobal('navigator', { gpu: {} });
  vi.stubGlobal('OffscreenCanvas', class {});
  const canvas = document.createElement('canvas');
  canvas.transferControlToOffscreen = () => new OffscreenCanvas(1, 1);
  const runtime = createStudioRuntime((data) => worker.message({ data }), vi.fn());
  worker.post.mockImplementation((input: PaintInputEnvelope) => {
    queueMicrotask(() => runtime.receive(input));
    return ok();
  });
  const message = vi.fn();
  const transport = openPaintTransport(mode, canvas, {
    size: { width: 1, height: 1 }, dpr: 1, tools: { version: 1, invalid: true } as never
  }, { message, error: vi.fn() })._unsafeUnwrap();
  try {
    await vi.waitFor(() => expect(message).toHaveBeenCalledExactlyOnceWith({
      type: 'error', message: 'Invalid Paint protocol message.', recoverable: false
    }));
    runtime.receive(encodePaintInput({ type: 'operation', operation: { id: 'history.undo' }, requestId: 'undo' }, transport.generation, 2));
    if (mode === 'worker') {
      expect(message).toHaveBeenLastCalledWith({
        type: 'error', message: 'The Paint connection must start with a supported init message.', recoverable: false
      });
    }
  } finally {
    transport.close();
    await runtime.terminate();
  }
});
