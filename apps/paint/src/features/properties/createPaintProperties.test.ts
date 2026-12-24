// @vitest-environment jsdom
import { documentOperations } from '@app-game/paint-core/operations/document';
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import { createDocument } from '@app-game/paint-core/document';
import { identityPressureCurve, type PressureCurve } from '@app-game/paint-core/pressureCurve';
import { defaultPaintSymmetry } from '@app-game/paint-core/symmetry';
import { createEffect, createRoot, createSignal, flush } from 'solid-js';
import { expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { getBrushSetting } from '../brush-editor';
import { createLayerProperties } from './layerProperties';
import type { BrushSettingOption } from './brushSettingRules';
import { colorChannel } from './colorChannel';
import { path } from './propertyPath';
import { formatPropertyKey, parsePropertyKey } from './propertyKey';
import { brushSettingDefinitions } from './brushSettingProperties';
import { createPaintProperties } from './createPaintProperties';
import { bindProperty, type PropertyDefinition } from './defineProperty';

it('keeps both held layer bindings live through delete, undo and a later edit', () => {
  const document = createDocument();
  const id = document.activeId;
  const key = `layer[${id}].opacity`;
  const [state, setState] = createSignal(document.state());
  const observeBound = vi.fn();
  const observeKeyed = vi.fn();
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
    const { bound, keyed, release } = createRoot((release) => {
      const bound = properties.bind(path.layer(id).opacity);
      const keyed = properties.bind(path.layer(id).opacity);
      createEffect(bound.read, observeBound);
      createEffect(keyed.read, observeKeyed);
      return { bound, keyed, release };
    });

    try {
      expect([bound.read(), keyed.read()]).toEqual([1, 1]);
      document.changeLayer({ type: 'update', id, patch: { opacity: 0.5 } });
      setState(document.state());
      flush();
      expect([bound.read(), keyed.read()]).toEqual([0.5, 0.5]);

      document.changeLayer({ type: 'add' });
      document.changeLayer({ type: 'delete', id });
      setState(document.state());
      flush();
      expect([bound.read(), keyed.read()]).toEqual([1, 1]);
      expect(keyed.describe().available).toBe(false);
      expect(keyed.rejection(0.5)).toBe(`Layer ${id} does not exist.`);
      expect(properties.prepareWrite(key, -1)).toMatchObject({ status: 'refused', code: 'invalid-params' });
      expect(properties.prepareWrite(key, 0.5)).toEqual({
        status: 'dispatch', id: 'layer.action', params: { type: 'update', id, patch: { opacity: 0.5 } }
      });

      document.undo();
      setState(document.state());
      flush();
      expect([bound.read(), keyed.read()]).toEqual([0.5, 0.5]);
      expect(properties.describe({ layerId: id, keys: [key] })).toMatchObject([{ key, value: 0.5 }]);

      document.changeLayer({ type: 'update', id, patch: { opacity: 0.25 } });
      setState(document.state());
      flush();
      expect([bound.read(), keyed.read()]).toEqual([0.25, 0.25]);
      expect(observeBound.mock.lastCall?.[0]).toBe(0.25);
      expect(observeKeyed.mock.lastCall?.[0]).toBe(0.25);
    } finally {
      release();
    }
  } finally {
    dispose();
  }
});

