// @vitest-environment jsdom
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import { createDocument } from '@app-game/paint-core/document';
import { defaultPaintSymmetry } from '@app-game/paint-core/symmetry';
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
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
      canUpdateSymmetry: () => true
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

it('describes the six session properties and the keyed templates in stable JSON order and follows live bounds and availability', () => {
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
        canUpdateSymmetry
      }, { state: () => ({ nodes: [] }) });

      const description = properties.describe();
      const serialized = JSON.stringify(description);
      expect(JSON.parse(serialized)).toEqual(description);
      expect(JSON.stringify(properties.describe())).toBe(serialized);
      expect(description.slice(6).map((entry) => entry.key)).toEqual([
        'layer[id].name',
        'layer[id].visible',
        'layer[id].opacity',
        'layer[id].blend',
        'layer[id].alphaLock',
        'layer[id].clipping'
      ]);
      expect(description.slice(6).every((entry) => !('value' in entry) && entry.scope.kind === 'layerId')).toBe(true);
      expect(description.slice(0, 6)).toMatchInlineSnapshot(`
        [
          {
            "available": true,
            "commit": "live",
            "key": "brush.size",
            "persistence": "brush-tools",
            "schema": {
              "exclusiveMinimum": 0,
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
      expect(size.command(6000)).toEqual({ id: 'brush.setSize', params: { size: 6000 } });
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
