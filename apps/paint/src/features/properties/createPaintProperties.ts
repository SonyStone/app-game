import type { Brush } from '@app-game/paint-core/brush';
import type { Camera } from '@app-game/paint-core/camera';
import { documentOperations } from '@app-game/paint-core/operations/document';
import { paintSymmetrySchema, type PaintSymmetry } from '@app-game/paint-core/symmetry';
import { createEffect, createMemo, createRoot, getOwner, onCleanup, runWithOwner } from 'solid-js';
import { z } from 'zod';
import { maxBrushSize } from '../brush-library';
import type { createSymmetry } from '../symmetry';
import {
  bindProperty,
  describeProperty,
  describePropertyFacts,
  type PropertyDefinition,
  type PropertyDescriptor,
  type PropertyFacts,
  type PropertyScope,
  type PropertyValue
} from './defineProperty';
import { brushSettingDefinition, brushSettingDefinitions, type BrushSettingsOwner } from './brushSettingProperties';
import { createLayerProperties, layerPropertyDefinitions, type LayerPropertyOwners } from './layerProperties';

/** Filters live descriptors by exact property keys, a layer ID, or both. */
export type PaintPropertyFilter = { readonly keys?: readonly string[]; readonly layerId?: string };

/** Creates the registry under the session's Solid owner and releases live bindings when their layers leave. */
export function createPaintProperties(owners: PaintPropertyOwners, layers: LayerPropertyOwners) {
  const {
    brushSize,
    brushOpacity,
    colorValue,
    colorBackground,
    viewZoom,
    viewAngle,
    viewMirrored,
    viewFullscreen,
    symmetryMode
  } = paintPropertyDefinitions;
  const handles = {
    [brushSize.key]: bindRegistryProperty(brushSize, owners, paintPropertyScope),
    [brushOpacity.key]: bindRegistryProperty(brushOpacity, owners, paintPropertyScope),
    [colorValue.key]: bindRegistryProperty(colorValue, owners, paintPropertyScope),
    [colorBackground.key]: bindRegistryProperty(colorBackground, owners, paintPropertyScope),
    [viewZoom.key]: bindRegistryProperty(viewZoom, owners, paintPropertyScope),
    [viewAngle.key]: bindRegistryProperty(viewAngle, owners, paintPropertyScope),
    [viewMirrored.key]: bindRegistryProperty(viewMirrored, owners, paintPropertyScope),
    [viewFullscreen.key]: bindRegistryProperty(viewFullscreen, owners, paintPropertyScope),
    [symmetryMode.key]: bindRegistryProperty(symmetryMode, owners, paintPropertyScope)
  };
  const byKey = new Map(Object.entries(handles));
  const brushSetting = createBrushSettingLookup(owners);
  const { lookup: liveLayer, ids: liveLayerIds } = createLiveLayerLookup(layers);
  const missingLayer = createLayerProperties(layers).layer;

  return {
    /** Looks up a session handle by its stable property key. */
    get<Key extends keyof typeof handles>(key: Key) {
      return handles[key];
    },
    /**
     * The handle of brush setting `id`, `brush.setting[<id>]`, bound under the registry's owner on first use and then
     * shared; undefined for an ID the family lacks (see `brushSettingDefinitions`).
     */
    brushSetting,
    /** Shares handles for an existing layer. Looking up a missing layer gives uncached handles with neutral reads. */
    layer(layerId: string) {
      return liveLayer(layerId) ?? missingLayer(layerId);
    },
    /**
     * With no filter, returns live session values, the brush settings, and keyed templates. A layer ID selects that
     * layer's live values.
     * Exact keys alone can select session values, live layer values or templates in the order requested.
     * The brush settings and layer values are described from their definitions and current values, binding no handle.
     */
    describe({ keys, layerId }: PaintPropertyFilter = {}): (PropertyDescriptor | PropertyFacts)[] {
      if (layerId !== undefined) {
        if (!liveLayerIds().has(layerId)) {
          return [];
        }

        const descriptors = layerFields.map((field) => describeLayerField(layerId, field));
        return keys ? descriptors.filter(({ key }) => keys.includes(key)) : descriptors;
      }

      const templates = describeKeyedProperties();
      if (keys === undefined) {
        return [
          ...Object.values(handles).map((handle) => handle.describe()),
          ...brushSettingDefinitions.map((definition) => describeProperty(definition, owners, paintPropertyScope)),
          ...templates
        ];
      }

      return [...new Set(keys)].flatMap((key) => {
        const descriptor = describeKey(key) ?? templates.find((template) => template.key === key);
        return descriptor ? [descriptor] : [];
      });
    },
    /** Validates a value from outside the UI and returns the same write intent a bound control would send. */
    prepareWrite(key: string, value: unknown): PropertyWrite {
      const property = find(key);
      if (property) {
        return property.prepareWrite(value);
      }

      const layer = layerKey(key);
      if (layer) {
        const id = documentOperations.layer.id;
        const parsed = layerPropertyDefinitions[layer.field].schema.safeParse(value);
        if (!parsed.success) {
          return { status: 'invalid-params', id, message: parsed.error.issues[0]?.message ?? 'Invalid value.' };
        }

        // The gate and worker settle writes to deleted targets in the same order as other layer edits.
        return { status: 'dispatch', id, params: { type: 'update', id: layer.id, patch: { [layer.field]: parsed.data } } };
      }

      return { status: 'invalid-params', id: key, message: `Unknown property "${key}".` };
    }
  };

  /** Describes the live property `key` without binding a handle; undefined for a key no live property has. */
  function describeKey(key: string) {
    const scalar = byKey.get(key);
    if (scalar) {
      return scalar.describe();
    }

    const [, settingId] = /^brush\.setting\[(.*)\]$/s.exec(key) ?? [];
    const setting = settingId === undefined ? undefined : brushSettingDefinition(settingId);
    if (setting) {
      return describeProperty(setting, owners, paintPropertyScope);
    }

    const layer = layerKey(key);
    return layer && liveLayerIds().has(layer.id)
      ? describeLayerField(layer.id, layer.field)
      : undefined;
  }

  function describeLayerField(layerId: string, field: (typeof layerFields)[number]) {
    const target = { kind: 'layerId', layerId } as const;
    const { name, visible, opacity, blend, alphaLock, clipping } = layerPropertyDefinitions;
    const describe = {
      name: () => describeProperty(name, layers, target),
      visible: () => describeProperty(visible, layers, target),
      opacity: () => describeProperty(opacity, layers, target),
      blend: () => describeProperty(blend, layers, target),
      alphaLock: () => describeProperty(alphaLock, layers, target),
      clipping: () => describeProperty(clipping, layers, target)
    } satisfies Record<(typeof layerFields)[number], () => PropertyDescriptor>;
    return describe[field]();
  }

  function find(key: string) {
    const scalar = byKey.get(key);
    if (scalar) {
      return scalar;
    }

    const [, settingId] = /^brush\.setting\[(.*)\]$/s.exec(key) ?? [];
    if (settingId !== undefined) {
      return brushSetting(settingId);
    }

    const target = layerKey(key);
    return target ? liveLayer(target.id)?.[target.field] : undefined;
  }
}