it('binds typed paths to schema values, exact operation parameters and display conversions', () => {
  createRoot((dispose) => {
    try {
      const document = createDocument();
      const properties = createPaintProperties(owners(), { state: document.state });
      const size = properties.bind(path.brush.size);
      const zoom = properties.bind(path.view.zoom);
      const angle = properties.bind(path.view.angle);
      const layer = properties.bind(path.layer(document.activeId).opacity);
      const projected = properties.bind(size.available() ? path.brush.size : path.layer(document.activeId).name);
      const flow = getBrushSetting('flow');
      const toggle = getBrushSetting('catch-up');
      const choice = getBrushSetting('color-mixing');
      if (flow?.kind !== 'number' || toggle?.kind !== 'toggle' || choice?.kind !== 'choice') {
        throw new Error('Expected studio setting rows of all three kinds.');
      }

      const numeric = properties.bind(path.brush.setting(flow));
      const boolean = properties.bind(path.brush.setting(toggle));
      const options = [{ value: 'linear', label: 'Smooth color' }, { value: 'classic', label: 'Classic' }] as const;
      expect(choice.options).toEqual(options);
      const text = properties.bind(path.brush.setting({ ...choice, options }));
      expectTypeOf<ReturnType<typeof projected.read>>().toEqualTypeOf<string | number>();
      expectTypeOf(size.read).returns.toEqualTypeOf<number>();
      expectTypeOf(size.write!.params).returns.toEqualTypeOf<{ size: number }>();
      expectTypeOf(numeric.command).parameter(0).toEqualTypeOf<number>();
      expectTypeOf(boolean.command).parameter(0).toEqualTypeOf<boolean>();
      expectTypeOf(text.command).parameter(0).toEqualTypeOf<'linear' | 'classic'>();
      expect(text.schema.safeParse('bogus').success).toBe(false);

      const rows = brushSettingDefinitions.map(({ setting }) => properties.bindBrushSetting(setting));
      for (const row of rows) {
        switch (row.kind) {
          case 'number':
            expectTypeOf(row.property.command).parameter(0).toEqualTypeOf<number>();
            break;
          case 'toggle':
            expectTypeOf(row.property.command).parameter(0).toEqualTypeOf<boolean>();
            break;
          case 'choice': {
            expectTypeOf(row.property.command).parameter(0).toEqualTypeOf<BrushSettingOption>();
            const option = row.property.read();
            expect(row.property.schema.parse(option)).toBe(option);
            expect(row.property.schema.safeParse('bogus').success).toBe(false);
            break;
          }
        }
      }

      for (const key of ['size', 'opacity'] as const) {
        expect(() => path.brush.setting(getBrushSetting(key)!)).toThrow(`Use path.brush.${key}`);
      }

      expect(size).toBe(properties.bind(path.brush.size));
      expect(numeric).toBe(properties.bind(path.brush.setting(flow)));
      expect(numeric.ui()).toMatchObject({ step: 1, unit: '%' });
      expect(text.ui()?.options).toEqual(choice.options);
      expect(zoom.write).toBeUndefined();
      expect(zoom.display.toDisplay(1.5)).toBe(150);
      expect(angle.display.fromDisplay(180)).toBe(Math.PI);
      expect(layer.display.toDisplay(0.437)).toBe(43.7);
      expect(layer.display.fromDisplay(43.7)).toBeCloseTo(0.437);
      expect(layer.display.format(0.437)).toBe('44%');
      expect(layer.schema.safeParse(1.5).success).toBe(false);
      expect(layer).toMatchObject({ persistence: 'document', undo: 'document-step', commit: 'on-release' });
      expect(layer.write?.operation).toBe(documentOperations.layer);
      expect(layer.write?.params(layer.target, 0.437)).toEqual({
        type: 'update', id: document.activeId, patch: { opacity: 0.437 }
      });
    } finally {
      dispose();
    }
  });
});

it('preserves literal IDs, the request order and precedence of a live layer called id', () => {
  const document = createDocument();
  const literalId = 'a].name[$&]\n';
  const [state, setState] = createSignal({
    nodes: [{ ...document.state().nodes[0]!, id: 'id' }, { ...document.state().nodes[0]!, id: literalId }]
  }, { ownedWrite: true });
  createRoot((dispose) => {
    try {
      const properties = createPaintProperties(owners(), { state });
      const literal = path.layer(literalId).name;
      const key = formatPropertyKey(literal);
      expect(key).toBe(`layer[${literalId}].name`);
      expect(parsePropertyKey(key)).toEqual(literal);
      const setting = { kind: 'brush-setting', settingId: literalId } as const;
      expect(parsePropertyKey(formatPropertyKey(setting))).toEqual(setting);

      expect(properties.describe({ keys: [key, 'view.zoom', key, 'layer[id].opacity', 'layer[].name', 'unknown'] }))
        .toMatchObject([
          { key, path: literal, value: expect.any(String) },
          { key: 'view.zoom' },
          { key: 'layer[id].opacity', path: path.layer('id').opacity, value: 1 }
        ]);
      expect(properties.describe({ layerId: literalId, keys: [formatPropertyKey(path.layer(literalId).visible), key, key] })
        .map(({ path }) => path)).toEqual([literal, path.layer(literalId).visible]);
      expect(properties.prepareWrite('layer[id].opacity', 0.4).status).toBe('dispatch');
      const idDescriptors = properties.describe().filter((descriptor) => descriptor.key.startsWith('layer[id].'));
      expect(idDescriptors).toEqual(properties.describe({ layerId: 'id' }));
      expect(idDescriptors).toHaveLength(7);
      setState({ nodes: [] });
      flush();

      expect(properties.describe({ keys: ['layer[id].opacity'] })).toMatchObject([{
        path: { kind: 'layer', layerId: null, field: 'opacity' },
        capabilities: { requiresTarget: true, writable: true }
      }]);
      expect(properties.prepareWrite('layer[id].opacity', 0.4)).toMatchObject({ status: 'refused', code: 'invalid-params' });
      expect(properties.prepareWrite(path.layer('id').opacity, 0.4)).toMatchObject({
        status: 'dispatch', id: 'layer.action', params: { id: 'id', patch: { opacity: 0.4 } }
      });
    } finally {
      dispose();
    }
  });
});

