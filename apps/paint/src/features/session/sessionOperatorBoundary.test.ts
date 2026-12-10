// @vitest-environment jsdom
import { ok } from 'neverthrow';
import { createRoot, flush } from 'solid-js';
import { expect, expectTypeOf, it, vi } from 'vitest';
import { createBrushSettingsEditor, createBrushTools } from '../brush';
import { getBrushSetting } from '../brush-editor';
import { createBrushLibrary } from '../brush-library';
import { createOperatorDispatcher, createOperatorRegistry, createPaintOperators, type PaintOperatorSession } from '../operators';
import { patchBrushSetting } from '../properties';
import { createPaintSession } from './createPaintSession';
import { brushStudioControls, createBrushCheckpoints } from './sessionControls';

it('exposes only brush observations on the session and dispatches host connection controls', () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const { session, dispose } = createRoot((dispose) => ({ session: createPaintSession(), dispose }));
  try {
    const { library, settings } = session.tools;
    expect(Object.keys(library).sort()).toEqual(['assets', 'find', 'load', 'loadAll', 'presets', 'resources']);
    expect(Object.keys(settings).sort()).toEqual(['editError', 'latest', 'resources', 'view']);
    expectTypeOf<keyof typeof library>().toEqualTypeOf<'assets' | 'find' | 'load' | 'loadAll' | 'presets' | 'resources'>();
    expectTypeOf<keyof typeof settings>().toEqualTypeOf<'editError' | 'latest' | 'resources' | 'view'>();
    for (const method of ['switchMode', 'restart', 'takeOver']) {
      expect(session.document.engine).not.toHaveProperty(method);
    }

    const events: string[] = [];
    const stop = session.commands.operators.observe(({ id }) => events.push(id));
    expect(session.document.retryDrawing()).toMatchObject({ status: 'committed' });
    expect(session.document.setWorkerEnabled(false)).toMatchObject({ status: 'committed' });
    expect(events).toEqual(['document.retryDrawing', 'document.setWorkerEnabled']);
    stop();
  } finally {
    dispose();
    vi.unstubAllGlobals();
  }
});

it('imports prepared JSON presets by source and renames and deletes them through the dispatcher', async () => {
  const { operators, library, tools, dispose } = openBrushOperators();
  try {
    await tools.loaded;
    const schema = operators.list().find(({ id }) => id === 'brush.managePreset')?.params;
    expect(schema).toMatchObject({ type: 'object', required: ['action'] });
    expect(schema).not.toHaveProperty('oneOf');
    expect(operators.list().find(({ id }) => id === 'brush.importPreset')).toMatchObject({ params: { type: 'object' } });
    const preset = { name: 'Sample', source: 'test:import', settings: { hardness: 0.4 } };
    const resource = { id: 'one-pixel', width: 1, height: 1, format: 'r8unorm', pixels: [123] };
    expect(operators.dispatch('brush.importPreset', {
      preset, resources: [{ ...resource, pixels: [123, 124] }]
    })).toMatchObject({ status: 'refused', code: 'invalid-params' });
    const imported = await operators.dispatch('brush.importPreset', { preset, resources: [resource] });
    expect(imported).toMatchObject({ status: 'committed', value: expect.any(String) });
    const id = String(imported.value);
    expect((await library.resources(library.find(id)!))._unsafeUnwrap()).toEqual([{ ...resource, pixels: new Uint8Array([123]) }]);
    expect(await operators.dispatch('brush.importPreset', {
      preset: { ...preset, name: 'Replacement' }, resources: [resource]
    })).toMatchObject({ status: 'committed', value: id });
    expect(library.find(id)?.name).toBe('Replacement');
    expect(operators.dispatch('brush.managePreset', { action: 'rename', id })).toMatchObject({ status: 'refused', code: 'invalid-params' });
    expect(operators.dispatch('brush.managePreset', { action: 'rename', id, name: ' Renamed ' })).toMatchObject({ status: 'committed' });
    expect(library.find(id)?.name).toBe('Renamed');
    expect(await operators.dispatch('brush.managePreset', { action: 'delete', id })).toMatchObject({ status: 'committed' });
    expect(library.find(id)).toBeUndefined();
  } finally {
    dispose();
  }
});

