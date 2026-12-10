// @vitest-environment jsdom
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import { createDocument } from '@app-game/paint-core/document';
import { defaultPaintSymmetry } from '@app-game/paint-core/symmetry';
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { brushSettingDefinitions } from './brushSettingProperties';
import { createPaintProperties } from './createPaintProperties';
import { bindProperty, type PropertyDefinition } from './defineProperty';

it('shares keyed handles across callers and releases them when a layer is deleted', () => {
  const document = createDocument();
  const id = document.activeId;
  const key = `layer[${id}].opacity`;
  const [state, setState] = createSignal(document.state());
  const { properties, dispose } = createRoot((dispose) => ({
    properties: createPaintProperties({
      tools: { brush: defaultBrush, updateBrush: vi.fn() },
      camera: { camera: defaultCamera },
      symmetry: { symmetry: defaultPaintSymmetry, setMode: vi.fn(() => true) },
      canUpdateSymmetry: () => true,
      brushSettings: { view: () => undefined, latest: () => undefined, edit: vi.fn(async () => ({ status: 'published' as const })) },
      fullscreen: { isActive: () => false }
    }, { state }),
    dispose
  }));
  try {
    const first = createRoot((release) => {
      const handle = properties.layer(id).opacity;
      expect(handle.read()).toBe(1);
      release();
      return handle;
    });
    expect(properties.layer(id).opacity).toBe(first);
    document.changeLayer({ type: 'update', id, patch: { opacity: 0.65 } });
    setState(document.state());
    flush();
    expect(first.read()).toBe(0.65);
    expect(properties.describe({ keys: [key] })).toMatchObject([{ key, value: 0.65 }]);

    document.changeLayer({ type: 'add' });
    document.changeLayer({ type: 'delete', id });
    setState(document.state());
    flush();
    expect(first.describe().available).toBe(false);
    expect(first.rejection(0.5)).toBe(`Layer ${id} does not exist.`);
    expect(properties.prepareWrite(key, -1)).toMatchObject({ status: 'refused', code: 'invalid-params' });
    expect(properties.prepareWrite(key, 0.5)).toEqual({
      status: 'dispatch', id: 'layer.action', params: { type: 'update', id, patch: { opacity: 0.5 } }
    });

    // Undo without querying the deleted ID first. Deletion itself releases its bindings.
    document.undo();
    setState(document.state());
    flush();
    expect(properties.layer(id).opacity).not.toBe(first);
    expect(properties.describe({ layerId: id, keys: [key] })).toMatchObject([{ key, value: 0.65 }]);
  } finally {
    dispose();
  }
});

