// @vitest-environment node
import { createBrushResources } from '@app-game/abr-paint/resources';
import { expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { untilMicrotasks } from '../../tests/fixtures/studioRuntime';
import { defaultBrush } from '../brush';
import type { PaintModules, PaintRenderer } from '../composition/contracts';
import { defineDocumentEdit } from '../composition/documentEdit';
import { createMemoryStorage } from '../composition/memoryStorage';
import { roundBrush } from '../composition/roundBrushEngine';
import { createDocument } from '../document';
import { createIntentClock } from '../intentLog/clock';
import { documentOperations } from '../operations/documentOperations';
import { encodePaintInput, type PaintConnectionCommand, type PaintConnectionEvent, type PaintEvent } from '../protocol';
import { createRawProcessor } from '../strokeProcessors';
import { TILE_BYTES } from '../tilePixels';
import { createPaintKernel } from './paintKernel';
import { createPaintRuntime } from './assemble';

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

it('pins stroke pixels once before the commit milestone and overview, then publishes after the overview', async () => {
  const time = createIntentClock();
  const overview = fence();
  const order: string[] = [];
  let ready = false;
  let layerId = '';
  const kernel = createPaintKernel((event) => {
    ready ||= event.type === 'ready';
    if (event.type === 'state') {
      layerId = event.document.activeId;
      if (event.document.canUndo) {
        order.push('state');
      }
    }
  }, () => {}, modules({
    document(options) {
      const document = createDocument(options);
      const persist = document.persist;
      document.persist = (capture) => {
        if (ready) {
          order.push('capture');
        }
        persist(capture);
      };
      return document;
    },
    renderer: async () => createRendererDouble({
      finish: async () => [{ layerId, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }],
      async prepareOverview() {
        if (ready) {
          order.push('overview');
          await overview.promise;
        }
      }
    })
  }), {
    clock: time.clock,
    onMilestone({ milestone }) {
      if (milestone === 'committed') {
        order.push(milestone);
      }
    }
  });

  try {
    kernel.send(init);
    await untilMicrotasks(() => ready, () => order.join(', '));
    kernel.send({ type: 'begin', brush: defaultBrush(), samples: [{ x: 8, y: 8, pressure: 1, time: 1 }] });
    kernel.send({ type: 'end' });
    await untilMicrotasks(() => order.includes('overview'), () => order.join(', '));
    expect(order).toEqual(['capture', 'committed', 'overview']);

    overview.resolve();
    await untilMicrotasks(() => order.includes('state'), () => order.join(', '));
    expect(order).toEqual(['capture', 'committed', 'overview', 'state']);
  } finally {
    overview.resolve();
    await kernel.terminate();
  }
});

it('keeps frame clock and event order when telemetry, pixel view and blending change', async () => {
  const time = createIntentClock();
  const order: string[] = [];
  let ready = false;
  const kernel = createPaintKernel((event) => {
    if (ready) {
      order.push(event.type);
    }
    ready ||= event.type === 'ready';
  }, () => {}, modules({
    renderer: async () => createRendererDouble({
      setPassTiming() { order.push('timing'); },
      setPixelView() { order.push('pixel-view'); },
      setLinearBlending() { order.push('blending'); },
      async render() { order.push('render'); }
    })
  }), {
    clock: {
      ...time.clock,
      setTimeout(run, delay) {
        if (ready && delay === 0) {
          order.push('arm');
        }
        return time.clock.setTimeout(run, delay);
      }
    }
  });
  const after = (event: string) => untilMicrotasks(() => order.includes(event), () => order.join(', '));
  const drainFrame = async () => {
    await time.advanceTo(0);
    kernel.send({ type: 'checkpoint' });
    await after('checkpointed');
    expect(order).toContain('render');
    order.length = 0;
  };

  try {
    kernel.send(init);
    await untilMicrotasks(() => ready, () => order.join(', '));
    await drainFrame();
    kernel.send({ type: 'telemetry', enabled: true });
    await after('telemetry');
    expect(order).toEqual(['timing', 'arm', 'telemetry']);
    await drainFrame();
    kernel.send({ type: 'telemetry', enabled: false });
    order.length = 0;

    kernel.send({ type: 'pixel-view', smooth: false, grid: true });
    await after('arm');
    expect(order).toEqual(['pixel-view', 'arm']);
    await drainFrame();

    kernel.send({ type: 'operation', requestId: 'blend', operation: { id: documentOperations.blending.id, params: { linear: false } } });
    await after('operated');
    expect(order).toEqual(['receipt', 'blending', 'arm', 'state', 'operated']);
    await drainFrame();
  } finally {
    await kernel.terminate();
  }
});

it('records owned sample packets across a blocked capture fence and adopts the decoded batch', async () => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const baseline = fence();
  let sealing = false;
  const events: PaintConnectionEvent[] = [];
  const runtime = createPaintRuntime({ postEnvelope: ({ payload }) => events.push(payload) }, () => {}, modules({
    renderer: async () => createRendererDouble({
      async snapshotTools() {
        sealing = true;
        await baseline.promise;
        return { version: 1 as const };
      }
    })
  }));
  let seq = 0;
  const send = (command: PaintConnectionCommand) => runtime.receive(encodePaintInput(command, 19, ++seq));
  const point = (time: number) => ({ x: time, y: 8, pressure: 0.5, time });
  type Samples = Extract<PaintConnectionCommand, { type: 'samples' }>;
  const sendOwned = (command: Samples) => runtime.receiveTransportSamples({ generation: 19, seq: ++seq }, () => command);
  const first: Samples = { type: 'samples', samples: [point(2)], predicted: [point(8)] };
  const clear: Samples = { type: 'samples', samples: [point(3)], predicted: [] };
  const last: Samples = { type: 'samples', samples: [point(4)] };
  const caller: Samples = { type: 'samples', samples: [point(6)] };
  const next: Samples = { type: 'samples', samples: [point(7)] };

  try {
    send({ ...init, canvas: new OffscreenCanvas(32, 32), debugBridge: true });
    send({ type: 'debug-probe', probe: { kind: 'start-intents' }, requestId: 'start' });
    await untilMicrotasks(() => sealing, () => events.map(({ type }) => type).join(', '));
    send({ type: 'begin', brush: defaultBrush(), samples: [point(1)] });
    sendOwned(first);
    send(clear);
    send(last);
    send({ type: 'end' });
    send({ type: 'begin', brush: defaultBrush(), samples: [point(5)] });
    send(caller);
    sendOwned(next);
    send({ type: 'end' });
    send({ type: 'debug-probe', probe: { kind: 'export-intents' }, requestId: 'export' });
    expect(first.samples).toEqual([point(2)]);
    expect(events.some((event) => event.type === 'debug-probed')).toBe(false);

    baseline.resolve();
    const tape = await vi.waitFor(() => {
      const exported = events.find((event) => event.type === 'debug-probed' && event.requestId === 'export');
      if (!exported || exported.type !== 'debug-probed' || !exported.result.ok || exported.result.value.kind !== 'export-intents') {
        throw new Error('Expected the captured tape.');
      }
      return exported.result.value.tape;
    });
    const inputs = tape.body.flatMap((entry) => entry.kind === 'input' ? [entry.message] : []);
    expect(inputs).toEqual([
      expect.objectContaining({ type: 'begin' }),
      { type: 'samples', samples: [point(2)], predicted: [point(8)] }, clear, last, { type: 'end' },
      expect.objectContaining({ type: 'begin' }), caller, next, { type: 'end' }
    ]);
    expect(first.samples).toEqual([point(2), point(3), point(4)]);
    expect(first.predicted).toEqual([]);
    expect(caller.samples).toEqual([point(6)]);
  } finally {
    baseline.resolve();
    await runtime.terminate();
    vi.unstubAllGlobals();
  }
});

