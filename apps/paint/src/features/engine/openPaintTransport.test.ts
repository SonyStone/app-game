// @vitest-environment jsdom
import { ok } from 'neverthrow';
import { afterEach, expect, it, vi } from 'vitest';
import { openPaintTransport } from './openPaintTransport';
import { encodePaintOutput } from '@app-game/paint-core/protocol';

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