/**
 * Describes every property from the definitions `createPaintProperties` binds, without owners: the session
 * properties first, then the keyed templates. A hint or availability that depends on live owners is marked dynamic.
 * Runs without a DOM, a GPU or a Solid owner.
 */
export function describePaintProperties(): PropertyFacts[] {
  return [
    ...Object.values(paintPropertyDefinitions),
    ...brushSettingDefinitions,
    ...Object.values(layerPropertyDefinitions)
  ].map(describePropertyFacts);
}

/**
 * What a write from outside the UI comes to: an operator to dispatch, a value the target already holds (`changed:
 * false`), a value the schema refuses, or a target that cannot take it now, with the reason.
 */
type PropertyWrite =
  | { status: 'dispatch'; id: string; params: unknown }
  | { status: 'ok'; changed: false }
  | { status: 'invalid-params'; id: string; message: string }
  | { status: 'disabled'; id: string; message: string };

function createLiveLayerLookup(layers: LayerPropertyOwners) {
  const owner = getOwner();
  const ids = createMemo<ReadonlySet<string>>((previous) => {
    const { nodes } = layers.state();
    if (previous?.size === nodes.length && nodes.every(({ id }) => previous.has(id))) {
      return previous;
    }

    return new Set(nodes.map(({ id }) => id));
  });
  const bound = new Map<string, { handles: ReturnType<typeof bindLayer>; dispose: () => void }>();
  createEffect(ids, (present) => {
    for (const [id, entry] of bound) {
      if (!present.has(id)) {
        entry.dispose();
        bound.delete(id);
      }
    }
  });
  onCleanup(() => bound.clear());

  /** The handles of live layer `layerId`, bound on first use; undefined for a layer the document lacks. */
  const lookup = (layerId: string) => {
    if (!ids().has(layerId)) {
      return undefined;
    }

    let entry = bound.get(layerId);
    if (!entry) {
      // First access may come from a part, a hover popover or an ownerless MCP call.
      entry = runWithOwner(owner, () => createRoot((dispose) => ({ handles: bindLayer(layerId), dispose })));
      bound.set(layerId, entry);
    }

    return entry.handles;
  };

  return { lookup, ids };

  /** Binds each of the layer's handles under its root the first time it is read, so one field costs one binding. */
  function bindLayer(layerId: string) {
    const root = getOwner();
    const target = { kind: 'layerId', layerId } as const;
    const { name, visible, opacity, blend, alphaLock, clipping } = layerPropertyDefinitions;
    const once = <Handle>(bind: () => Handle) => {
      let handle: Handle | undefined;
      return () => (handle ??= runWithOwner(root, bind) as Handle);
    };
    const handles = {
      name: once(() => bindRegistryProperty(name, layers, target)),
      visible: once(() => bindRegistryProperty(visible, layers, target)),
      opacity: once(() => bindRegistryProperty(opacity, layers, target)),
      blend: once(() => bindRegistryProperty(blend, layers, target)),
      alphaLock: once(() => bindRegistryProperty(alphaLock, layers, target)),
      clipping: once(() => bindRegistryProperty(clipping, layers, target))
    };

    return {
      get name() {
        return handles.name();
      },
      get visible() {
        return handles.visible();
      },
      get opacity() {
        return handles.opacity();
      },
      get blend() {
        return handles.blend();
      },
      get alphaLock() {
        return handles.alphaLock();
      },
      get clipping() {
        return handles.clipping();
      }
    };
  }
}

