// @vitest-environment jsdom
import { createDocument } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { runInNewContext } from 'node:vm';
import { createMemo, createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { LegoServicesContext } from '../../variants/lego/LegoServices';
import { createLegoOperators } from '../../variants/lego/legoOperators';
import { PartFrame } from '../../variants/lego/PartFrame';
import { partDefinitions } from '../../variants/lego/parts';
import { createTestServices } from '../../variants/lego/testServices';
import { createPaintTrace } from '../debug/paintTrace';
import { paintKeymap } from '../session/createPaintShortcuts';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  defineOperator,
  type OperatorDispatchEvent
} from './index';

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose();
  }

  flush();
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('rejects unknown ids, invalid zod params, and disabled operators without invoking run or onError', () => {
  const onError = vi.fn();
  const run = vi.fn();
  const [allowed, setAllowed] = createSignal(false);
  const events: OperatorDispatchEvent[] = [];

  const dispatcher = owned(() => {
    const registry = createOperatorRegistry([
      defineOperator({
        id: 'brush.scale',
        label: 'Scale brush',
        params: z.object({ factor: z.number().positive() }),
        when: () => allowed(),
        run: (_ctx, { factor }) => {
          run(factor);
          return factor * 2;
        }
      }),
      defineOperator({
        id: 'history.undo',
        label: 'Undo',
        run: () => 'undone'
      })
    ]);
    const created = createOperatorDispatcher(undefined, registry, { onError });
    created.observe((event) => events.push(event));
    return created;
  });

  expect(dispatcher.dispatch('missing.op')).toEqual({ status: 'unknown-operator', id: 'missing.op' });
  expect(dispatcher.dispatch('brush.scale', { factor: -1 })).toMatchObject({
    status: 'invalid-params',
    id: 'brush.scale'
  });
  expect(dispatcher.dispatch('history.undo', { extra: true })).toMatchObject({
    status: 'invalid-params',
    id: 'history.undo'
  });
  expect(dispatcher.canRun('brush.scale', { factor: 2 })).toBe(false);
  expect(dispatcher.dispatch('brush.scale', { factor: 2 })).toEqual({ status: 'disabled', id: 'brush.scale' });

  setAllowed(true);
  flush();
  expect(dispatcher.canRun('brush.scale', { factor: 2 })).toBe(true);
  expect(dispatcher.canRun('brush.scale', { factor: 0 })).toBe(false);
  expect(dispatcher.dispatch('brush.scale', { factor: 2 }, { source: 'debug' })).toEqual({ status: 'ok', value: 4 });

  expect(run).toHaveBeenCalledExactlyOnceWith(2);
  expect(onError).not.toHaveBeenCalled();
  expect(events.map((event) => [event.id, event.outcome.status, event.source])).toEqual([
    ['missing.op', 'unknown-operator', undefined],
    ['brush.scale', 'invalid-params', undefined],
    ['history.undo', 'invalid-params', undefined],
    ['brush.scale', 'disabled', undefined],
    ['brush.scale', 'ok', 'debug']
  ]);
});

it('reports sync throws and async rejections through onError and returns failed outcomes', async () => {
  const onError = vi.fn();
  const events: OperatorDispatchEvent[] = [];

  const dispatcher = owned(() => {
    const registry = createOperatorRegistry([
      defineOperator({
        id: 'sync.boom',
        label: 'Sync boom',
        run: () => {
          throw new Error('sync exploded');
        }
      }),
      defineOperator({
        id: 'async.boom',
        label: 'Async boom',
        run: async () => {
          await Promise.resolve();
          throw new Error('async exploded');
        }
      }),
      defineOperator({
        id: 'async.ok',
        label: 'Async ok',
        run: async () => {
          await Promise.resolve();
          return 42;
        }
      })
    ]);
    const created = createOperatorDispatcher(undefined, registry, { onError });
    created.observe((event) => events.push(event));
    return created;
  });

  expect(dispatcher.dispatch('sync.boom', undefined, { source: 'part' })).toEqual({
    status: 'failed',
    id: 'sync.boom',
    message: 'sync exploded'
  });
  expect(onError).toHaveBeenCalledTimes(1);

  const asyncFailed = await dispatcher.dispatch('async.boom', undefined, { source: 'part' });
  expect(asyncFailed).toEqual({ status: 'failed', id: 'async.boom', message: 'async exploded' });
  expect(onError).toHaveBeenCalledTimes(2);

  const asyncOk = await dispatcher.dispatch('async.ok', undefined, { source: 'debug' });
  expect(asyncOk).toEqual({ status: 'ok', value: 42 });
  expect(onError).toHaveBeenCalledTimes(2);

  expect(events.map((event) => [event.id, event.outcome.status, event.source])).toEqual([
    ['sync.boom', 'failed', 'part'],
    ['async.boom', 'failed', 'part'],
    ['async.ok', 'ok', 'debug']
  ]);
});

