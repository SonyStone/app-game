// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createStripDevice } from './TestStrip';

it('retries rejected acquisition and invalidates every borrower on loss', async () => {
  let lose!: (value: { reason: string }) => void;
  const device = { lost: new Promise((resolve) => {
    lose = resolve;
  }), destroy: vi.fn() };
  const requestDevice = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(device);
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ requestDevice }) } });
  let dispose!: () => void;
  try {
    const shared = createRoot((stop) => {
      dispose = stop;
      return createStripDevice();
    });
    await expect(shared.open()).rejects.toThrow('busy');
    expect(await shared.open()).toBe(device);
    const generation = shared.generation();
    lose({ reason: 'unknown' });
    await device.lost;
    flush();
    expect(shared.generation()).toBeGreaterThan(generation);
    await shared.open();
    expect(requestDevice).toHaveBeenCalledTimes(3);
  } finally {
    dispose();
    vi.unstubAllGlobals();
  }
});