/** The fields of a layer, in the order the registry describes them. */
const layerFields = Object.keys(layerPropertyDefinitions) as (keyof typeof layerPropertyDefinitions)[];

function layerKey(key: string) {
  const [, id, field] = /^layer\[(.*)\]\.([^.]+)$/s.exec(key) ?? [];
  if (id && field && Object.hasOwn(layerPropertyDefinitions, field)) {
    return { id, field: field as (typeof layerFields)[number] };
  }
}

/** Retains the typed UI handle alongside a validated write entry point for untyped callers. */
function bindRegistryProperty<
  Key extends string,
  Scope extends PropertyScope,
  Schema extends z.ZodType<PropertyValue>,
  Owners,
  Params
>(definition: PropertyDefinition<Key, Scope, Schema, Owners, Params>, owners: Owners, scope: Scope) {
  const handle = bindProperty(definition, owners, scope);
  return {
    ...handle,
    prepareWrite(value: unknown): PropertyWrite {
      const setter = definition.write;
      if (!setter) {
        return { status: 'disabled', id: definition.key, message: 'Property is read-only.' };
      }

      const parsed = definition.schema.safeParse(value);
      if (!parsed.success) {
        return {
          status: 'invalid-params',
          id: setter.operator,
          message: parsed.error.issues[0]?.message ?? 'Invalid value.'
        };
      }

      if (!(setter.available ? setter.available(owners, scope) : handle.available())) {
        return {
          status: 'disabled', id: setter.operator,
          message: handle.rejection(parsed.data) ?? 'Property is unavailable for this target.'
        };
      }

      const rejection = handle.rejection(parsed.data);
      if (rejection !== undefined) {
        return { status: 'disabled', id: setter.operator, message: rejection };
      }

      const command = handle.command(parsed.data);
      return command ? { status: 'dispatch', ...command } : { status: 'ok', changed: false };
    }
  };
}

function describeKeyedProperties() {
  return Object.values(layerPropertyDefinitions).map(describePropertyFacts);
}

/** Binds each brush setting's handle the first time it is looked up, so a session pays only for the rows shown. */
function createBrushSettingLookup(owners: PaintPropertyOwners) {
  const owner = getOwner();
  const bound = new Map<string, ReturnType<typeof bindBrushSetting>>();

  return (id: string) => {
    const definition = brushSettingDefinition(id);
    if (!definition) {
      return undefined;
    }

    let handle = bound.get(id);
    if (!handle) {
      handle = runWithOwner(owner, () => bindBrushSetting(definition));
      bound.set(id, handle);
    }

    return handle;
  };

  function bindBrushSetting(definition: NonNullable<ReturnType<typeof brushSettingDefinition>>) {
    return bindRegistryProperty(definition, owners, paintPropertyScope);
  }
}

/** Existing session capabilities used by the scalar properties. */
export type PaintPropertyOwners = {
  tools: { brush: () => Brush; updateBrush: (patch: Partial<Brush>) => void };
  camera: { camera: () => Camera };
  symmetry: { symmetry: () => PaintSymmetry; setMode: ReturnType<typeof createSymmetry>['setMode'] };
  canUpdateSymmetry: () => boolean;
  /** Whether the editor is in full screen; see `createFullscreenToggle`. */
  fullscreen: { isActive: () => boolean };
  /** The session's one brush settings editor, which the `brush.setting[<id>]` properties read and edit. */
  brushSettings: BrushSettingsOwner;
};

/** Target shared by the session property handles and their operators. */
export const paintPropertyScope = { kind: 'session' } as const;

type PaintPropertyDefinition<Key extends string, Schema extends z.ZodType<PropertyValue>> = PropertyDefinition<
  Key,
  typeof paintPropertyScope,
  Schema,
  PaintPropertyOwners
