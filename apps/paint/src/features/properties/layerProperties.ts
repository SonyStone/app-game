import { propertyOperations } from './propertyOperations';
import { layerBlendSchema, layerOpacitySchema } from '@app-game/paint-core/operations/layers';
import type { LayerInfo } from '@app-game/paint-core/document';
import { getOwner, runWithOwner } from 'solid-js';
import { z } from 'zod';
import type { LayerPropertyField } from './propertyAddress.mjs';
import { bindProperty, propertyNumberBounds, type PropertyDefinition, type PropertyScope, type PropertyValue } from './defineProperty';

/**
 * The layer properties keyed by layer: `layer[id].name`, `.visible`, `.opacity`, `.fill`, `.blend`, `.alphaLock` and
 * `.clipping`. Each handle captures its layer ID when it is created, so an edit that began on one layer stays on it
 * if the selection moves. Writes are `layer.action` updates, one document undo step each.
 *
 * Create once under the caller's Solid owner; `layer(id)` hands out handles for one layer, each created on first use but
 * bound under the owner that called `layer(id)`, so it lives as long as that owner whoever reads it first and a caller
 * that needs one property of many layers creates only that one.
 */
export function createLayerProperties(owners: LayerPropertyOwners) {
  return {
    /** Binds the properties of layer or folder `layerId`. Reads fall back to neutral values once it is gone. */
    layer(layerId: string) {
      const target = { kind: 'layerId', layerId } as const;
      const definitions = layerPropertyDefinitions;
      const owner = getOwner();
      const once = <Handle>(bind: () => Handle) => lazily(() => runWithOwner(owner, bind) as Handle);
      const name = once(() => bindProperty(definitions.name, owners, target));
      const visible = once(() => bindProperty(definitions.visible, owners, target));
      const opacity = once(() => bindProperty(definitions.opacity, owners, target));
      const fill = once(() => bindProperty(definitions.fill, owners, target));
      const blend = once(() => bindProperty(definitions.blend, owners, target));
      const alphaLock = once(() => bindProperty(definitions.alphaLock, owners, target));
      const clipping = once(() => bindProperty(definitions.clipping, owners, target));

      return {
        get name() {
          return name();
        },
        get visible() {
          return visible();
        },
        get opacity() {
          return opacity();
        },
        get fill() {
          return fill();
        },
        get blend() {
          return blend();
        },
        get alphaLock() {
          return alphaLock();
        },
        get clipping() {
          return clipping();
        }
      };
    }
  };
}

/** The drawing's layer tree, as the engine reports it. */
export type LayerPropertyOwners = {
  state: () => { readonly nodes: readonly LayerInfo[] };
};

/** Blend modes accepted by raster layers and folders; `pass-through` is a folder's only. */
export { layerBlendSchema } from '@app-game/paint-core/operations/layers';

type LayerTarget = Extract<PropertyScope, { kind: 'layerId' }>;

type LayerPropertyDefinition<Field extends LayerPropertyField, Schema extends z.ZodType<PropertyValue>> = PropertyDefinition<
  { kind: 'layer'; layerId: null; field: Field },
  LayerTarget,
  Schema,
  LayerPropertyOwners,
  typeof propertyOperations.layer
>;

/** The `layer.action` input of one property edit. */
type LayerUpdate = Extract<z.input<typeof propertyOperations.layer.params>, { type: 'update' }>;

const nameSchema = z.string().trim().min(1);
const visibleSchema = z.boolean();
const alphaLockSchema = z.boolean();
const clippingSchema = z.boolean();
const opacityFormat = 'percent';

