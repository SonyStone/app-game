import { createEffect, createMemo, createRoot, getOwner, onCleanup, runWithOwner } from 'solid-js';
import { brushSettingDefinition, brushSettingDefinitions } from './brushSettingProperties';
import {
  bindProperty, describeProperty, describePropertyFacts, identifyProperty,
  type BoundProperty, type PropertyDescriptor, type PropertyFacts, type PropertyIdentity, type PropertyOperation, type PropertyScope,
  type PropertyValue, type PropertyWrite
} from './defineProperty';
import { createLayerProperties, layerPropertyDefinitions, type LayerPropertyOwners } from './layerProperties';
import type { ConcretePropertyAddress, LayerPropertyField } from './propertyAddress.mjs';
import { formatPropertyKey, parsePropertyKey } from './propertyKey';
import type { PropertyPath } from './propertyPath';
import { paintPropertyDefinitions, paintPropertyScope, type PaintPropertyOwners } from './scalarProperties';

/** Filters live descriptors by exact legacy keys, a layer ID, or both. */
export type PaintPropertyFilter = { readonly keys?: readonly string[]; readonly layerId?: string };

type TargetFor<Address> = Address extends { kind: 'layer' }
  ? Extract<PropertyScope, { kind: 'layerId' }>
  : typeof paintPropertyScope;

/** Creates the registry under the session's Solid owner and releases live bindings when their layers leave. */
export function createPaintProperties(owners: PaintPropertyOwners, layers: LayerPropertyOwners) {
  const { brushSize, brushOpacity, colorValue, colorBackground, viewZoom, viewAngle, viewMirrored, viewFullscreen, symmetryMode } =
    paintPropertyDefinitions;
  const handles = {
    [brushSize.address.key]: bindProperty(brushSize, owners, paintPropertyScope),
    [brushOpacity.address.key]: bindProperty(brushOpacity, owners, paintPropertyScope),
    [colorValue.address.key]: bindProperty(colorValue, owners, paintPropertyScope),
    [colorBackground.address.key]: bindProperty(colorBackground, owners, paintPropertyScope),
    [viewZoom.address.key]: bindProperty(viewZoom, owners, paintPropertyScope),
    [viewAngle.address.key]: bindProperty(viewAngle, owners, paintPropertyScope),
    [viewMirrored.address.key]: bindProperty(viewMirrored, owners, paintPropertyScope),
    [viewFullscreen.address.key]: bindProperty(viewFullscreen, owners, paintPropertyScope),
    [symmetryMode.address.key]: bindProperty(symmetryMode, owners, paintPropertyScope)
  };
  const byKey = new Map(Object.entries(handles));
  const brushSetting = createBrushSettingLookup(owners);
  const bindLayer = createLayerProperties(layers).layer;
  const { lookup: liveLayer, ids: liveLayerIds } = createLiveLayerLookup(layers, bindLayer);
  const hasLayer = (id: string) => liveLayerIds().has(id);
  const layer = (id: string) => liveLayer(id) ?? bindLayer(id);

  return {
    /**
     * Resolves a typed path to its schema, live read, UI hints, policies and write binding. Layer paths capture
     * the original ID even if the layer disappears. Dispatch `command(value)` through the operator registry.
     */
    bind<Value extends PropertyValue, Operation extends PropertyOperation, Address extends ConcretePropertyAddress>(
      path: PropertyPath<Value, Operation, Address>
    ): BoundProperty<Value, Operation, TargetFor<Address>> {
      const handle = path.kind === 'layer' ? layer(path.layerId)[path.field] : find(path);
      if (!handle) {
        throw new Error(`Unknown property "${formatPropertyKey(path)}".`);
      }

      // The path builder derives the value and operation type from the same definition used by each lookup.
      return handle as unknown as BoundProperty<Value, Operation, TargetFor<Address>>;
    },
    /** Compatibility lookup for scalar controls still using legacy keys. */
    get<Key extends keyof typeof handles>(key: Key) {
      return handles[key];
    },
    /** Shares handles for a registered setting, binding each one on first use. */
    brushSetting,
    /** Shares handles for live layers. Missing layers have uncached handles with neutral reads. */
    layer,
    /**
     * With no filter, returns the session values, brush settings, and layer templates in definition order.
     * Keys alone are deduplicated in request order. With a layer ID, exact keys filter that layer in field order.
     */
    describe({ keys, layerId }: PaintPropertyFilter = {}): (PropertyDescriptor | PropertyFacts)[] {
      if (layerId !== undefined) {
        if (!hasLayer(layerId)) {
          return [];
        }

        const descriptors = layerFields.map((field) => describeLayerField(layerId, field));
        return keys ? descriptors.filter(({ key }) => keys.includes(key)) : descriptors;
      }

      if (keys === undefined) {
        return [
          ...Object.values(handles).map((handle) => handle.describe()),
          ...brushSettingDefinitions.map((definition) => describeProperty(definition, owners, paintPropertyScope)),
          ...Object.values(layerPropertyDefinitions).map(describePropertyFacts)
        ];
      }

      return [...new Set(keys)].flatMap((key) => {
        const address = parsePropertyKey(key, hasLayer);
        const descriptor = address && describeAddress(address);
        return descriptor ? [descriptor] : [];
      });
    },
    /** Validates a wire value and prepares the same operation a bound property would send. */
    prepareWrite(addressOrKey: ConcretePropertyAddress | string, value: unknown): PropertyWrite {
      return prepareWireWrite(addressOrKey, value).intent;
    },
    /** Prepares an external write and returns the addressed property's wire identity if it is known. */
    prepareWireWrite
  };

  function prepareWireWrite(
    addressOrKey: ConcretePropertyAddress | string,
    value: unknown
  ): { intent: PropertyWrite; property?: PropertyIdentity } {
    const address = typeof addressOrKey === 'string' ? parsePropertyKey(addressOrKey, hasLayer) : addressOrKey;
    if (address?.kind === 'layer' && address.layerId !== null && !hasLayer(address.layerId)) {
      return {
        intent: prepareMissingLayerWrite(address.layerId, address.field, value),
        property: identifyProperty(address, true)
      };
    }

    const handle = address && (address.kind !== 'layer' || address.layerId !== null) ? find(address) : undefined;
    if (handle && address) {
      return { intent: handle.prepareWrite(value), property: identifyProperty(address, handle.write !== undefined) };
    }

    const key = typeof addressOrKey === 'string' ? addressOrKey : formatPropertyKey(addressOrKey);
    const template = address?.kind === 'layer' && address.layerId === null;
    return {
      intent: {
        status: 'refused',
        code: 'invalid-params',
        reason: template ? `Property "${key}" needs a concrete layer ID.` : `Unknown property "${key}".`
      },
      ...(template && { property: identifyProperty(address, true) })
    };
  }

  function describeAddress(address: NonNullable<ReturnType<typeof parsePropertyKey>>) {
    switch (address.kind) {
      case 'scalar':
        return byKey.get(address.key)?.describe();
      case 'brush-setting': {
        const setting = brushSettingDefinition(address.settingId);
        return setting && describeProperty(setting, owners, paintPropertyScope);
      }
      case 'layer':
        if (address.layerId === null) {
          return describePropertyFacts(layerPropertyDefinitions[address.field]);
        }

        return hasLayer(address.layerId) ? describeLayerField(address.layerId, address.field) : undefined;
    }
  }

  function describeLayerField(layerId: string, field: LayerPropertyField) {
    return describeProperty(layerPropertyDefinitions[field], layers, { kind: 'layerId', layerId });
  }

  function find(address: ConcretePropertyAddress) {
    switch (address.kind) {
      case 'scalar':
        return byKey.get(address.key);
      case 'brush-setting':
        return brushSetting(address.settingId);
      case 'layer':
        return liveLayer(address.layerId)?.[address.field];
    }
  }
}

