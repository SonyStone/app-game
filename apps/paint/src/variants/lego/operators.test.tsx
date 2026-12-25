// @vitest-environment jsdom
import { createDocument } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { runInNewContext } from 'node:vm';
import { createMemo, createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createPaintTrace } from '../../features/debug';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  defineOperator,
  paintKeymap,
  type OperatorDispatchEvent
} from '../../features/operators';
import { LegoServicesContext } from './LegoServices';
import { createLegoOperators } from './legoOperators';
import { PartFrame } from './PartFrame';
import { partDefinitions } from './parts';
import { createTestServices } from './testServices';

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

  expect(dispatcher.dispatch('missing.op')).toMatchObject({
    status: 'refused', code: 'unknown-operator' });
  expect(dispatcher.dispatch('brush.scale', { factor: -1 })).toMatchObject({
    status: 'refused', code: 'invalid-params'
  });
  expect(dispatcher.dispatch('history.undo', { extra: true })).toMatchObject({
    status: 'refused', code: 'invalid-params'
  });
  expect(dispatcher.canRun('brush.scale', { factor: 2 })).toBe(false);
  expect(dispatcher.dispatch('brush.scale', { factor: 2 })).toMatchObject({
    status: 'refused', code: 'disabled' });

  setAllowed(true);
  flush();
  expect(dispatcher.canRun('brush.scale', { factor: 2 })).toBe(true);
  expect(dispatcher.canRun('brush.scale', { factor: 0 })).toBe(false);
  expect(dispatcher.dispatch('brush.scale', { factor: 2 }, { source: 'debug' })).toMatchObject({ status: 'committed', value: 4 });

  expect(run).toHaveBeenCalledExactlyOnceWith(2);
  expect(onError).not.toHaveBeenCalled();
  expect(events.map((event) => [event.id, event.outcome.status === 'refused' ? event.outcome.code : event.outcome.status, event.source])).toEqual([
    ['missing.op', 'unknown-operator', undefined],
    ['brush.scale', 'invalid-params', undefined],
    ['history.undo', 'invalid-params', undefined],
    ['brush.scale', 'disabled', undefined],
    ['brush.scale', 'committed', 'debug']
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

  expect(dispatcher.dispatch('sync.boom', undefined, { source: 'part' })).toMatchObject({
    status: 'refused', code: 'failed', reason: 'sync exploded'
  });
  expect(onError).toHaveBeenCalledTimes(1);

  const asyncFailed = await dispatcher.dispatch('async.boom', undefined, { source: 'part' });
  expect(asyncFailed).toMatchObject({
    status: 'refused', code: 'failed', reason: 'async exploded' });
  expect(onError).toHaveBeenCalledTimes(2);

  const asyncOk = await dispatcher.dispatch('async.ok', undefined, { source: 'debug' });
  expect(asyncOk).toMatchObject({ status: 'committed', value: 42 });
  expect(onError).toHaveBeenCalledTimes(2);

  expect(events.map((event) => [event.id, event.outcome.status === 'refused' ? event.outcome.code : event.outcome.status, event.source])).toEqual([
    ['sync.boom', 'failed', 'part'],
    ['async.boom', 'failed', 'part'],
    ['async.ok', 'committed', 'debug']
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
    const dispatcher = createOperatorDispatcher({ internal: true }, registry);
    const descriptors = createMemo(() => dispatcher.list());
    return { dispatcher, descriptors };
  });

  expect(descriptors()).toMatchObject([
    {
      id: 'file.download',
      label: 'Save drawing',
      category: 'file',
      description: 'Downloads a .paint file.',
      enabled: false,
      scope: 'session',
      modal: 'view',
      paramsOptional: true,
      params: { type: 'object', properties: {}, additionalProperties: false }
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
        run: (context) => {
          expect(context).toBeUndefined();
          return 'opened';
        }
      })
    ]);
  });
  flush();

  expect(descriptors().map((item) => item.id)).toEqual(['file.download', 'studio.openOptions']);
  expect(dispatcher.has('studio.openOptions')).toBe(true);
  expect(dispatcher.dispatch('studio.openOptions')).toMatchObject({ status: 'committed', value: 'opened' });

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
  expect(dispatcher.dispatch('studio.openOptions')).toMatchObject({
    status: 'refused', code: 'unknown-operator'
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
    expect(await dispatcher.dispatch(id, params)).toMatchObject({ status: 'committed', value: 2 });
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

  expect(dispatcher.dispatch('validation', 'valid')).toMatchObject({
    status: 'refused', code: 'failed', reason: 'refinement threw'
  });
  expect(dispatcher.dispatch('precondition')).toMatchObject({
    status: 'refused', code: 'failed', reason: 'precondition threw'
  });
  expect(await dispatcher.dispatch('foreign')).toMatchObject({
    status: 'refused', code: 'failed', reason: 'foreign rejection'
  });
  expect(onError).toHaveBeenCalledTimes(3);
  expect(observe.mock.calls.map(([event]) => event.outcome)).toMatchObject(Array.from({ length: 3 }, () => ({ status: 'refused', code: 'failed' })));
});

