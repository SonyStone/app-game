// @vitest-environment node
import { createBrushResources } from '@app-game/abr-paint/resources';
import type { RuntimeClock } from '@app-game/paint-core/paintRuntime';
import { expect, it, vi } from 'vitest';
import { createRendererDouble } from '../tests/fixtures/rendererDouble';
import { defaultBrush } from './brush';
import type { PaintModules } from './composition/contracts';
import { defineDocumentEdit } from './composition/documentEdit';
import { createMemoryStorage } from './composition/memoryStorage';
import { createDocument } from './document';
import type { EditMilestone, PaintEvent } from './protocol';
import { tileHash } from './tileHash';
import { TILE_BYTES } from './tilePixels';

vi.mock('solid-js', () => {
  throw new Error('The paint kernel must boot without Solid.');
});
vi.mock('@solidjs/web', () => {
  throw new Error('The paint kernel must boot without a JSX renderer.');
});
vi.mock('@solid-primitives/timer', () => {
  throw new Error('The paint kernel must use its own clock.');
});
vi.mock('typegpu', () => {
  throw new Error('The paint kernel must boot without TypeGPU.');
});

it('boots the public kernel in Node and round-trips pixels, history edits and ordered receipts', async () => {
  for (const api of ['window', 'document', 'OffscreenCanvas', 'ImageData', 'indexedDB', 'createImageBitmap']) {
    expect(globalThis).not.toHaveProperty(api);
  }
  expect(globalThis.navigator?.gpu).toBeUndefined();
  expect(globalThis.navigator?.locks).toBeUndefined();

  const { createPaintRuntime } = await import('@app-game/paint-core/paintRuntime');
  const { clock, timers, waitFor } = createVirtualClock();
  const memory = createMemoryStorage();
  const tile = new Uint8Array(TILE_BYTES);
  tile.set([255, 128, 0, 255]);
  const writeTile = defineDocumentEdit({
    id: 'seed-tile',
    parse: () => undefined,
    async run({ active }) {
      const layer = active!;
      return { changes: [{ layerId: layer.id, key: '0,0', before: layer.tiles.get('0,0'), after: tile }] };
    }
  });

  const source = await boot('source');
  const { runtime, document, events } = source;
  runtime.send({ type: 'layer', action: { type: 'add' } });
  runtime.send(writeTile.command(undefined, 'tile'));
  runtime.send({ type: 'undo' });
  runtime.send({ type: 'redo' });
  runtime.send({ type: 'download', requestId: 'export' });
  runtime.send({ type: 'dispose' });

  await waitFor(() => expect(source.close).toHaveBeenCalledOnce());
  expect(source.renderer.destroy).toHaveBeenCalledOnce();
  expect(source.closeStore).toHaveBeenCalledOnce();
  const receipts = events.flatMap((event) => event.type === 'receipt' ? [event.receipt] : []);
  expect(receipts).toMatchObject(['layer', 'edit', 'history', 'history'].map((kind, index) => ({
    kind, opId: index + 1, revision: index + 1, status: 'committed', documentHash: expect.any(String)
  })));
  expect(receipts[1]?.requestId).toBe('tile');
  expect(receipts[0]?.documentHash).toBe(receipts[2]?.documentHash);
  expect(receipts[1]?.documentHash).toBe(receipts[3]?.documentHash);
  expect(receipts[1]?.documentHash).not.toBe(receipts[2]?.documentHash);
  for (const receipt of receipts) {
    const stages = source.milestones.filter(({ opId }) => opId === receipt.opId);
    expect(stages.slice(0, 2).map(({ milestone }) => milestone)).toEqual(['accepted', 'committed']);
    expect(stages).toEqual(expect.arrayContaining([
      expect.objectContaining({ milestone: 'hashed', documentHash: receipt.documentHash }),
      expect.objectContaining({ milestone: 'durability-skipped', reason: 'memory', savedRevision: receipts.at(-1)!.revision }),
      expect.objectContaining({ milestone: 'presentation-skipped', reason: 'closed' })
    ]));
    expect(new Set(stages.map(({ generation }) => generation)).size).toBe(1);
  }
  expect(events.at(-1)).toEqual({ type: 'disposed' });
  const exported = events.find((event) => event.type === 'download' && event.requestId === 'export');
  if (exported?.type !== 'download') {
    throw new Error('The runtime did not export the drawing.');
  }
  expect(exported.name).toBe('drawing.paint');

  const reopened = await boot('reopened');
  reopened.runtime.send({ type: 'import', file: exported.blob, requestId: 'round-trip' });
  reopened.runtime.send({ type: 'debug-probe', probe: { kind: 'layer-tile-hashes' }, requestId: 'tiles' });
  reopened.runtime.send({ type: 'dispose' });
  reopened.runtime.terminate();
  reopened.runtime.terminate();

  await waitFor(() => expect(reopened.close).toHaveBeenCalledOnce());
  expect(reopened.events).toContainEqual({ type: 'imported', requestId: 'round-trip', result: { ok: true, value: undefined } });
  expect(reopened.events).toContainEqual({
    type: 'debug-probed', requestId: 'tiles', result: {
      ok: true, value: { kind: 'layer-tile-hashes', hashes: {
        [document.nodes[0]!.id]: {},
        [document.nodes[1]!.id]: { '0,0': tileHash(tile) }
      } }
    }
  });
  const imported = reopened.events.find((event) => event.type === 'receipt');
  expect(imported).toMatchObject({ receipt: { kind: 'import', documentHash: receipts[3]?.documentHash } });
  expect(reopened.renderer.destroy).toHaveBeenCalledOnce();
  expect(reopened.closeStore).toHaveBeenCalledOnce();
  expect(reopened.events.at(-1)).toEqual({ type: 'disposed' });
  expect([...events, ...reopened.events].filter((event) => event.type === 'error')).toEqual([]);
  expect(timers.size).toBe(0);

  async function boot(storageName: string) {
    const document = createDocument({ paged: true });
    const renderer = createRendererDouble();
    const store = await memory(storageName);
    const closeStore = vi.fn(store.close);
    const events: PaintEvent[] = [];
    const milestones: EditMilestone[] = [];
    const close = vi.fn();
    const runtime = createPaintRuntime((event) => events.push(event), close, {
      document: () => document,
      renderer: async () => renderer,
      storage: async () => ({ ...store, close: closeStore }),
      resources: createBrushResources,
      processors: {},
      engines: {},
      selectProcessor: () => 'none',
      selectEngine: () => 'none',
      features: [],
      edits: [writeTile]
    }, { clock, onMilestone: (event) => milestones.push(event) });
    runtime.send({
      type: 'init', storageName, canvas: {} as OffscreenCanvas, size: { width: 256, height: 256 },
      dpr: 1, debugBridge: true
    });
    await waitFor(() => expect(events).toContainEqual({ type: 'ready' }));
    return { runtime, document, renderer, events, milestones, close, closeStore };
  }
});

