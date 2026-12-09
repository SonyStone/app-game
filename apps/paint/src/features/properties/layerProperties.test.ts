// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it } from 'vitest';
import { fourLayers, seededDocument } from '../../shared/seededLayers';
import { createLayerProperties } from './layerProperties';

it('reads the engine fields of a layer and offers a raster-only lock and clip', () => {
  inRoot(() => {
    const { ids, properties, change, folder } = seeded();
    const ink = properties.layer(ids.ink);
    expect([ink.name.read(), ink.visible.read(), ink.opacity.read(), ink.blend.read()]).toEqual([
      'Ink',
      true,
      1,
      'normal'
    ]);
    expect([ink.alphaLock.read(), ink.clipping.read()]).toEqual([true, false]);
    expect(properties.layer(ids.shadows).clipping.read()).toBe(true);
    expect(properties.layer(ids.sketch).visible.read()).toBe(false);

    change({ type: 'group', ids: [ids.ink, ids.shadows] });
    const group = properties.layer(folder());
    expect(group.blend.read()).toBe('pass-through');
    expect([group.alphaLock.available(), group.clipping.available()]).toEqual([false, false]);
    expect([group.name.available(), group.opacity.available(), group.visible.available()]).toEqual([true, true, true]);
    expect(ink.alphaLock.available()).toBe(true);
  });
});

it('encodes each edit as one layer.action update of the captured layer', () => {
  inRoot(() => {
    const { ids, properties } = seeded();
    const ink = properties.layer(ids.ink);
    const update = (patch: object) => ({ id: 'layer.action', params: { type: 'update', id: ids.ink, patch } });
    expect(ink.visible.command(false)).toEqual(update({ visible: false }));
    expect(ink.opacity.command(0.424)).toEqual(update({ opacity: 0.424 }));
    expect(ink.blend.command('multiply')).toEqual(update({ blend: 'multiply' }));
    expect(ink.alphaLock.command(false)).toEqual(update({ alphaLock: false }));
    expect(ink.clipping.command(true)).toEqual(update({ clipping: true }));
    expect(ink.name.command('  Lines  ')).toEqual(update({ name: 'Lines' }));
  });
});

it('returns no command for an edit that changes nothing or that the engine would refuse', () => {
  inRoot(() => {
    const { ids, properties, change, folder } = seeded();
    const ink = properties.layer(ids.ink);
    expect(ink.visible.command(true)).toBeUndefined();
    expect(ink.alphaLock.command(true)).toBeUndefined();
    expect(ink.clipping.command(false)).toBeUndefined();
    expect(ink.blend.command('normal')).toBeUndefined();
    expect(ink.name.command('Ink')).toBeUndefined();
    expect(ink.name.command(' Ink ')).toBeUndefined();
    expect(ink.name.command('   ')).toBeUndefined();

    // Pass Through is a folder's only.
    expect(ink.blend.command('pass-through')).toBeUndefined();

    change({ type: 'group', ids: [ids.ink] });
    const group = properties.layer(folder());
    expect(group.blend.command('pass-through')).toBeUndefined();
    // A folder keeps no lock and no clipping.
    expect([group.alphaLock.command(true), group.clipping.command(true)]).toEqual([undefined, undefined]);
    expect(group.blend.command('multiply')).toMatchObject({ params: { patch: { blend: 'multiply' } } });
    change({ type: 'update', id: folder(), patch: { blend: 'multiply' } });
    expect(group.blend.command('pass-through')).toMatchObject({ params: { patch: { blend: 'pass-through' } } });
  });
});

it('keeps writing the layer it was bound to, and describes itself with the layer in its key', () => {
  inRoot(() => {
    const { ids, properties } = seeded();
    const bound = properties.layer(ids.ink);
    const other = properties.layer(ids.flat);
    expect(bound.opacity.command(0.5)).toMatchObject({ params: { id: ids.ink } });
    expect(other.opacity.command(0.5)).toMatchObject({ params: { id: ids.flat } });
    expect(bound.opacity.describe()).toMatchObject({
      key: `layer[${ids.ink}].opacity`,
      scope: { kind: 'layerId', layerId: ids.ink },
      value: 1,
      available: true,
      writeOperator: 'layer.action',
      undo: 'document-step',
      commit: 'on-release',
      persistence: 'document',
      ui: { min: 0, max: 100, format: 'percent' }
    });
  });
});