/** Canonical schemas and owner bindings of the keyed layer properties; the registry describes them as templates. */
export const layerPropertyDefinitions = {
  name: {
    address: { kind: 'layer', layerId: null, field: 'name' },
    schema: nameSchema,
    read: (s, target) => nodeOf(s, target)?.name ?? '',
    available: (s, target) => !!nodeOf(s, target),
    write: {
      operation: propertyOperations.layer,
      params: ({ layerId }, name) => update(layerId, { name: name.trim() }),
      rejects: (name, s, target) =>
        missing(name, s, target) ?? (name.trim() === '' ? 'A layer name cannot be blank.' : undefined),
      isNoop: (name, current) => name.trim() === current
    },
    persistence: 'document',
    undo: 'document-step',
    commit: 'on-release',
    ui: { label: 'Name' }
  } satisfies LayerPropertyDefinition<'name', typeof nameSchema>,
  visible: {
    address: { kind: 'layer', layerId: null, field: 'visible' },
    schema: visibleSchema,
    read: (s, target) => nodeOf(s, target)?.visible ?? false,
    available: (s, target) => !!nodeOf(s, target),
    write: {
      operation: propertyOperations.layer,
      params: ({ layerId }, visible) => update(layerId, { visible }),
      rejects: missing,
      isNoop: (visible, current) => visible === current
    },
    persistence: 'document',
    undo: 'document-step',
    commit: 'live',
    ui: { label: 'Visible' }
  } satisfies LayerPropertyDefinition<'visible', typeof visibleSchema>,
  opacity: {
    address: { kind: 'layer', layerId: null, field: 'opacity' },
    schema: layerOpacitySchema,
    read: (s, target) => nodeOf(s, target)?.opacity ?? 1,
    available: (s, target) => !!nodeOf(s, target),
    unavailableReason: ({ layerId }) => `Layer ${layerId} does not exist.`,
    write: {
      operation: propertyOperations.layer,
      // The dispatcher and worker own validation and settlement, including deleted targets and unchanged values.
      params: ({ layerId }, opacity) => update(layerId, { opacity })
    },
    persistence: 'document',
    undo: 'document-step',
    commit: 'on-release',
    ui: { label: 'Opacity', unit: '%', format: opacityFormat, ...propertyNumberBounds(layerOpacitySchema, opacityFormat) }
  } satisfies LayerPropertyDefinition<'opacity', typeof layerOpacitySchema>,
  fill: {
    address: { kind: 'layer', layerId: null, field: 'fill' },
    schema: layerOpacitySchema,
    read: (s, target) => nodeOf(s, target)?.fill ?? 1,
    available: (s, target) => !!nodeOf(s, target),
    unavailableReason: ({ layerId }) => `Layer ${layerId} does not exist.`,
    write: {
      operation: propertyOperations.layer,
      params: ({ layerId }, fill) => update(layerId, { fill })
    },
    persistence: 'document',
    undo: 'document-step',
    commit: 'on-release',
    ui: { label: 'Fill', unit: '%', format: opacityFormat, ...propertyNumberBounds(layerOpacitySchema, opacityFormat) }
  } satisfies LayerPropertyDefinition<'fill', typeof layerOpacitySchema>,
  blend: {
    address: { kind: 'layer', layerId: null, field: 'blend' },
    schema: layerBlendSchema,
    read: (s, target) => nodeOf(s, target)?.blend ?? 'normal',
    available: (s, target) => !!nodeOf(s, target),
    write: {
      operation: propertyOperations.layer,
      params: ({ layerId }, blend) => update(layerId, { blend }),
      // Pass Through is a folder's only; the engine rejects it on a raster layer.
      rejects: (blend, s, target) =>
        missing(blend, s, target) ??
        (blend === 'pass-through' && nodeOf(s, target)?.kind !== 'group' ? 'Pass Through is a folder blend mode.' : undefined),
      isNoop: (blend, current) => blend === current
    },
    persistence: 'document',
    undo: 'document-step',
    commit: 'live',
    ui: { label: 'Blend mode' }
  } satisfies LayerPropertyDefinition<'blend', typeof layerBlendSchema>,
  alphaLock: {
    address: { kind: 'layer', layerId: null, field: 'alphaLock' },
    schema: alphaLockSchema,
    read: (s, target) => {
      const node = nodeOf(s, target);
      return node?.kind === 'raster' && !!node.alphaLock;
    },
    available: (s, target) => nodeOf(s, target)?.kind === 'raster',
    write: {
      operation: propertyOperations.layer,
      params: ({ layerId }, alphaLock) => update(layerId, { alphaLock }),
      rejects: notRaster('locked'),
      isNoop: (alphaLock, current) => alphaLock === current
    },
    persistence: 'document',
    undo: 'document-step',
    commit: 'live',
    ui: { label: 'Lock transparent pixels' }
  } satisfies LayerPropertyDefinition<'alphaLock', typeof alphaLockSchema>,
  clipping: {
    address: { kind: 'layer', layerId: null, field: 'clipping' },
    schema: clippingSchema,
    read: (s, target) => !!nodeOf(s, target)?.clipping,
    available: (s, target) => nodeOf(s, target)?.kind === 'raster',
    write: {
      operation: propertyOperations.layer,
      params: ({ layerId }, clipping) => update(layerId, { clipping }),
      rejects: notRaster('clipped'),
      isNoop: (clipping, current) => clipping === current
    },
    persistence: 'document',
    undo: 'document-step',
    commit: 'live',
    ui: { label: 'Clip to layer below' }
  } satisfies LayerPropertyDefinition<'clipping', typeof clippingSchema>
};

/** Runs `bind` on the first call and keeps its result. */
function lazily<Handle>(bind: () => Handle) {
  let handle: Handle | undefined;
  return () => (handle ??= bind());
}

function nodeOf(owners: LayerPropertyOwners, { layerId }: LayerTarget) {
  return owners.state().nodes.find((node) => node.id === layerId);
}

/** Why a write to a layer that is gone cannot apply; a `rejects` binding. */
function missing(_value: unknown, owners: LayerPropertyOwners, target: LayerTarget) {
  return nodeOf(owners, target) ? undefined : `Layer ${target.layerId} does not exist.`;
}

/** Rejects a write to anything but a raster layer, as a folder cannot be locked or clipped. */
function notRaster(verb: string) {
  return (_value: boolean, owners: LayerPropertyOwners, target: LayerTarget) =>
    missing(_value, owners, target) ?? (nodeOf(owners, target)?.kind === 'raster' ? undefined : `A folder cannot be ${verb}.`);
}

function update(id: string, patch: LayerUpdate['patch']): LayerUpdate {
  return { type: 'update', id, patch };
}
