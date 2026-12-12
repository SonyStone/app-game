import { expect, it, vi } from 'vitest';
import { createReadbackQueue, readbackLayout } from './readbackQueue';

it('copies compact LOD masks without allocating full-tile staging ranges', () => {
  const layout = readbackLayout([256, 32, 32]);
  expect(layout).toEqual({
    items: [
      { offset: 0, bytesPerRow: 1024 },
      { offset: 262144, bytesPerRow: 256 },
      { offset: 270336, bytesPerRow: 256 }
    ],
    bytes: 278528
  });
  expect(layout.bytes).toBeLessThan(3 * 256 * 256 * 4 / 2);
});

it('keeps mixed readback rows aligned and rejects invalid sizes', () => {
  const layout = readbackLayout([128, 256, 16]);
  for (const item of layout.items) {
    expect(item.offset % 256).toBe(0);
    expect(item.bytesPerRow % 256).toBe(0);
  }
  for (const invalid of [0, -1, 257, 1.5, NaN]) expect(() => readbackLayout([invalid])).toThrow();
});

// Run with vitest run --execArgv=--expose-gc to check reachability without a heap-size threshold.
it.skipIf(!globalThis.gc)('releases completed pixels while keeping staging buffers reusable', async () => {
  vi.stubGlobal('GPUMapMode', { READ: 1 });
  vi.stubGlobal('GPUBufferUsage', { COPY_DST: 1, MAP_READ: 2 });
  const device = {
    queue: { submit() {} },
    createCommandEncoder: () => ({ copyTextureToBuffer() {}, finish() {} }),
    createBuffer: ({ size }: GPUBufferDescriptor) => ({
      size,
      async mapAsync() {},
      getMappedRange: () => new ArrayBuffer(size),
      unmap() {},
      destroy() {}
    })
  } as unknown as GPUDevice;
  const queue = createReadbackQueue(device, 1);
  try {
    const pixels = await capturePixels();
    queue.clear();
    // WeakRef keeps its target alive through the current job.
    await new Promise(resolve => setTimeout(resolve, 0));
    globalThis.gc!();
    expect(pixels.deref()).toBeUndefined();
    expect(queue.stats().buffers).toBe(1);
  } finally {
    queue.destroy();
    vi.unstubAllGlobals();
  }

  async function capturePixels() {
    const job = await queue.capture([{ texture: { format: 'rgba8unorm' } as GPUTexture, side: 32 }]);
    const result = await job.ready;
    if (!result.ok) {
      throw result.error;
    }

    return new WeakRef(result.value[0]!);
  }
});