it('previews an on-release edit locally before committing one operation to its original layer', () => {
  const document = createDocument();
  const id = document.activeId;
  const [state, setState] = createSignal(document.state());
  const { opacity, dispose } = createRoot((dispose) => {
    const properties = createPaintProperties(owners(), { state });
    return { opacity: properties.bind(path.layer(id).opacity), dispose };
  });
  const sent: { id: string; params: unknown }[] = [];
  const send = (command: (typeof sent)[number]) => sent.push(command);

  try {
    const drag = opacity.begin!(send);
    const otherControl = opacity.begin!(send);
    drag.preview(0.8);
    drag.preview(0.7);
    flush();
    expect([drag.read(), otherControl.read(), opacity.read()]).toEqual([0.7, 1, 1]);
    expect(sent).toEqual([]);
    document.changeLayer({ type: 'add' });
    setState(document.state());
    flush();
    expect(document.activeId).not.toBe(id);

    // Release can follow the last preview in the same event, before its signal flushes.
    drag.preview(0.4);
    drag.commit();
    drag.commit();
    expect(sent).toEqual([{ id: 'layer.action', params: { type: 'update', id, patch: { opacity: 0.4 } } }]);
    document.changeLayer(sent[0]!.params as Parameters<typeof document.changeLayer>[0]);
    setState(document.state());
    flush();
    expect([drag.read(), opacity.read()]).toEqual([0.4, 0.4]);

    otherControl.preview(0.2);
    otherControl.cancel();
    otherControl.commit();
    flush();
    expect(otherControl.read()).toBe(0.4);
    const unchanged = opacity.begin!(send);
    unchanged.preview(0.4);
    unchanged.commit();
    expect(sent).toHaveLength(1);

    document.undo();
    setState(document.state());
    flush();
    expect(opacity.read()).toBe(1);
    expect(document.state().nodes).toHaveLength(2);
  } finally {
    dispose();
  }
});

it('dispatches each preview of a live edit and writes the start value back on cancel', () => {
  const { size, dispose } = createRoot((dispose) => {
    const properties = createPaintProperties(owners(), { state: () => ({ nodes: [] }) });
    return { size: properties.bind(path.brush.size), dispose };
  });
  const sent: { id: string; params: unknown }[] = [];

  try {
    const start = size.read();
    const drag = size.begin!((command) => sent.push(command));
    drag.preview(start + 4);
    drag.preview(start + 8);
    drag.cancel();
    drag.preview(start + 12);
    expect(sent.map(({ params }) => params)).toEqual([{ size: start + 4 }, { size: start + 8 }, { size: start }]);

    const kept = size.begin!((command) => sent.push(command));
    kept.preview(start + 2);
    kept.commit();
    kept.cancel();
    expect(sent.map(({ params }) => params).slice(3)).toEqual([{ size: start + 2 }]);
  } finally {
    dispose();
  }
});

it('binds the device pressure curve to the existing pen.saveCurve schema and operator', () => {
  createRoot((dispose) => {
    try {
      const [calibration, setCalibration] = createSignal<{ curve: PressureCurve } | undefined>(undefined, { ownedWrite: true });
      const properties = createPaintProperties({ ...owners(), pressureCalibration: { calibration } }, { state: () => ({ nodes: [] }) });
      const curve = properties.bind(path.pen.pressureCurve);
      const next = { points: [{ x: 0, y: 0 }, { x: 0.4, y: 0.6 }, { x: 1, y: 1 }] } as const;
      expectTypeOf(curve.read).returns.toEqualTypeOf<PressureCurve>();
      expect(curve.read()).toEqual(identityPressureCurve);
      expect(curve.available()).toBe(true);
      expect(curve.persistence).toBe('device');
      expect(properties.describe().some(({ key }) => key === path.pen.pressureCurve.key)).toBe(false);
      expect(properties.describe({ keys: [path.pen.pressureCurve.key] })).toMatchObject([
        { key: path.pen.pressureCurve.key, value: identityPressureCurve, writeOperator: 'pen.saveCurve', persistence: 'device' }
      ]);
      expect(curve.command(next)).toEqual({ id: 'pen.saveCurve', params: { curve: next } });
      expect(curve.schema.safeParse({ points: [{ x: 0, y: 0 }] }).success).toBe(false);
      expect(properties.prepareWrite(path.pen.pressureCurve, next)).toMatchObject({
        status: 'dispatch', id: 'pen.saveCurve', params: { curve: next }
      });
      setCalibration({ curve: next });
      flush();
      expect(curve.read()).toEqual(next);
    } finally {
      dispose();
    }
  });
});

