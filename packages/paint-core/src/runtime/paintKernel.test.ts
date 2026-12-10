// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { kernelRuntime } from '../../tests/fixtures/kernelRuntime';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { untilMicrotasks } from '../../tests/fixtures/studioRuntime';
import { defaultBrush } from '../brush';
import { createMemoryStorage } from '../composition/memoryStorage';
import { createIntentClock } from '../intentLog/clock';
import type { PaintEvent } from '../protocol';
import { TILE_BYTES } from '../tilePixels';

it('applies immediate controls during input backpressure and starts a due save after commit and rendering', async () => {
  const time = createIntentClock();
  const order: string[] = [];
  const events: PaintEvent[] = [];
  const contactFence = pendingFence();
  const redrawFence = pendingFence();
  const memory = await createMemoryStorage()('test');
  const write = vi.fn(async (...args: Parameters<typeof memory.save>) => {
    order.push('save');
    await memory.save(...args);
  });
  const renderer = createRendererDouble();
  const observe = vi.fn();
  const { kernel, runtime } = kernelRuntime((event) => {
    events.push(event);
    if (event.type === 'receipt' && event.receipt.status === 'committed') {
      order.push('commit');
    }
  }, { clock: time.clock }, {
    renderer: async () => renderer,
    storage: async () => ({ ...memory, save: write }),
    observers: [{
      id: 'layer-thumbnails',
      open({ document }) {
        return {
          changed() {
            order.push('observe');
            observe(document.layers[0]!.tiles.get('0,0'));
          },
          receive() {}, dispose() {}
        };
      }
    }]
  });
  const until = (condition: () => boolean) => untilMicrotasks(condition, () => `Runtime events: ${JSON.stringify(events)}`);
  const sample = (x: number) => ({ x, y: 8, pressure: 1, time: x });

  try {
    kernel.send({ type: 'init', canvas: {} as OffscreenCanvas, size: { width: 32, height: 32 }, dpr: 1 });
    await until(() => events.some(({ type }) => type === 'ready'));
    order.length = 0;
    write.mockClear();
    renderer.submitted.mockClear();
    renderer.submitted.mockImplementationOnce(() => contactFence.promise)
      .mockResolvedValueOnce(undefined).mockImplementationOnce(() => redrawFence.promise);
    renderer.finish.mockResolvedValueOnce([{
      layerId: runtime.document.activeId, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255)
    }]);

    kernel.send({ type: 'begin', brush: defaultBrush(), samples: [sample(8)] });
    await until(() => renderer.submitted.mock.calls.length === 1);
    kernel.send({ type: 'samples', samples: [sample(10)] });
    kernel.send({ type: 'samples', samples: [sample(12)] });
    expect(runtime.admission.pendingSamples?.samples).toEqual([sample(10), sample(12)]);
    kernel.send({ type: 'end' });
    await until(() => renderer.submitted.mock.calls.length === 2);

    kernel.send({ type: 'mask-overlay', enabled: true });
    expect(events.at(-1)).toMatchObject({ type: 'state', maskOverlay: true });
    expect(renderer.finish).not.toHaveBeenCalled();
    expect(order).toEqual([]);

    contactFence.resolve();
    await until(() => observe.mock.calls.length === 1);
    expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageId: expect.any(String) }));
    expect(order).toEqual(['commit', 'observe']);

    await time.advanceTo(299_999);
    await until(() => renderer.submitted.mock.calls.length === 3);
    expect(write).not.toHaveBeenCalled();
    await time.advanceTo(300_000);
    expect(write).not.toHaveBeenCalled();
    redrawFence.resolve();
    await until(() => runtime.save.saved);
    expect(order).toEqual(['commit', 'observe', 'save']);
    expect(write).toHaveBeenCalledOnce();
  } finally {
    contactFence.resolve();
    redrawFence.resolve();
    await kernel.terminate();
  }
});

function pendingFence() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