it('encodes exact opacity even when it equals the current value, for worker settlement', () => {
  inRoot(() => {
    const { ids, properties, change } = seeded();
    const ink = properties.layer(ids.ink);
    expect(ink.opacity.command(0.996)).toMatchObject({ params: { patch: { opacity: 0.996 } } });
    change({ type: 'update', id: ids.ink, patch: { opacity: 0.996 } });
    expect(ink.opacity.read()).toBe(0.996);
    expect(ink.opacity.command(0.996)).toMatchObject({ params: { patch: { opacity: 0.996 } } });
    expect(ink.opacity.command(1)).toMatchObject({ params: { patch: { opacity: 1 } } });
  });
});

it('judges an edit against the layer as it is now, even after its handle owner is gone', () => {
  const { ids, properties, change } = seeded();
  const handles = createRoot((dispose) => {
    const ink = properties.layer(ids.ink);
    ink.opacity.read();
    ink.name.read();
    return { ink, dispose };
  });
  expect(handles.ink.opacity.command(0.5)).toMatchObject({ params: { id: ids.ink } });

  handles.dispose();
  change({ type: 'update', id: ids.ink, patch: { opacity: 0.5, name: 'Lines' } });
  expect(handles.ink.opacity.command(0.5)).toMatchObject({ params: { id: ids.ink, patch: { opacity: 0.5 } } });
  expect(handles.ink.name.command('Lines')).toBeUndefined();
  expect(handles.ink.opacity.command(0.75)).toMatchObject({ params: { id: ids.ink, patch: { opacity: 0.75 } } });

  change({ type: 'delete', id: ids.ink });
  expect(handles.ink.opacity.command(0.75)).toMatchObject({ params: { id: ids.ink, patch: { opacity: 0.75 } } });
});

it('keeps an ID with replacement patterns exactly as written in the described key', () => {
  inRoot(() => {
    const { properties, change, ids } = seeded();
    change({ type: 'update', id: ids.ink, patch: { name: 'Ink' } });
    const odd = "a$&b$'c";
    expect(properties.layer(odd).opacity.describe().key).toBe(`layer[${odd}].opacity`);
  });
});

it('reads neutral values once the layer is gone', () => {
  inRoot(() => {
    const { ids, properties, change } = seeded();
    const flat = properties.layer(ids.flat);
    change({ type: 'delete', id: ids.flat });
    expect([flat.name.available(), flat.alphaLock.available()]).toEqual([false, false]);
    expect([flat.name.command('Other'), flat.visible.command(false)]).toEqual([undefined, undefined]);
    expect(flat.opacity.command(0.5)).toMatchObject({ params: { id: ids.flat, patch: { opacity: 0.5 } } });
    expect([flat.name.read(), flat.visible.read(), flat.opacity.read(), flat.blend.read()]).toEqual([
      '',
      false,
      1,
      'normal'
    ]);
  });
});

function inRoot(body: () => void) {
  createRoot((dispose) => {
    try {
      body();
    } finally {
      dispose();
    }
  });
}

/** The seeded drawing (Ink alpha-locked, Shadows clipped, Sketch hidden) with the properties bound over its state. */
function seeded() {
  const drawing = seededDocument(fourLayers);
  const [state, setState] = createSignal(drawing.state(), { ownedWrite: true });
  const byName = (name: string) => state().nodes.find((node) => node.name === name)!.id;
  return {
    ids: { sketch: byName('Sketch'), ink: byName('Ink'), shadows: byName('Shadows'), flat: byName('Flat colors') },
    properties: createLayerProperties({ state }),
    folder: () => state().nodes.find((node) => node.kind === 'group')!.id,
    change(action: Parameters<typeof drawing.changeLayer>[0]) {
      drawing.changeLayer(action);
      setState(drawing.state());
      flush();
    }
  };
}