it('checks and runs duplicate, delete and merge down against the requested layer', async () => {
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
  expect(await operators.dispatch('layer.mergeDown', { id: top })).toMatchObject({ status: 'committed' });
  expect(spies.layerAction).toHaveBeenLastCalledWith({ type: 'merge-down', id: top });
  expect(operators.dispatch('layer.duplicate', { id: 'missing' })).toMatchObject({ status: 'refused', code: 'missing-target' });

  doc.changeLayer({ type: 'group', ids: [bottom, top] });
  const folder = doc.state().activeId;
  doc.changeLayer({ type: 'select', id: top });
  setLayerState(doc.state());
  flush();

  expect(operators.canRun('layer.delete', { id: folder })).toBe(false);
  expect(operators.dispatch('layer.delete', { id: folder })).toMatchObject({ status: 'refused', code: 'disabled' });
  expect(await operators.dispatch('layer.delete', { id: bottom })).toMatchObject({ status: 'committed' });
  expect(spies.layerAction).toHaveBeenLastCalledWith({ type: 'delete', id: bottom });
});

it('dispatches the registered operator with source "part" when a LEGO action part is pressed', async () => {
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

  await vi.waitFor(() => expect(observed).toHaveLength(5));
  expect(observed.map((event) => [event.id, event.source, event.outcome.status])).toEqual(expect.arrayContaining([
    ['history.undo', 'part', 'committed'],
    ['quickShape.toggle', 'part', 'committed'],
    ['studio.openOptions', 'part', 'committed'],
    ['window.toggle', 'part', 'committed'],
    ['layer.add', 'part', 'committed']
  ]));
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
        openCatalog: () => {},
        editLayout: () => {},
        exitEdit: () => {},
        setCell: () => {}
      })
    );
    return created;
  });

  // Every keymap shortcut must target a registered session operator.
  for (const binding of paintKeymap) {
    const operation = registry.get(binding.operator);
    expect(operation, `Shortcut operator "${binding.operator}" must be registered`).toBeDefined();
    expect(operation?.params.safeParse(binding.params).success, binding.operator).toBe(true);
    expect(operation?.scope, binding.operator).toBeDefined();
    expect(operation?.modal, binding.operator).toBeDefined();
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
      'studio.openAbrViewer'
    ],
    'action:symmetry': ['symmetry.toggle', 'symmetry.setMode'],
    'action:options': ['studio.openOptions'],
    'action:fullscreen': ['view.toggleFullscreen'],
    'action:zen': ['studio.toggleZen'],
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
    'layers:blend': ['layer.action'],
    'layers:smooth-color': ['layer.toggleLinearBlending'],
    'layers:list': ['layer.action'],
    'layers:name': ['layer.action'],
    'layers:strip': ['layer.action', 'layer.setMaskOverlay', 'layer.setMaskPaint'],
    'layers:opener': ['layer.action', 'layer.setMaskOverlay', 'layer.setMaskPaint'],
    'layers:here': ['layer.pick', 'layer.select'],
    'layers:adjust': ['layer.action', 'layer.previewAdjustment'],
    'layers:mask': ['layer.action', 'layer.setMaskPaint'],
    'layers:shade': ['layer.action'],
    'action:flip': ['camera.toggleMirror'],
    'brush:recent-1': ['brush.choosePreset'],
    'brush:recent-2': ['brush.choosePreset']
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