/** Describes the registry's definitions without a DOM, a GPU or a Solid owner. */
export function describePaintProperties(): PropertyFacts[] {
  return [
    ...Object.values(paintPropertyDefinitions),
    ...brushSettingDefinitions,
    ...Object.values(layerPropertyDefinitions)
  ].map(describePropertyFacts);
}

function prepareMissingLayerWrite(layerId: string, field: LayerPropertyField, value: unknown): PropertyWrite {
  const { schema, write } = layerPropertyDefinitions[field];
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return { status: 'refused', code: 'invalid-params', reason: parsed.error.issues[0]?.message ?? 'Invalid value.' };
  }

  // Schema and encoder are from the same field. Only the gate and worker can settle this target.
  return { status: 'dispatch', id: write.operation.id, params: write.params({ kind: 'layerId', layerId }, parsed.data as never) };
}

function createLiveLayerLookup(layers: LayerPropertyOwners, bindLayer: ReturnType<typeof createLayerProperties>['layer']) {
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

  /** Bind a live layer's fields lazily under its own root, even from ownerless callers. */
  function lookup(layerId: string) {
    if (!ids().has(layerId)) {
      return undefined;
    }

    let entry = bound.get(layerId);
    if (!entry) {
      entry = runWithOwner(owner, () => createRoot((dispose) => ({ handles: bindLayer(layerId), dispose })));
      bound.set(layerId, entry);
    }

    return entry.handles;
  }

  return { lookup, ids };
}

const layerFields = Object.keys(layerPropertyDefinitions) as LayerPropertyField[];

/** Binds each setting under the registry's owner when first used, independent of the caller's owner. */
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
    return bindProperty(definition, owners, paintPropertyScope);
  }
}
