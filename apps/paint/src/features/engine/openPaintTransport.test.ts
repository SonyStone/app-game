// @vitest-environment jsdom
import { ok } from 'neverthrow';
import { afterEach, expect, it, vi } from 'vitest';
import { openPaintTransport } from './openPaintTransport';

const worker = vi.hoisted(() => ({ close: vi.fn(), post: vi.fn() }));
vi.mock('@app-game/solid-gpu/worker/openWorker', () => ({ openWorker: () => ok(worker) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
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
