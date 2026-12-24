import type { z } from 'zod';
import type { BrushSetting } from '../brush-editor';
import type { propertyOperations } from './propertyOperations';
import { propertyBrushSetting, type BrushSettingOption } from './brushSettingRules';
import type { BoundProperty, PropertyOperation, PropertyScope, PropertyValue } from './defineProperty';
import { layerPropertyDefinitions } from './layerProperties';
import type { ConcretePropertyAddress, LayerPropertyField } from './propertyAddress.mjs';
import { paintPropertyDefinitions } from './scalarProperties';

declare const propertyType: unique symbol;

/** A concrete address whose value comes from a property schema. Only the builder below creates typed paths. */
export type PropertyPath<
  Value extends PropertyValue,
  Operation extends PropertyOperation = PropertyOperation,
  Address extends ConcretePropertyAddress = ConcretePropertyAddress
> = Address & { readonly [propertyType]: { readonly value: Value; readonly operation: Operation } };

/** The binding for a selected path, preserving the alternatives when a projection contains several kinds. */
export type BoundPropertyPath<Path extends PropertyPath<PropertyValue>> =
  Path extends PropertyPath<infer Value, infer Operation>
    ? BoundProperty<Value, Operation, Extract<PropertyScope, { kind: Path['kind'] extends 'layer' ? 'layerId' : 'session' }>>
      & { readonly path: Path }
    : never;

/** A studio row's path, with the accepted value inferred from the row's kind and options. */
export type BrushSettingPath<Setting extends BrushSetting> = Setting extends BrushSetting
  ? PropertyPath<BrushSettingPathValue<Setting>, typeof propertyOperations.brushSetting, { kind: 'brush-setting'; settingId: Setting['id'] }>
  : never;

type BrushSettingPathValue<Setting extends BrushSetting> = Setting extends { kind: 'choice'; options: readonly { value: infer Option extends string }[] }
  ? string extends Option ? BrushSettingOption : Option
  : ReturnType<Setting['read']>;

/**
 * Identifies properties for controls and data projections such as `{ path: path.layer(id).opacity, widget, look }`.
 * Pass a path to the session's `properties.bind` to read it reactively or build a command for the operator registry.
 */
export const path = {
  brush: {
    size: scalar(paintPropertyDefinitions.brushSize),
    opacity: scalar(paintPropertyDefinitions.brushOpacity),
    /**
     * Use a registered studio row. Size and Opacity use their scalar paths. Choice rows with
     * runtime options accept values parsed by the binding's schema.
     */
    setting<const Setting extends BrushSetting>(setting: Setting): BrushSettingPath<Setting> {
      if (setting.id === 'size' || setting.id === 'opacity') {
        throw new Error(`Use path.brush.${setting.id} for the "${setting.label}" setting.`);
      }

      if (propertyBrushSetting(setting.id)?.setting.kind !== setting.kind) {
        throw new Error(`Unknown brush setting "${setting.id}".`);
      }

      return { kind: 'brush-setting', settingId: setting.id } as BrushSettingPath<Setting>;
    }
  },
  color: {
    value: scalar(paintPropertyDefinitions.colorValue),
    background: scalar(paintPropertyDefinitions.colorBackground)
  },
  view: {
    zoom: scalar(paintPropertyDefinitions.viewZoom),
    angle: scalar(paintPropertyDefinitions.viewAngle),
    mirrored: scalar(paintPropertyDefinitions.viewMirrored),
    fullscreen: scalar(paintPropertyDefinitions.viewFullscreen)
  },
  symmetry: { mode: scalar(paintPropertyDefinitions.symmetryMode) },
  pen: { pressureCurve: scalar(paintPropertyDefinitions.pressureCurve) },
  /** Captures the layer ID so a change in selection cannot retarget an open control. */
  layer(layerId: string) {
    const { name, visible, opacity, fill, blend, alphaLock, clipping } = layerPropertyDefinitions;
    return {
      name: layer(name, layerId), visible: layer(visible, layerId), opacity: layer(opacity, layerId),
      fill: layer(fill, layerId),
      blend: layer(blend, layerId), alphaLock: layer(alphaLock, layerId), clipping: layer(clipping, layerId)
    };
  }
};

function scalar<const Address extends { kind: 'scalar'; key: string }, Value extends PropertyValue, Operation extends PropertyOperation = never>(
  definition: { address: Address; schema: z.ZodType<Value>; write?: { operation: Operation } }
) {
  return typedPath<Value, Operation>()({ ...definition.address });
}

function layer<Field extends LayerPropertyField, Value extends PropertyValue, Operation extends PropertyOperation>(
  definition: {
    address: { kind: 'layer'; layerId: null; field: Field };
    schema: z.ZodType<Value>;
    write: { operation: Operation };
  },
  layerId: string
) {
  return typedPath<Value, Operation>()({ ...definition.address, layerId });
}

function typedPath<Value extends PropertyValue, Operation extends PropertyOperation>() {
  return <const Address extends ConcretePropertyAddress>(address: Address): PropertyPath<Value, Operation, Address> =>
    address as PropertyPath<Value, Operation, Address>;
}
