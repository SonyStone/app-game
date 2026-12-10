// @vitest-environment jsdom
import { createRoot } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import type { PaintEngine } from '../engine';
import { describePaintProperties, type PaintPropertyFilter } from '../properties';
import { installPaintDebug, renderGraphArmMs, type PaintDebugApi } from './paintDebug';
import { createPaintTrace } from './paintTrace';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('rejects malformed property filters before forwarding them to the registry', () => {
  const describe = vi.fn(() => []);
  const { api, dispose } = install({ describe, get: vi.fn(), prepareWireWrite: vi.fn() });
  try {
    for (const filter of [null, [], 'brush.size', { keys: 'brush.size' }, { keys: ['brush.size', 1] }, { layerId: 1 },
      { keys: [''] }, { layerId: '' }, { layerid: 'layer-1' }, { keys: ['brush.size'], extra: true }]) {
      expect(() => Reflect.apply(api.listProperties, api, [filter])).toThrow(ZodError);
    }

    expect(describe).not.toHaveBeenCalled();
    expect(api.listProperties()).toEqual([]);
    expect(describe).toHaveBeenLastCalledWith(undefined);
    const filter = { keys: ['layer[layer-1].opacity'], layerId: 'layer-1' };
    expect(api.listProperties(filter)).toEqual([]);
    expect(describe).toHaveBeenLastCalledWith(filter);
  } finally {
    dispose();
  }
});

it('includes device properties when they are requested by key', () => {
  const facts = describePaintProperties().filter(({ key }) => key === 'brush.size' || key === 'pen.pressureCurve');
  const describe = ({ keys }: PaintPropertyFilter = {}) => keys ? facts.filter(({ key }) => keys.includes(key)) : facts;
  const { api, dispose } = install({ describe, get: vi.fn(), prepareWireWrite: vi.fn() });
  try {
    expect(api.listProperties().map(({ key }) => key)).toEqual(['brush.size']);
    expect(api.listProperties({ keys: ['pen.pressureCurve'] })).toMatchObject([
      { key: 'pen.pressureCurve', writeOperator: 'pen.saveCurve', persistence: 'device' }
    ]);
  } finally {
    dispose();
  }
});

it('holds telemetry for a render graph read only while graphs are armed, and renewal extends it', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 0));
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => clearTimeout(handle));
  const { api, subscribers, armed, dispose } = install();

  expect(subscribers()).toBe(0);
  await readGraph(api);
  expect(subscribers()).toBe(1);
  expect(armed).toEqual([true]);

  await vi.advanceTimersByTimeAsync(renderGraphArmMs - 1_000);
  await readGraph(api);
  expect(subscribers()).toBe(1);

  await vi.advanceTimersByTimeAsync(renderGraphArmMs - 1_000);
  expect(subscribers()).toBe(1);
  expect(armed).toEqual([true, true]);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(subscribers()).toBe(0);
  expect(armed).toEqual([true, true, false]);

  await readGraph(api);
  expect(subscribers()).toBe(1);
  dispose();
  expect(subscribers()).toBe(0);
});

it('keeps a getTelemetry subscription when render graph arming expires', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 0));
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => clearTimeout(handle));
  const { api, subscribers, dispose } = install();

  api.getTelemetry();
  await readGraph(api);
  expect(subscribers()).toBe(2);
  await vi.advanceTimersByTimeAsync(renderGraphArmMs);
  expect(subscribers()).toBe(1);
  dispose();
  expect(subscribers()).toBe(0);
});

async function readGraph(api: PaintDebugApi) {
  const read = api.getRenderGraph();
  await vi.advanceTimersByTimeAsync(50);
  await read;
}

function install(properties?: Parameters<typeof installPaintDebug>[1]['properties']) {
  let active = 0;
  const armed: boolean[] = [];
  const engine = {
    debug: {
      pendingRequests: () => 0,
      probe: async () => ({ isErr: () => false, value: { kind: 'settle', drawing: false, pendingSaves: 0 } }),
      armRenderGraph: (value: boolean) => void armed.push(value),
      receipts: () => [],
      clearReceipts() {}
    },
    subscribeTelemetry() {
      active++;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          active--;
        }
      };
    },
    canEdit: () => true,
    isDrawing: () => false,
    session: () => 1,
    ready: () => true,
    switching: () => false,
    state: () => ({ revision: 0, nodes: [], activeId: '', activeTarget: { type: 'layer' }, canUndo: false, canRedo: false }),
    saveState: () => 'saved',
    mode: () => 'main'
  };

  const trace = createPaintTrace(10);
  const { api, dispose } = createRoot((dispose) => {
    installPaintDebug(trace, {
      engine: engine as unknown as PaintEngine,
      properties,
      canvas: () => undefined,
      camera: () => ({ x: 0, y: 0, zoom: 1, rotation: 0 }) as never,
      size: () => ({ width: 1, height: 1 }),
      tool: () => 'brush' as never,
      brush: () => ({ id: 'b', size: 1, color: '#000' }),
      error: () => undefined,
      operators: { list: () => [], dispatch: async () => ({ status: 'committed', requestId: 'test' }) }
    });
    return { api: window.__paintDebug!, dispose };
  });

  return { api, armed, subscribers: () => active, dispose };
}
