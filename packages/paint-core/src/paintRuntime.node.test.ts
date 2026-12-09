// @vitest-environment node
import { createBrushResources } from '@app-game/abr-paint/resources';
import type { RuntimeClock } from '@app-game/paint-core/paintRuntime';
import { expect, it, vi } from 'vitest';
import { createRendererDouble } from '../tests/fixtures/rendererDouble';
import { defineDocumentEdit } from './composition/documentEdit';
import { createMemoryStorage } from './composition/memoryStorage';
import { createDocument } from './document';
import type { PaintEvent } from './protocol';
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

it('boots the public kernel in Node and round-trips pixels, history edits and ordered receipts', async () => {
  for (const api of ['document', 'OffscreenCanvas', 'ImageData', 'indexedDB', 'createImageBitmap']) {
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
    }, { clock });
    runtime.send({
      type: 'init', storageName, canvas: {} as OffscreenCanvas, size: { width: 256, height: 256 },
      dpr: 1, debugBridge: true
    });
    await waitFor(() => expect(events).toContainEqual({ type: 'ready' }));
    return { runtime, document, renderer, events, close, closeStore };
  }
});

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
    waitFor: (check: () => void) => vi.waitFor(() => {
      now++;
      for (const [id, { at, run }] of timers) {
        if (at <= now) {
          timers.delete(id);
          run();
        }
      }
      check();
    })
  };
}