it('tracks list() reactively and removes host-registered operators when the host owner disposes', () => {
  const [ready, setReady] = createSignal(false);
  const { dispatcher, descriptors } = owned(() => {
    const registry = createOperatorRegistry([
      defineOperator({
        id: 'file.download',
        label: 'Save drawing',
        description: 'Downloads a .paint file.',
        when: () => ready(),
        run: () => {}
      })
    ]);
    const dispatcher = createOperatorDispatcher(undefined, registry);
    const descriptors = createMemo(() => dispatcher.list());
    return { dispatcher, descriptors };
  });

  expect(descriptors()).toEqual([
    {
      id: 'file.download',
      label: 'Save drawing',
      category: 'file',
      description: 'Downloads a .paint file.',
      enabled: false
    }
  ]);

  setReady(true);
  flush();
  expect(descriptors()[0]?.enabled).toBe(true);

  let disposeHost!: () => void;
  createRoot((dispose) => {
    disposeHost = dispose;
    dispatcher.register([
      defineOperator({
        id: 'studio.openOptions',
        label: 'Options',
        category: 'studio',
        params: z.object({ section: z.string().optional() }).optional(),
        run: () => 'opened'
      })
    ]);
  });
  flush();

  expect(descriptors().map((item) => item.id)).toEqual(['file.download', 'studio.openOptions']);
  expect(dispatcher.has('studio.openOptions')).toBe(true);
  expect(dispatcher.dispatch('studio.openOptions')).toEqual({ status: 'ok', value: 'opened' });

  // Duplicate registrations fail atomically without modifying the registry.
  expect(() =>
    dispatcher.register([
      defineOperator({ id: 'studio.new', label: 'New', run: () => {} }),
      defineOperator({ id: 'studio.openOptions', label: 'Duplicate', run: () => {} })
    ])
  ).toThrow('already registered');
  expect(dispatcher.has('studio.new')).toBe(false);

  disposeHost();
  flush();
  expect(descriptors().map((item) => item.id)).toEqual(['file.download']);
  expect(dispatcher.has('studio.openOptions')).toBe(false);
  expect(dispatcher.dispatch('studio.openOptions')).toEqual({
    status: 'unknown-operator',
    id: 'studio.openOptions'
  });
});

it('isolates throwing observers and traces only validated params for sync and async dispatches', async () => {
  const failure = new Error('observer failed');
  const onError = vi.fn();
  const broken = vi.fn(() => {
    throw failure;
  });
  const later = vi.fn();
  const trace = createPaintTrace();
  const dispatcher = owned(() => {
    const params = z.object({ count: z.number().default(2) });
    const registry = createOperatorRegistry([
      defineOperator({ id: 'sync', label: 'Sync', params, run: (_ctx, { count }) => count }),
      defineOperator({ id: 'async', label: 'Async', params, run: async (_ctx, { count }) => count })
    ]);
    const dispatcher = createOperatorDispatcher(undefined, registry, { onError });
    dispatcher.observe(broken);
    dispatcher.observe(trace.recordOperator);
    dispatcher.observe(later);
    return dispatcher;
  });
  const params = {
    get stripped() {
      throw new Error('stripped getter');
    }
  };
  for (const id of ['sync', 'async']) {
    expect(await dispatcher.dispatch(id, params)).toEqual({ status: 'ok', value: 2 });
  }

  expect(broken).toHaveBeenCalledTimes(2);
  expect(onError.mock.calls).toEqual([[failure], [failure]]);
  expect(later.mock.calls.map(([event]) => event.params)).toEqual([{ count: 2 }, { count: 2 }]);
  expect(trace.read().operators.map(({ id, params }) => [id, params])).toEqual([
    ['sync', { count: 2 }],
    ['async', { count: 2 }]
  ]);
});