it('projects foreground channels while keeping picker intent through black and white', () => {
  createRoot((dispose) => {
    try {
      const [brush, setBrush] = createSignal({ ...defaultBrush(), color: '#ff0000' }, { ownedWrite: true });
      const properties = createPaintProperties({ ...owners(), tools: { brush, updateBrush: vi.fn() } }, { state: () => ({ nodes: [] }) });
      const color = properties.bind(path.color.value);
      const hue = colorChannel.hsv(color, 'h');
      expect(hue.read()).toBe(0);
      expect(hue.compose(120)).toEqual({ color: '#00ff00', intent: { h: 120, s: 1, v: 1 } });
      expect(color.command(hue.compose(240).color)).toEqual({ id: 'color.set', params: { color: '#0000ff' } });

      setBrush({ ...brush(), color: '#000000' });
      flush();
      const black = colorChannel.hsv(color, 'h', () => ({ h: 120, s: 1, v: 0 })).compose(240);
      expect(black.color).toBe('#000000');
      expect(colorChannel.hsv(color, 'v', () => black.intent).compose(1).color).toBe('#0000ff');

      const chroma = colorChannel.oklch(color, 'c', () => ({ l: 0, s: 0.25, h: 240 }));
      expect(chroma.read()).toBe(0.25);
      const dark = chroma.compose(0.7);
      expect(dark.color).toBe('#000000');
      const lightness = colorChannel.oklch(color, 'l', () => dark.intent);
      const white = lightness.compose(1);
      expect(white).toEqual({ color: '#ffffff', intent: { l: 1, s: 0.7, h: 240 } });
      setBrush({ ...brush(), color: white.color });
      flush();
      const wheelHue = colorChannel.oklch(color, 'h', () => white.intent);
      expect(wheelHue.read()).toBe(240);
      expect(wheelHue.compose(-30)).toEqual({ color: '#ffffff', intent: { l: 1, s: 0.7, h: 330 } });
    } finally {
      dispose();
    }
  });
});

