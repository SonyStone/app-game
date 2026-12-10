import { getOwner, runWithOwner } from 'solid-js';
import type { BrushSetting } from '../brush-editor';
import { brushSettingDefinition, brushSettingDefinitions } from './brushSettingProperties';
import {
  bindProperty, describeProperty, describePropertyFacts, identifyProperty,
  type PropertyDescriptor, type PropertyFacts, type PropertyIdentity, type PropertyPolicy,
  type PropertyValue, type PropertyWrite
} from './defineProperty';
import { createLayerProperties, layerPropertyDefinitions, type LayerPropertyOwners } from './layerProperties';
import type { ConcretePropertyAddress, LayerPropertyField } from './propertyAddress.mjs';
import { formatPropertyKey, parsePropertyKey } from './propertyKey';
import { path, type BoundPropertyPath, type BrushSettingPath, type PropertyPath } from './propertyPath';
import { paintPropertyDefinitions, paintPropertyScope, type PaintPropertyOwners } from './scalarProperties';

/** Filters live descriptors by exact legacy keys, a layer ID, or both. */
export type PaintPropertyFilter = { readonly keys?: readonly string[]; readonly layerId?: string };

/** The binding for a studio row. Narrow `kind` before using the property's typed read or command. */
export type BoundBrushSetting<Setting extends BrushSetting = BrushSetting> = Setting extends BrushSetting
  ? { readonly kind: Setting['kind']; readonly property: BoundPropertyPath<BrushSettingPath<Setting>> }
  : never;

/** Creates the session property registry. Layer handles belong to the owner that binds them. */
export function createPaintProperties(owners: PaintPropertyOwners, layers: LayerPropertyOwners) {
  const {
    brushSize, brushOpacity, colorValue, colorBackground, viewZoom, viewAngle, viewMirrored, viewFullscreen,
    symmetryMode, pressureCurve
  } = paintPropertyDefinitions;
  const handles = {
    [brushSize.address.key]: bindProperty(brushSize, owners, paintPropertyScope),
    [brushOpacity.address.key]: bindProperty(brushOpacity, owners, paintPropertyScope),
    [colorValue.address.key]: bindProperty(colorValue, owners, paintPropertyScope),
    [colorBackground.address.key]: bindProperty(colorBackground, owners, paintPropertyScope),
    [viewZoom.address.key]: bindProperty(viewZoom, owners, paintPropertyScope),
    [viewAngle.address.key]: bindProperty(viewAngle, owners, paintPropertyScope),
    [viewMirrored.address.key]: bindProperty(viewMirrored, owners, paintPropertyScope),
    [viewFullscreen.address.key]: bindProperty(viewFullscreen, owners, paintPropertyScope),
    [symmetryMode.address.key]: bindProperty(symmetryMode, owners, paintPropertyScope),
    [pressureCurve.address.key]: bindProperty(pressureCurve, owners, paintPropertyScope)
  };
  const byKey = new Map(Object.entries(handles));
  const brushSetting = createBrushSettingLookup(owners);
  const { layer } = createLayerProperties(layers);
  const hasLayer = (id: string) => layers.state().nodes.some((node) => node.id === id);

  return {
    /**
     * Resolves a typed path to its schema, live read, UI hints, policies and write binding. Layer paths capture
     * the original ID even if the layer disappears. Dispatch `command(value)` through the operator registry.
     */
    bind,
    /** Binds a studio row so a list can switch on its kind and retain the corresponding value type. */
    bindBrushSetting<const Setting extends BrushSetting>(setting: Setting): BoundBrushSetting<Setting> {
      const property = bind(path.brush.setting(setting));
      return { kind: setting.kind, property } as BoundBrushSetting<Setting>;
    },
    /** Compatibility lookup for scalar controls still using legacy keys. */
    get<Key extends keyof typeof handles>(key: Key) {
      return handles[key];
    },
    /** Shares handles for a registered setting, binding each one on first use. */
    brushSetting,
    /** Captures a layer ID under the caller's owner. Reads recover when a missing layer is restored. */
    layer,
    /**
     * With no filter, returns session values, brush settings, and layer templates in definition order.
     * A live layer with ID `id` takes the templates' place, matching the legacy key lookup.
     * Request device properties such as `pen.pressureCurve` by key.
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
          ...Object.values(handles).filter(isSessionProperty).map((handle) => handle.describe()),
          ...brushSettingDefinitions.map((definition) => describeProperty(definition, owners, paintPropertyScope)),
          ...(hasLayer('id')
            ? layerFields.map((field) => describeLayerField('id', field))
            : Object.values(layerPropertyDefinitions).map(describePropertyFacts))
        ];
      }

      return [...new Set(keys)].flatMap((key) => {
        const address = parsePropertyKey(key, hasLayer);
        const descriptor = address && describeAddress(address);
        return descriptor ? [descriptor] : [];
      });
    },
    /**
     * Validates a wire value and prepares its operation. A structured layer ID stays concrete even if
     * the layer is absent. With no live layer named `id`, a legacy `layer[id].*` key resolves to a
     * template and is refused as invalid parameters before dispatch.
     */
    prepareWrite(addressOrKey: ConcretePropertyAddress | string, value: unknown): PropertyWrite {
      return prepareWireWrite(addressOrKey, value).intent;
    },
    /** Prepares an external write with the same address rules as `prepareWrite` and returns its known identity. */
    prepareWireWrite
  };

  function bind<Path extends PropertyPath<PropertyValue>>(address: Path): BoundPropertyPath<Path> {
    const handle = find(address);
    if (!handle) {
      throw new Error(`Unknown property "${formatPropertyKey(address)}".`);
    }

    // The path builder derives the value and operation type from the same definition used by each lookup.
    return handle as unknown as BoundPropertyPath<Path>;
  }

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
        return layer(address.layerId)[address.field];
    }
  }
}

/** Describes the same default property listing as a live session, without a DOM, GPU or Solid owner. */
export function describePaintProperties(): PropertyFacts[] {
  return [
    ...Object.values(paintPropertyDefinitions).filter(isSessionProperty),
    ...brushSettingDefinitions,
    ...Object.values(layerPropertyDefinitions)
  ].map(describePropertyFacts);
}

function isSessionProperty({ persistence }: PropertyPolicy) {
  return persistence !== 'device';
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