it('checks shared sample headers before decoding and traces rejected ranges', async () => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const events: PaintConnectionEvent[] = [];
  const runtime = createPaintKernel(
    { postEnvelope: ({ payload }) => events.push(payload) }, () => {}, modules({}), {}, { traceIngress: () => true }
  );
  const decode = vi.fn(() => ({ type: 'samples' as const, samples: [{ x: 1, y: 2, pressure: 1, time: 1 }] }));
  try {
    expect(() => runtime.receiveTransportSamples({ generation: 19, seq: 1 }, decode)).toThrow('before init');
    expect(runtime.receive(encodePaintInput({ ...init, canvas: new OffscreenCanvas(32, 32) }, 19, 1))).toBe(true);
    expect(() => runtime.receiveTransportSamples({ generation: 18, seq: 2 }, decode)).toThrow('different connection generation');
    runtime.receiveTransportSamples({ generation: 19, seq: 1 }, decode);
    expect(decode).not.toHaveBeenCalled();
    expect(events.filter(({ type }) => type === 'ingress-warning')).toEqual([
      { type: 'ingress-warning', generation: 18, seq: 2, reason: 'wrong-generation' },
      { type: 'ingress-warning', generation: 19, seq: 1, reason: 'out-of-order' }
    ]);

    expect(() => runtime.receiveTransportSamples({ generation: 19, seq: 2 }, () => undefined)).toThrow('shared buffer');
    runtime.receiveTransportSamples({ generation: 19, seq: 2 }, decode);
    expect(decode).toHaveBeenCalledOnce();
  } finally {
    await runtime.terminate();
    vi.unstubAllGlobals();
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