it('describes the session properties, brush settings and keyed templates in stable JSON order', () => {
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
      const firstSetting = 9;
      const settingsEnd = firstSetting + brushSettingDefinitions.length;
      // The brush settings follow the session values: without a brush document they read neutral and are unavailable.
      const settings = description.slice(firstSetting, settingsEnd);
      expect(settings.map((entry) => entry.key)).toEqual(brushSettingDefinitions.map(({ address }) => formatPropertyKey(address)));
      expect(settings.every((entry) => 'value' in entry && entry.available === false)).toBe(true);
      expect(description.slice(settingsEnd).map((entry) => entry.key)).toEqual([
        'layer[id].name',
        'layer[id].visible',
        'layer[id].opacity',
        'layer[id].fill',
        'layer[id].blend',
        'layer[id].alphaLock',
        'layer[id].clipping'
      ]);
      expect(
        description.slice(settingsEnd).every((entry) => !('value' in entry) && entry.scope.kind === 'layerId')
      ).toBe(true);
      expect(description.slice(0, firstSetting)).toMatchInlineSnapshot(`
        [
          {
            "available": true,
            "capabilities": {
              "requiresTarget": false,
              "writable": true,
            },
            "commit": "live",
            "key": "brush.size",
            "path": {
              "key": "brush.size",
              "kind": "scalar",
            },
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
            "capabilities": {
              "requiresTarget": false,
              "writable": true,
            },
            "commit": "live",
            "key": "brush.opacity",
            "path": {
              "key": "brush.opacity",
              "kind": "scalar",
            },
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
              "displayScale": 100,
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
            "capabilities": {
              "requiresTarget": false,
              "writable": true,
            },
            "commit": "live",
            "key": "color.value",
            "path": {
              "key": "color.value",
              "kind": "scalar",
            },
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
            "capabilities": {
              "requiresTarget": false,
              "writable": false,
            },
            "commit": "live",
            "key": "color.background",
            "path": {
              "key": "color.background",
              "kind": "scalar",
            },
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
            "capabilities": {
              "requiresTarget": false,
              "writable": false,
            },
            "commit": "live",
            "key": "view.zoom",
            "path": {
              "key": "view.zoom",
              "kind": "scalar",
            },
            "persistence": "document",
            "schema": {
              "exclusiveMinimum": 0,
              "type": "number",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "displayScale": 100,
              "format": "percent",
              "label": "Zoom",
              "unit": "%",
            },
            "undo": "none",
            "value": 2,
          },
          {
            "available": true,
            "capabilities": {
              "requiresTarget": false,
              "writable": false,
            },
            "commit": "live",
            "key": "view.angle",
            "path": {
              "key": "view.angle",
              "kind": "scalar",
            },
            "persistence": "document",
            "schema": {
              "type": "number",
            },
            "scope": {
              "kind": "session",
            },
            "ui": {
              "displayScale": 57.29577951308232,
              "format": "degrees",
              "label": "Rotation",
              "unit": "°",
            },
            "undo": "none",
            "value": 0.4,
          },
          {
            "available": true,
            "capabilities": {
              "requiresTarget": false,
              "writable": false,
            },
            "commit": "live",
            "key": "view.mirrored",
            "path": {
              "key": "view.mirrored",
              "kind": "scalar",
            },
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
            "capabilities": {
              "requiresTarget": false,
              "writable": false,
            },
            "commit": "live",
            "key": "view.fullscreen",
            "path": {
              "key": "view.fullscreen",
              "kind": "scalar",
            },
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
            "capabilities": {
              "requiresTarget": false,
              "writable": true,
            },
            "commit": "live",
            "key": "symmetry.mode",
            "path": {
              "key": "symmetry.mode",
              "kind": "scalar",
            },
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

      const size = properties.bind(path.brush.size);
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
      expect(properties.bind(path.view.mirrored).describe()).toMatchObject({ value: true });
      expect(properties.bind(path.view.mirrored).command(false)).toBeUndefined();
      expect(properties.bind(path.symmetry.mode).describe()).toMatchObject({ available: true });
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
        address: { kind: 'layer', layerId: null, field: 'opacity' },
        schema,
        read: (values, { layerId }) => values[layerId] ?? 1,
        write: {
          operation: documentOperations.opacity,
          params: ({ layerId }, opacity) => ({ id: layerId, opacity })
        },
        persistence: 'document',
        undo: 'document-step',
        commit: 'on-release'
      } satisfies PropertyDefinition<
        { kind: 'layer'; layerId: null; field: 'opacity' },
        { kind: 'layerId'; layerId: string },
        typeof schema,
        Record<string, number>,
        typeof documentOperations.opacity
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
      expect(properties.prepareWrite(`layer[${id}].blend`, 'glow')).toMatchObject({ status: 'refused', code: 'invalid-params' });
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
      const layer = createLayerProperties({ state: read }).layer(id);
      expect(layer.opacity.read()).toBe(1);
      const reads = read.mock.calls.length;
      expect(layer.opacity).toBe(layer.opacity);
      expect(read.mock.calls.length).toBe(reads);
      expect(layer.visible.read()).toBe(true);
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

it('keeps retained brush rows idle until observed and stops observing on unmount', () => {
  createRoot((dispose) => {
    try {
      const [brushRevision, setBrushRevision] = createSignal(0, { ownedWrite: true });
      const view = vi.fn(() => void brushRevision());
      const fixture = owners();
      const properties = createPaintProperties({
        ...fixture, brushSettings: { ...fixture.brushSettings, view }
      }, { state: () => ({ nodes: [] }) });
      const rows = brushSettingDefinitions.map(({ setting }) => properties.bindBrushSetting(setting));
      const update = () => {
        view.mockClear();
        setBrushRevision((revision) => revision + 1);
        flush();
      };

      expect(rows).toHaveLength(134);
      expect(view).not.toHaveBeenCalled();
      update();
      expect(view).not.toHaveBeenCalled();
      const flow = properties.bindBrushSetting(getBrushSetting('flow')!).property;
      const unmount = createRoot((disposeRow) => {
        createEffect(() => [flow.read(), flow.ui()], () => {});
        return disposeRow;
      });
      flush();
      update();
      expect(view).toHaveBeenCalledTimes(3);
      unmount();
      update();
      expect(view).not.toHaveBeenCalled();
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