it('releases allocated brush resources if an observer throws during open', async () => {
  const { createPaintRuntime } = await import('@app-game/paint-core/paintRuntime');
  const resources = createBrushResources();
  const dispose = vi.spyOn(resources, 'dispose');
  const renderer = vi.fn(async () => createRendererDouble());
  const storage = vi.fn(createMemoryStorage());
  const failure = new Error('Observer did not open');
  expect(() => createPaintRuntime(() => {}, vi.fn(), nodeModules({
    renderer, storage, resources: () => resources,
    observers: [{ id: 'layer-thumbnails', open() { throw failure; } }]
  }))).toThrow(failure);
  expect(dispose).toHaveBeenCalledOnce();
  expect(storage).not.toHaveBeenCalled();
  expect(renderer).not.toHaveBeenCalled();
});

it('drives stroke idle with the runtime clock and rolls back on standalone termination', async () => {
  const { createPaintRuntime } = await import('@app-game/paint-core/paintRuntime');
  const { clock, timers, advance, waitFor } = createVirtualClock();
  const events: PaintEvent[] = [];
  const stages: EditMilestone[] = [];
  const close = vi.fn();
  const renderer = createRendererDouble();
  const memory = await createMemoryStorage()('terminate');
  const closeStore = vi.fn(memory.close);
  const cancel = vi.fn();
  const idle = vi.fn(async (_elapsed: number) => true);
  const runtime = createPaintRuntime((event) => events.push(event), close, nodeModules({
    renderer: async () => renderer,
    storage: async () => ({ ...memory, close: closeStore }),
    engines: {
      node: () => ({ add: async () => {}, preview() {}, finish: async () => [], cancel, idle })
    },
    processors: { node: () => ({ add: (samples) => [...samples], preview: () => [], finish: () => [] }) }
  }), { clock, onMilestone: (stage) => stages.push(stage) });
  runtime.send({ type: 'init', canvas: {} as OffscreenCanvas, size: { width: 64, height: 64 }, dpr: 1 });
  await waitFor(() => expect(events).toContainEqual({ type: 'ready' }));
  runtime.send({ type: 'begin', brush: defaultBrush(), samples: [{ x: 1, y: 1, pressure: 1, time: 1 }] });
  await waitFor(() => expect(renderer.render).toHaveBeenCalledTimes(2));
  expect(idle).not.toHaveBeenCalled();
  advance(16);
  await waitFor(() => expect(idle).toHaveBeenCalledOnce());
  expect(idle.mock.calls[0]![0]).toBeGreaterThanOrEqual(16);

  runtime.terminate();
  await waitFor(() => expect(closeStore).toHaveBeenCalledOnce());
  expect(renderer.destroy).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  expect(stages).toMatchObject([
    { opId: 1, milestone: 'accepted', preview: true },
    { opId: 1, milestone: 'rolled-back', reason: 'terminate' }
  ]);
  expect(timers.size).toBe(0);
});

function nodeModules(options: Partial<PaintModules>): PaintModules {
  return {
    document: createDocument,
    resources: createBrushResources,
    renderer: async () => createRendererDouble(),
    storage: createMemoryStorage(),
    engines: {},
    processors: {},
    selectEngine: () => 'node',
    selectProcessor: () => 'node',
    features: [],
    edits: [],
    ...options
  };
}

/** Advances runtime callbacks while Node's compression and timer APIs keep running in real time. */
function createVirtualClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock = {
    now: () => now,
    setTimeout(run, delay) {
      const id = ++nextId;
      timers.set(id, { at: now + delay, run });
      return id;
    },
    clearTimeout(id) {
      if (typeof id === 'number') {
        timers.delete(id);
      }
    }
  } satisfies RuntimeClock;
  return {
    clock,
    timers,
    advance,
    waitFor: (check: () => void) => vi.waitFor(() => {
      advance(1);
      check();
    })
  };

  function advance(ms: number) {
    now += ms;
    for (const [id, { at, run }] of timers) {
      if (at <= now) {
        timers.delete(id);
        run();
      }
    }
  }
}