>;

const sizeSchema = z.number().min(1);
const opacitySchema = z.number().min(0).max(1);
const colorSchema = z.string().min(1);
const zoomSchema = z.number().positive();
const angleSchema = z.number();
const mirroredSchema = z.boolean();
const fullscreenSchema = z.boolean();

/** Symmetry modes accepted by Paint's document feature and setter operator. */
export const symmetryModeSchema = paintSymmetrySchema.shape.mode;

/** Canonical schemas and owner bindings, shared by the registry and the setter operators. */
export const paintPropertyDefinitions = {
  brushSize: {
    key: 'brush.size',
    scope: 'session',
    schema: sizeSchema,
    read: (s) => s.tools.brush().size,
    write: {
      operator: 'brush.setSize',
      params: (size) => ({ size }),
      // Every control clamps to the brush's maximum; a value from outside the UI above it is refused, not clamped.
      rejects: (size, s) => {
        const max = maxBrushSize(s.tools.brush());
        return size > max ? `Brush size ${size} px is above this brush's maximum of ${max} px.` : undefined;
      },
      apply: (s, size) => s.tools.updateBrush({ size })
    },
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: {
      label: 'Size',
      short: 'Sz',
      unit: 'px',
      min: 1,
      max: (s) => maxBrushSize(s.tools.brush()),
      curve: 'log',
      format: 'integer'
    }
  } satisfies PaintPropertyDefinition<'brush.size', typeof sizeSchema>,
  brushOpacity: {
    key: 'brush.opacity',
    scope: 'session',
    schema: opacitySchema,
    read: (s) => s.tools.brush().opacity,
    write: {
      operator: 'brush.setOpacity',
      params: (opacity) => ({ opacity }),
      apply: (s, opacity) => s.tools.updateBrush({ opacity })
    },
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Opacity', short: 'Op', unit: '%', min: 1, max: 100, format: 'percent' }
  } satisfies PaintPropertyDefinition<'brush.opacity', typeof opacitySchema>,
  colorValue: {
    key: 'color.value',
    scope: 'session',
    schema: colorSchema,
    read: (s) => s.tools.brush().color,
    // `color.set` leaves only the eraser for the brush, so writing the color the brush has is still a command.
    // A picker's hue or chroma through black and white is its own intent, kept beside this value, not in it.
    write: { operator: 'color.set', params: (color) => ({ color }) },
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Color' }
  } satisfies PaintPropertyDefinition<'color.value', typeof colorSchema>,
  colorBackground: {
    key: 'color.background',
    scope: 'session',
    schema: colorSchema,
    read: (s) => s.tools.brush().backgroundColor ?? '#ffffff',
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Background color' }
  } satisfies PaintPropertyDefinition<'color.background', typeof colorSchema>,
  viewZoom: {
    key: 'view.zoom',
    scope: 'session',
    schema: zoomSchema,
    read: (s) => s.camera.camera().zoom,
    persistence: 'document',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Zoom', unit: '%', format: 'percent' }
  } satisfies PaintPropertyDefinition<'view.zoom', typeof zoomSchema>,
  viewAngle: {
    key: 'view.angle',
    scope: 'session',
    schema: angleSchema,
    read: (s) => s.camera.camera().angle,
    persistence: 'document',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Rotation', unit: '°', format: 'degrees' }
  } satisfies PaintPropertyDefinition<'view.angle', typeof angleSchema>,
  viewMirrored: {
    key: 'view.mirrored',
    scope: 'session',
    schema: mirroredSchema,
    read: (s) => s.camera.camera().mirrored,
    persistence: 'document',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Mirror canvas view' }
  } satisfies PaintPropertyDefinition<'view.mirrored', typeof mirroredSchema>,
  viewFullscreen: {
    key: 'view.fullscreen',
    scope: 'session',
    schema: fullscreenSchema,
    // Read-only: the browser enters full screen only from a user gesture, which `view.toggleFullscreen` answers.
    read: (s) => s.fullscreen.isActive(),
    persistence: 'session',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Full screen' }
  } satisfies PaintPropertyDefinition<'view.fullscreen', typeof fullscreenSchema>,
  symmetryMode: {
    key: 'symmetry.mode',
    scope: 'session',
    schema: symmetryModeSchema,
    read: (s) => s.symmetry.symmetry().mode,
    available: (s, _scope) => s.canUpdateSymmetry(),
    write: {
      operator: 'symmetry.setMode',
      params: (mode) => ({ mode }),
      apply: (s, mode) => s.symmetry.setMode(mode, s.camera.camera())
    },
    persistence: 'document',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Symmetry' }
  } satisfies PaintPropertyDefinition<'symmetry.mode', typeof symmetryModeSchema>
};