it('returns failed outcomes for throwing validators, throwing preconditions and cross-realm rejections', async () => {
  const onError = vi.fn();
  const observe = vi.fn();
  const dispatcher = owned(() => {
    const registry = createOperatorRegistry([
      defineOperator({
        id: 'validation',
        label: 'Validation',
        params: z.string().refine(() => {
          throw new Error('refinement threw');
        }),
        run: () => {}
      }),
      defineOperator({
        id: 'precondition',
        label: 'Precondition',
        when: () => {
          throw new Error('precondition threw');
        },
        run: () => {}
      }),
      defineOperator({
        id: 'foreign',
        label: 'Foreign',
        run: () => runInNewContext(`Promise.resolve().then(() => { throw new Error('foreign rejection'); })`)
      })
    ]);
    const dispatcher = createOperatorDispatcher(undefined, registry, { onError });
    dispatcher.observe(observe);
    return dispatcher;
  });

  expect(dispatcher.dispatch('validation', 'valid')).toEqual({
    status: 'failed', id: 'validation', message: 'refinement threw'
  });
  expect(dispatcher.dispatch('precondition')).toEqual({
    status: 'failed', id: 'precondition', message: 'precondition threw'
  });
  expect(await dispatcher.dispatch('foreign')).toEqual({
    status: 'failed', id: 'foreign', message: 'foreign rejection'
  });
  expect(onError).toHaveBeenCalledTimes(3);
  expect(observe.mock.calls.map(([event]) => event.outcome.status)).toEqual(['failed', 'failed', 'failed']);
});

it('checks and runs duplicate, delete and merge down against the requested layer', () => {
  const { services: { operators }, setLayerState, spies } = owned(createTestServices);
  const doc = createDocument();
  const bottom = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  const top = doc.state().activeId;
  doc.changeLayer({ type: 'select', id: bottom });
  setLayerState(doc.state());
  flush();

  expect(operators.canRun('layer.mergeDown')).toBe(false);
  expect(operators.canRun('layer.mergeDown', { id: top })).toBe(true);
  expect(operators.dispatch('layer.mergeDown', { id: top })).toMatchObject({ status: 'ok' });
  expect(spies.layerAction).toHaveBeenLastCalledWith({ type: 'merge-down', id: top });
  expect(operators.dispatch('layer.duplicate', { id: 'missing' })).toMatchObject({ status: 'disabled' });

  doc.changeLayer({ type: 'group', ids: [bottom, top] });
  const folder = doc.state().activeId;
  doc.changeLayer({ type: 'select', id: top });
  setLayerState(doc.state());
  flush();

  expect(operators.canRun('layer.delete', { id: folder })).toBe(false);
  expect(operators.dispatch('layer.delete', { id: folder })).toMatchObject({ status: 'disabled' });
  expect(operators.dispatch('layer.delete', { id: bottom })).toMatchObject({ status: 'ok' });
  expect(spies.layerAction).toHaveBeenLastCalledWith({ type: 'delete', id: bottom });
});

it('dispatches the registered operator with source "part" when a LEGO action part is pressed', () => {
  const { services } = owned(createTestServices);
  const observed: OperatorDispatchEvent[] = [];
  owned(() => {
    services.operators.observe((event) => observed.push(event));
  });

  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <LegoServicesContext value={services}>
          <PartFrame kind="action:undo" />
          <PartFrame kind="action:quickshape" />
          <PartFrame kind="action:options" />
          <PartFrame kind="action:mixing" />
          <PartFrame kind="layer:add" />
        </LegoServicesContext>
      ),
      host
    )
  );
  flush();

  for (const label of ['Undo', 'QuickShape', 'Options', 'Mixing', 'Add layer']) {
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
  }

  expect(observed.map((event) => [event.id, event.source, event.outcome.status])).toEqual([
    ['history.undo', 'part', 'ok'],
    ['quickShape.toggle', 'part', 'ok'],
    ['studio.openOptions', 'part', 'ok'],
    ['window.toggle', 'part', 'ok'],
    ['layer.add', 'part', 'ok']
  ]);
});

