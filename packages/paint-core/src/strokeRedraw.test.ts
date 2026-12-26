// @vitest-environment jsdom
import { createBrushResources } from '@app-game/abr-paint/resources';
import { afterEach, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../tests/fixtures/rendererDouble';
import { defaultBrush, type Brush, type Sample } from './brush';
import type { BrushEngine } from './composition/contracts';
import { createMemoryStorage } from './composition/memoryStorage';
import { createDocument } from './document';
import { createOperationCommand, type DocumentOperation, type OperationSettlement } from './operations/documentOperations';
import { createPaintRuntime } from './paintRuntime';
import type { PaintEvent } from './protocol';
import { createRawProcessor } from './strokeProcessors';
import { TILE_BYTES, unpackTile } from './tilePixels';

const cleanup: (() => void)[] = [];
afterEach(async () => {
  cleanup.splice(0).forEach((dispose) => dispose());
  await new Promise((resolve) => setTimeout(resolve, 10));
});

it('draws the latest stroke again with other settings as the same undo step, and as it was at first', async () => {
  const { stroke, operate, ink, engine } = await mount();
  await stroke({ size: 10 });
  await stroke({ size: 20 }, [1, 2, 3]);
  const drawn = (await ink())!;

  expect(await operate({ id: 'stroke.redraw', params: { brush: brush({ size: 40 }) } })).toEqual({ status: 'committed' });
  expect(await ink()).toEqual([40, 3, drawn[2]]);
  expect(await operate({ id: 'stroke.redraw', params: { brush: brush({ size: 50 }) } })).toEqual({ status: 'committed' });
  expect(await ink()).toEqual([50, 3, drawn[2]]);
  // The seed, view and pen movement are the stroke's own.
  const [first, again] = [engine.mock.calls[1]![0], engine.mock.calls[2]![0]];
  expect([again.seed, again.view, again.lod]).toEqual([first.seed, first.view, first.lod]);

  expect(await operate({ id: 'stroke.redraw', params: {} })).toEqual({ status: 'committed' });
  expect(await ink()).toEqual(drawn);
  await operate({ id: 'history.undo' });
  expect((await ink())![0]).toBe(10);
  await operate({ id: 'history.undo' });
  expect(await ink()).toBeUndefined();
});

it('keeps following a stroke that some settings leave without paint', async () => {
  const { stroke, operate, ink } = await mount();
  await stroke({ size: 20 });
  await operate({ id: 'stroke.redraw', params: { brush: brush({ size: 20, opacity: 0 }) } });
  expect(await ink()).toBeUndefined();
  await operate({ id: 'stroke.redraw', params: { brush: brush({ size: 30 }) } });
  expect((await ink())![0]).toBe(30);
});

it('refuses once another change or layer came after the stroke, and brings the stroke back when drawing fails', async () => {
  const { stroke, operate, ink } = await mount();
  const redraw = { id: 'stroke.redraw', params: { brush: brush({ size: 40 }) } } as const;
  expect(await operate(redraw)).toMatchObject({ status: 'refused' });

  await stroke({ size: 20 });
  expect(await operate({ id: 'stroke.redraw', params: { brush: brush({ size: 13 }) } })).toMatchObject({ status: 'rolled-back' });
  expect((await ink())![0]).toBe(20);
  expect(await operate(redraw)).toEqual({ status: 'committed' });

  await operate({ id: 'layer.action', params: { type: 'add' } });
  expect(await operate(redraw)).toMatchObject({ status: 'refused' });
  await operate({ id: 'history.undo' });
  // The stroke is the latest change again.
  expect(await operate({ id: 'stroke.redraw', params: { brush: brush({ size: 60 }) } })).toEqual({ status: 'committed' });
  expect((await ink())![0]).toBe(60);
  await operate({ id: 'history.undo' });
  expect(await operate(redraw)).toMatchObject({ status: 'refused' });
});

function brush(patch: Partial<Brush>): Brush {
  return { ...defaultBrush(), ...patch };
}

/** A runtime whose engine paints one tile holding the brush's size, its sample count and a byte of the seed. */
async function mount() {
  const paint = createDocument({ paged: true });
  const store = await createMemoryStorage()('drawing');
  const events: PaintEvent[] = [];
  const engine = vi.fn<BrushEngine>(({ brush, layer, seed }) => {
    let count = 0;
    return {
      add: async (samples) => {
        count += samples.length;
        if (brush.size === 13) {
          throw new Error('This brush cannot draw.');
        }
      },
      preview: () => {},
      finish: async () => {
        const after = new Uint8Array(TILE_BYTES);
        after.set([brush.size, count, seed! & 255, 255]);
        return brush.opacity === 0 ? [] : [{ layerId: layer.id, key: '0,0', before: layer.tiles.get('0,0'), after }];
      },
      cancel: () => {}
    };
  });
  const runtime = createPaintRuntime((event) => events.push(event), () => {}, {
    document: () => paint,
    storage: async () => store,
    renderer: async () => createRendererDouble(),
    processors: { none: createRawProcessor },
    selectProcessor: () => 'none',
    engines: { test: engine },
    selectEngine: () => 'test',
    resources: () => createBrushResources({ maxBytes: 8 }),
    features: [],
    edits: []
  });
  cleanup.push(runtime.terminate);
  runtime.send({ type: 'init', canvas: document.createElement('canvas'), size: { width: 256, height: 256 }, dpr: 1 });
  await vi.waitFor(() => expect(events).toContainEqual({ type: 'ready' }));

  return {
    engine,
    /** The first bytes of the tile strokes paint, on the bottom layer. */
    async ink() {
      const tile = paint.layers[0]!.tiles.get('0,0');
      const pixels = tile && unpackTile(tile instanceof Uint8Array ? tile : await store.read(tile));
      return pixels && [...pixels.subarray(0, 3)];
    },
    async stroke(patch: Partial<Brush>, xs = [0]) {
      const strokes = () => events.filter((event) => event.type === 'receipt' && event.receipt.kind === 'stroke').length;
      const before = strokes();
      const [first, ...rest] = xs.map((x): Sample => ({ x, y: 0, pressure: 0.5, time: x }));
      runtime.send({ type: 'begin', brush: brush(patch), samples: [first!] });
      runtime.send({ type: 'samples', samples: rest });
      runtime.send({ type: 'end' });
      await vi.waitFor(() => expect(strokes()).toBe(before + 1));
    },
    async operate(operation: DocumentOperation): Promise<OperationSettlement> {
      const command = createOperationCommand(operation);
      runtime.send(command);
      const reply = () => events.find((event) => event.type === 'operated' && event.requestId === command.requestId);
      await vi.waitFor(() => expect(reply()).toBeDefined());
      return (reply() as Extract<PaintEvent, { type: 'operated' }>).result.value;
    }
  };
}