it('settles Studio edits with last-writer ordering and restores or saves a checkpoint', async () => {
  const { operators, brushStudio, library, tools, dispose } = openBrushOperators();
  try {
    await tools.loaded;
    const original = tools.brush().size;
    const capture = await operators.dispatch('brush.captureSettingsCheckpoint');
    expect(capture).toMatchObject({ status: 'committed', value: expect.any(String) });
    const checkpoint = String(capture.value);
    const size = getBrushSetting('size')!;
    const editSize = (value: number) => operators.dispatch('brush.editSettingsDocument', {
      text: patchBrushSetting(size, brushStudio.latest()!, value)
    });
    const first = operators.dispatch('brush.editSettingsDocument', {
      text: patchBrushSetting(getBrushSetting('abr-scattering-useScattering')!, brushStudio.latest()!, true)
    });
    const second = editSize(61);
    expect(await first).toMatchObject({ status: 'noop', value: 'superseded' });
    expect(await second).toMatchObject({ status: 'committed', value: 'published' });
    flush();
    expect(tools.brush().size).toBe(61);
    expect(await operators.dispatch('brush.editSettingsDocument', { text: '{' })).toMatchObject({
      status: 'refused', code: 'failed', value: 'failed', reason: expect.any(String)
    });
    flush();
    expect(brushStudio.editError()).not.toBe('');
    expect(brushStudio.revert(checkpoint)).toMatchObject({ status: 'committed' });
    flush();
    expect(tools.brush().size).toBe(original);
    expect(await editSize(70)).toMatchObject({ status: 'committed' });
    expect(await brushStudio.saveAs('Checkpoint copy', checkpoint)).toBe(true);
    flush();
    expect(library.find(tools.preset())?.name).toBe('Checkpoint copy');
    expect(tools.brush().size).toBe(70);
    expect(brushStudio.revert(checkpoint)).toMatchObject({ status: 'refused', code: 'missing-target' });
  } finally {
    dispose();
  }
});

it('keeps only the newest checkpoints captured without an owner', async () => {
  const { operators, brushStudio, tools, dispose } = openBrushOperators();
  try {
    await tools.loaded;
    const ids: string[] = [];
    for (let index = 0; index < 17; index++) {
      ids.push(String((await operators.dispatch('brush.captureSettingsCheckpoint')).value));
    }

    expect(brushStudio.revert(ids[0]!)).toMatchObject({ status: 'refused', code: 'missing-target' });
    expect(brushStudio.revert(ids[1]!)).toMatchObject({ status: 'committed' });
  } finally {
    dispose();
  }
});

/**
 * Master let a worker switch start mid-transform, but the old engine rolled the transform's preview back as it
 * disposed and the new engine had no edit to update or end, so the box stayed without its pixels. Refusing until the
 * transform is applied or canceled keeps the preview; Retry and Take over replace the engine the same way.
 */
it('refuses connection changes during a transform before invoking the engine', () => {
  const drawingConnection = {
    canSwitchWorker: () => true, canTakeOver: () => true, setWorkerEnabled: vi.fn(), retry: vi.fn(), takeOver: vi.fn()
  };
  const operators = createOperatorDispatcher(
    { drawingConnection } as unknown as PaintOperatorSession, createOperatorRegistry(createPaintOperators()),
    { activeModals: () => new Set(['transform']) }
  );
  expect(operators.dispatch('document.setWorkerEnabled', { enabled: true })).toMatchObject({ status: 'refused', code: 'modal' });
  expect(operators.dispatch('document.retryDrawing')).toMatchObject({ status: 'refused', code: 'modal' });
  expect(operators.dispatch('document.takeOverDrawing')).toMatchObject({ status: 'refused', code: 'modal' });
  expect(drawingConnection.setWorkerEnabled).not.toHaveBeenCalled();
  expect(drawingConnection.retry).not.toHaveBeenCalled();
  expect(drawingConnection.takeOver).not.toHaveBeenCalled();
});

function openBrushOperators() {
  return createRoot((dispose) => {
    const library = createBrushLibrary({});
    const tools = createBrushTools({ library });
    const editor = createBrushSettingsEditor({ library, tools, brush: tools.brush, engine: { putResources: async () => ok() } });
    const brushCheckpoints = createBrushCheckpoints(editor, tools.currentSelection);
    const operators = createOperatorDispatcher(
      { library, tools, brushSettings: editor, brushCheckpoints } as unknown as PaintOperatorSession,
      createOperatorRegistry(createPaintOperators())
    );
    return { library, tools, operators, brushStudio: brushStudioControls(editor, brushCheckpoints, operators), dispose };
  });
}
