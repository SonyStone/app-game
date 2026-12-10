// @vitest-environment node
import { createBrushResources } from '@app-game/abr-paint/resources';
import { expect, it } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { untilMicrotasks } from '../../tests/fixtures/studioRuntime';
import { defaultBrush } from '../brush';
import type { PaintModules, PaintRenderer } from '../composition/contracts';
import { defineDocumentEdit } from '../composition/documentEdit';
import { createMemoryStorage } from '../composition/memoryStorage';
import { roundBrush } from '../composition/roundBrushEngine';
import { createDocument } from '../document';
import { createIntentClock } from '../intentLog/clock';
import type { PaintEvent } from '../protocol';
import { createRawProcessor } from '../strokeProcessors';
import { TILE_BYTES } from '../tilePixels';
import { createPaintKernel } from './paintKernel';

it('posts commit state and the operation reply before presentation and durability', async () => {
  const clock = createIntentClock();
  const order: string[] = [];
  const frame = fence();
  const write = fence();
  let ready = false;
  const store = await createMemoryStorage()('ordering');
  const { send, terminate } = createPaintKernel((event) => {
    if (event.type === 'ready') {
      ready = true;
    } else if (ready) {
      order.push(event.type === 'state' ? event.saveState : event.type);
    }
  }, () => {}, modules({
    async renderer(_canvas, _lost, options) {
      return createRendererDouble({
        async render(...[, , , , , target]: Parameters<PaintRenderer['render']>) {
          if (ready) {
            order.push('submit');
            options?.onPresent?.(target!);
          }
        },
        submitted: () => ready ? frame.promise : Promise.resolve()
      });
    },
    async storage() {
      return {
        ...store, durability: 'persistent' as const,
        async save(...args) {
          if (ready) {
            order.push('write');
            await write.promise;
          }
          await store.save(...args);
        }
      };
    },
    observers: [{ id: 'layer-thumbnails', open: () => ({
      changed: () => { order.push('observe'); }, receive() {}, dispose() {}
    }) }]
  }), { clock: clock.clock, onMilestone: ({ milestone }) => { order.push(milestone); } });
  const until = (event: string) => untilMicrotasks(() => order.includes(event), () => order.join(', '));

  try {
    send(init);
    await untilMicrotasks(() => ready, () => order.join(', '));
    send({ type: 'operation', requestId: 'add', operation: { id: 'layer.action', params: { type: 'add' } } });
    await until('operated');
    expect(order).toEqual(['accepted', 'committed', 'receipt', 'unsaved', 'observe', 'operated']);

    await clock.advanceTo(300_000);
    await untilMicrotasks(() => order.length >= 8, () => order.join(', '));
    expect(order.slice(6)).toEqual(['submit', 'unsaved']);

    frame.resolve();
    await until('write');
    expect(order.slice(8)).toEqual(['presented', 'saving', 'write']);

    write.resolve();
    await until('saved');
    expect(order.slice(11)).toEqual(['durable', 'saved']);
  } finally {
    frame.resolve();
    write.resolve();
    await terminate();
  }
});

it('accepts the preview before its reply and fences the floating frame before commit', async () => {
  const time = createIntentClock();
  const order: string[] = [];
  const frame = fence();
  const enriched = fence();
  let ready = false;
  const edit = defineDocumentEdit({
    id: 'floating', parse: (command) => command,
    async run({ active, floating }, command) {
      if (command === 'show') {
        floating.show({ layerId: active!.id, bounds: { left: 0, top: 0, right: 1, bottom: 1 },
          pixels: new Uint8Array(4), matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], interpolation: 'pixels' });
        return { changes: [] };
      }

      await floating.clear();
      return { changes: [{ layerId: active!.id, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }] };
    }
  });
  const kernel = createPaintKernel((event) => {
    if (event.type === 'ready') {
      ready = true;
    } else if (ready) {
      order.push(event.type === 'edited' ? event.requestId : event.type);
    }
  }, () => {}, modules({
    edits: [edit],
    renderer: async () => createRendererDouble({
      async render() {
        if (ready) {
          order.push('preview-frame');
        }
      },
      submitted: () => ready ? frame.promise : Promise.resolve(),
      restore() { order.push('restore'); },
      holdPresented() { order.push('hold'); }
    })
  }), {
    clock: time.clock,
    onMilestone: ({ milestone }) => { order.push(milestone); }
  }, {
    prepareReceipt: (receipt) => enriched.promise.then(() => ({ ...receipt, documentHash: 'hash' }))
  });
  const until = (event: string) => untilMicrotasks(() => order.includes(event), () => order.join(', '));

  try {
    kernel.send(init);
    await untilMicrotasks(() => ready, () => order.join(', '));
    kernel.send(edit.command('show', 'preview'));
    await until('preview');
    expect(order).toEqual(['accepted', 'preview']);

    kernel.send(edit.command('apply', 'apply'));
    await until('state');
    expect(order.slice(2)).toEqual(['preview-frame', 'state']);

    frame.resolve();
    await until('apply');
    expect(order.slice(4)).toEqual(['committed', 'state', 'restore', 'hold', 'apply']);

    enriched.resolve();
    await until('receipt');
    expect(order.slice(9)).toEqual(['hashed', 'receipt']);
  } finally {
    frame.resolve();
    enriched.resolve();
    await kernel.terminate();
  }
});

it('presents whole-dab and sample-chunk progress before consuming the rest of a packet', async () => {
  const time = createIntentClock();
  const order: string[] = [];
  let now = 0;
  let ready = false;
  let painted = false;
  const kernel = createPaintKernel((event: PaintEvent) => {
    ready ||= event.type === 'ready';
  }, () => {}, modules({
    async renderer(_canvas, _lost, options) {
      return createRendererDouble({
        async paint(dabs: Parameters<PaintRenderer['paint']>[0]) {
          if (!dabs.length) {
            return;
          }
          if (!painted) {
            order.push('whole-dab');
            now += 20;
            await options?.onPaintProgress?.();
            order.push('remaining-dabs');
            now += 20;
            painted = true;
          } else {
            order.push('remaining-sample');
          }
        },
        async render() {
          if (ready) {
            order.push('frame');
          }
        }
      });
    }
  }), { clock: { ...time.clock, now: () => now } });

  try {
    kernel.send(init);
    await untilMicrotasks(() => ready, () => order.join(', '));
    const samples = Array.from({ length: 17 }, (_, n) => ({ x: n * 32, y: 8, pressure: 1, time: n }));
    kernel.send({ type: 'begin', brush: defaultBrush(), samples });
    await untilMicrotasks(() => order.length >= 6, () => order.join(', '));
    expect(order).toEqual(['whole-dab', 'frame', 'remaining-dabs', 'frame', 'remaining-sample', 'frame']);
  } finally {
    await kernel.terminate();
  }
});

const init = { type: 'init', canvas: {} as OffscreenCanvas, size: { width: 32, height: 32 }, dpr: 1 } as const;

/** Uses the kernel's transport and injects only the renderer and storage exercised by each test. */
function modules(overrides: Partial<PaintModules>): PaintModules {
  return {
    document: createDocument, storage: createMemoryStorage(), resources: createBrushResources,
    renderer: async () => createRendererDouble(), features: [], edits: [],
    engines: { round: roundBrush.engine }, processors: { none: createRawProcessor },
    selectEngine: () => 'round', selectProcessor: () => 'none', ...overrides
  };
}

function fence() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