it('describes the nine session properties, the brush settings and the keyed templates in stable JSON order and follows live bounds and availability', () => {
  createRoot((dispose) => {
    try {
      const [brush, setBrush] = createSignal({ ...defaultBrush(), size: 27, opacity: 0.4 }, { ownedWrite: true });
      const [camera, setCamera] = createSignal({ ...defaultCamera(), zoom: 2, angle: 0.4 }, { ownedWrite: true });
      const [canUpdateSymmetry, setCanUpdateSymmetry] = createSignal(false, { ownedWrite: true });
      const updateBrush = vi.fn();
      const setMode = vi.fn(() => true);
      const properties = createPaintProperties({
        tools: { brush, updateBrush },
        camera: { camera },
        symmetry: { symmetry: defaultPaintSymmetry, setMode },
        canUpdateSymmetry,
        brushSettings: { view: () => undefined, latest: () => undefined, edit: vi.fn(async () => ({ status: 'published' as const })) },
        fullscreen: { isActive: () => false }
      }, { state: () => ({ nodes: [] }) });

      const description = properties.describe();
      const serialized = JSON.stringify(description);
      expect(JSON.parse(serialized)).toEqual(description);
      expect(JSON.stringify(properties.describe())).toBe(serialized);
      // The brush settings follow the session values: without a brush document they read neutral and are unavailable.
      const settings = description.slice(9, 9 + brushSettingDefinitions.length);
      expect(settings.map((entry) => entry.key)).toEqual(brushSettingDefinitions.map((definition) => definition.key));
      expect(settings.every((entry) => 'value' in entry && entry.available === false)).toBe(true);
      expect(description.slice(9 + brushSettingDefinitions.length).map((entry) => entry.key)).toEqual([
        'layer[id].name',
        'layer[id].visible',
        'layer[id].opacity',
        'layer[id].blend',
        'layer[id].alphaLock',
        'layer[id].clipping'
      ]);
      expect(
        description.slice(9 + brushSettingDefinitions.length).every((entry) => !('value' in entry) && entry.scope.kind === 'layerId')
      ).toBe(true);
      expect(description.slice(0, 9)).toMatchInlineSnapshot(`
        [
          {
            "available": true,
            "commit": "live",
            "key": "brush.size",
            "persistence": "brush-tools",
            "schema": {
              "minimum": 1,
              "type": "number",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "curve": "log",
              "format": "integer",
              "label": "Size",
              "max": 512,
              "min": 1,
              "short": "Sz",
              "unit": "px",
            },
            "undo": "none",
            "value": 27,
            "writeOperator": "brush.setSize",
          },
          {
            "available": true,
            "commit": "live",
            "key": "brush.opacity",
            "persistence": "brush-tools",
            "schema": {
              "maximum": 1,
              "minimum": 0,
              "type": "number",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "format": "percent",
              "label": "Opacity",
              "max": 100,
              "min": 1,
              "short": "Op",
              "unit": "%",
            },
            "undo": "none",
            "value": 0.4,
            "writeOperator": "brush.setOpacity",
          },
          {
            "available": true,
            "commit": "live",
            "key": "color.value",
            "persistence": "brush-tools",
            "schema": {
              "minLength": 1,
              "type": "string",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "label": "Color",
            },
            "undo": "none",
            "value": "#344b66",
            "writeOperator": "color.set",
          },
          {
            "available": true,
            "commit": "live",
            "key": "color.background",
            "persistence": "brush-tools",
            "schema": {
              "minLength": 1,
              "type": "string",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "label": "Background color",
            },
            "undo": "none",
            "value": "#ffffff",
          },
          {
            "available": true,
            "commit": "live",
            "key": "view.zoom",
            "persistence": "document",
            "schema": {
              "exclusiveMinimum": 0,
              "type": "number",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "format": "percent",
              "label": "Zoom",
              "unit": "%",
            },
            "undo": "none",
            "value": 2,
          },
          {
            "available": true,
            "commit": "live",
            "key": "view.angle",
            "persistence": "document",
            "schema": {
              "type": "number",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "format": "degrees",
              "label": "Rotation",
              "unit": "°",
            },
            "undo": "none",
            "value": 0.4,
          },
          {
            "available": true,
            "commit": "live",
            "key": "view.mirrored",
            "persistence": "document",
            "schema": {
              "type": "boolean",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "label": "Mirror canvas view",
            },
            "undo": "none",
            "value": false,
          },
          {
            "available": true,
            "commit": "live",
            "key": "view.fullscreen",
            "persistence": "session",
            "schema": {
              "type": "boolean",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "label": "Full screen",
            },
            "undo": "none",
            "value": false,
          },
          {
            "available": false,
            "commit": "live",
            "key": "symmetry.mode",
            "persistence": "document",
            "schema": {
              "enum": [
                "off",
                "vertical",
                "horizontal",
                "dual",
                "diagonal",
                "radial",
                "mandala",
              ],
              "type": "string",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "label": "Symmetry",
            },
            "undo": "none",
            "value": "off",
            "writeOperator": "symmetry.setMode",
          },
        ]
      `);

      const size = properties.get('brush.size');
      const roundHints = size.ui();
      setBrush((current) => ({ ...current, color: '#ff0000' }));
      flush();
      expect(size.ui()).toBe(roundHints);

      setBrush((current) => ({ ...current, engine: { id: 'abr', settings: {} } }));
      setCamera((current) => ({ ...current, mirrored: true }));
      setCanUpdateSymmetry(true);
      flush();
      expect(size.describe().ui?.max).toBe(5000);
      // Above the brush's maximum a size is refused rather than clamped; at it, it is a command.
      expect(size.command(6000)).toBeUndefined();
      expect(size.rejection(6000)).toMatch(/maximum of 5000 px/);
      expect(size.command(5000)).toEqual({ id: 'brush.setSize', params: { size: 5000 } });
      expect(properties.get('view.mirrored').describe()).toMatchObject({ value: true });
      expect(properties.get('view.mirrored').command(false)).toBeUndefined();
      expect(properties.get('symmetry.mode').describe()).toMatchObject({ available: true });
      expect(updateBrush).not.toHaveBeenCalled();
      expect(setMode).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});

it('captures a keyed property target when an interaction looks it up', () => {
  createRoot((dispose) => {
    try {
      const schema = z.number().min(0).max(1);
      const definition = {
        key: 'layer.opacity',
        scope: 'layerId',
        schema,
        read: (values, { layerId }) => values[layerId] ?? 1,
        write: {
          operator: 'layer.setOpacity',
          params: (opacity, { layerId }) => ({ id: layerId, opacity }),
          apply: (values, opacity, { layerId }) => {
            values[layerId] = opacity;
          }
        },
        persistence: 'document',
        undo: 'document-step',
        commit: 'on-release'
      } satisfies PropertyDefinition<
        'layer.opacity',
        { kind: 'layerId'; layerId: string },
        typeof schema,
        Record<string, number>
      >;
      const target = { kind: 'layerId', layerId: 'ink' } as const;
      const values = { ink: 0.8, sketch: 0.5 };
      const captured = bindProperty(definition, values, target);
      const selected = bindProperty(definition, values, { ...target, layerId: 'sketch' });
      expect(captured.read()).toBe(0.8);
      expect(selected.read()).toBe(0.5);
      expect(captured.command(0.3)).toEqual({ id: 'layer.setOpacity', params: { id: 'ink', opacity: 0.3 } });
      expect(selected.describe().scope).toEqual({ kind: 'layerId', layerId: 'sketch' });
    } finally {
      dispose();
    }
  });
});

it('tells a write that changes nothing from one the target refuses, with the reason', () => {
  const document = createDocument();
  const id = document.activeId;
  const [state] = createSignal(document.state());
  createRoot((dispose) => {
    try {
      const properties = createPaintProperties(owners(), { state });
      expect(properties.prepareWrite(`layer[${id}].opacity`, -1)).toMatchObject({ status: 'refused', code: 'invalid-params' });
      expect(properties.prepareWrite(`layer[${id}].blend`, 'multiply')).toMatchObject({ status: 'dispatch', id: 'layer.action' });
      expect(properties.prepareWrite(`layer[${id}].blend`, 'normal')).toEqual({ status: 'noop', reason: 'The property is unchanged.' });
      expect(properties.prepareWrite(`layer[${id}].blend`, 'pass-through')).toEqual({
        status: 'refused',
        code: 'disabled',
        reason: 'Pass Through is a folder blend mode.'
      });
      expect(properties.prepareWrite(`layer[${id}].blend`, 'dissolve')).toMatchObject({ status: 'refused', code: 'invalid-params' });
      expect(properties.prepareWrite('brush.size', 0.01)).toMatchObject({ status: 'refused', code: 'invalid-params' });
      expect(properties.prepareWrite('brush.size', 1e7)).toMatchObject({
        status: 'refused',
        code: 'disabled',
        reason: expect.stringMatching(/maximum of 512 px/)
      });
      expect(properties.prepareWrite('view.zoom', 2)).toMatchObject({ status: 'refused', code: 'disabled', reason: 'Property is read-only.' });
    } finally {
      dispose();
    }
  });
});

it('binds a layer property the first time that property is read, not its siblings', () => {
  const document = createDocument();
  const id = document.activeId;
  const [state] = createSignal(document.state());
  const read = vi.fn(() => state());
  createRoot((dispose) => {
    try {
      const properties = createPaintProperties(owners(), { state: read });
      read.mockClear();
      expect(properties.layer(id).opacity.read()).toBe(1);
      const reads = read.mock.calls.length;
      expect(properties.layer(id).opacity).toBe(properties.layer(id).opacity);
      expect(read.mock.calls.length).toBe(reads);
      expect(properties.layer(id).visible.read()).toBe(true);
      expect(read.mock.calls.length).toBeGreaterThan(reads);
    } finally {
      dispose();
    }
  });
});

it('describes the brush settings and a layer’s values from their definitions, leaving no handle bound', () => {
  const document = createDocument();
  const id = document.activeId;
  const [state, setState] = createSignal(document.state(), { ownedWrite: true });
  const layerReads = vi.fn(() => state());
  const [brushRevision, setBrushRevision] = createSignal(0, { ownedWrite: true });
  const brushReads = vi.fn(() => void brushRevision());
  const brushSettings = {
    view: () => brushReads(),
    latest: () => brushReads(),
    edit: vi.fn(async () => ({ status: 'published' as const }))
  };
  createRoot((dispose) => {
    try {
      const properties = createPaintProperties({ ...owners(), brushSettings }, { state: layerReads });
      /** How many owner reads one change of the brush document and one of the layers cost now. */
      const costOfChanges = () => {
        brushReads.mockClear();
        layerReads.mockClear();
        setBrushRevision((revision) => revision + 1);
        setState(document.state());
        flush();
        return { brush: brushReads.mock.calls.length, layers: layerReads.mock.calls.length };
      };
      const before = costOfChanges();

      const described = properties.describe();
      expect(described.filter(({ key }) => key.startsWith('brush.setting['))).toHaveLength(
        brushSettingDefinitions.length
      );
      expect(properties.describe({ layerId: id }).map(({ key }) => key)).toContain(`layer[${id}].opacity`);
      expect(properties.describe({ keys: ['brush.setting[flow]', `layer[${id}].blend`] })).toMatchObject([
        { key: 'brush.setting[flow]', value: 0, available: false },
        { key: `layer[${id}].blend`, value: 'normal' }
      ]);
      expect(costOfChanges()).toEqual(before);
    } finally {
      dispose();
    }
  });
});

function owners() {
  return {
    tools: { brush: defaultBrush, updateBrush: vi.fn() },
    camera: { camera: defaultCamera },
    symmetry: { symmetry: defaultPaintSymmetry, setMode: vi.fn(() => true) },
    canUpdateSymmetry: () => true,
    brushSettings: { view: () => undefined, latest: () => undefined, edit: vi.fn(async () => ({ status: 'published' as const })) },
    fullscreen: { isActive: () => false }
  };
}