it('maps every LEGO action/layer part kind and every Paint shortcut to registered operators', () => {
  const registry = owned(() => {
    const created = createOperatorRegistry(createPaintOperators());
    created.register(
      createLegoOperators({
        openBrushStudio: () => {},
        openPen: () => {},
        openAbr: () => {},
        openOptions: () => {},
        editLayout: () => {},
        setCell: () => {}
      })
    );
    return created;
  });

  // Every keymap shortcut must target a registered session operator.
  for (const binding of paintKeymap) {
    expect(registry.has(binding.operator), `Shortcut operator "${binding.operator}" must be registered`).toBe(true);
  }

  /** Explicit operator mapping for every LEGO action:* and layer:* part kind. */
  const expectedOperators: Readonly<Record<string, readonly string[]>> = {
    'action:brush-editor': ['studio.openBrushEditor'],
    'action:file': [
      'file.import',
      'file.placeImage',
      'file.download',
      'file.exportPng',
      'file.exportPsd',
      'studio.editLayout',
      'studio.openOptions'
    ],
    'action:brushes': [
      'brush.usePreset',
      'brush.importFile',
      'brush.exportFile',
      'tool.setEraserMode',
      'studio.openAbrViewer'
    ],
    'action:symmetry': ['symmetry.toggle', 'symmetry.setMode'],
    'action:options': ['studio.openOptions'],
    'action:fullscreen': ['view.toggleFullscreen'],
    'action:zoom': ['camera.resetZoom'],
    'action:rotation': ['camera.resetRotation'],
    'action:quickshape': ['quickShape.toggle'],
    'action:pressure': ['studio.openPen'],
    'action:eraser': ['tool.toggle'],
    'action:lasso': ['tool.toggle'],
    'action:fill': ['tool.toggle'],
    'action:transform': ['transform.toggle'],
    'action:undo': ['history.undo'],
    'action:redo': ['history.redo'],
    'action:local-undo': ['tool.toggle'],
    'action:mixing': ['window.toggle'],
    'action:workspace': ['workspace.switch'],
    'layer:add': ['layer.add'],
    'layer:duplicate': ['layer.duplicate'],
    'layer:delete': ['layer.delete'],
    'layer:merge-down': ['layer.mergeDown'],
    'layer:up': ['layer.moveUp'],
    'layer:down': ['layer.moveDown'],
    'layer:lock': ['layer.toggleAlphaLock'],
    'layer:clip': ['layer.toggleClip'],
    'layers:blend': ['layer.setBlend'],
    'layers:smooth-color': ['layer.toggleLinearBlending'],
    'layers:list': ['layer.action'],
    'layers:name': ['layer.action'],
    'layers:strip': ['layer.action', 'layer.setMaskOverlay', 'layer.setMaskPaint'],
    'layers:opener': ['layer.action', 'layer.setMaskOverlay', 'layer.setMaskPaint']
  };
  /** Pure UI layout/surface parts with no document or studio operator. */
  const uiOnlyActionParts = new Set(['action:folder', 'view:overview']);

  const actionPartKinds = partDefinitions
    .filter((definition) => definition.family === 'action')
    .map((definition) => definition.kind);

  for (const kind of actionPartKinds) {
    if (uiOnlyActionParts.has(kind)) {
      continue;
    }

    const operators = expectedOperators[kind];
    expect(operators, `LEGO action part "${kind}" must be mapped to registered operator(s)`).toBeDefined();
    for (const id of operators!) {
      expect(registry.has(id), `Operator "${id}" for part "${kind}" must be registered`).toBe(true);
    }
  }
});

function owned<T>(create: () => T): T {
  return createRoot((dispose) => {
    disposers.push(dispose);
    return create();
  });
}
