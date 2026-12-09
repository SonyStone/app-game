import type { Brush } from '@app-game/paint-core/brush';
import type { Camera, Point } from '@app-game/paint-core/camera';
import { paintSymmetrySchema, type PaintSymmetry } from '@app-game/paint-core/symmetry';
import { z } from 'zod';
import { maxBrushSize } from '../brush-library';
import {
  bindProperty,
  describePropertyFacts,
  type PropertyDefinition,
  type PropertyDescriptor,
  type PropertyFacts,
  type PropertyValue
} from './defineProperty';
import { layerPropertyDefinitions } from './layerProperties';

/** Binds the session properties to their existing owners. Create once under the caller's Solid owner. */
export function createPaintProperties(owners: PaintPropertyOwners) {
  const { brushSize, brushOpacity, viewZoom, viewAngle, viewMirrored, symmetryMode } = paintPropertyDefinitions;
  const handles = {
    [brushSize.key]: bindProperty(brushSize, owners, paintPropertyScope),
    [brushOpacity.key]: bindProperty(brushOpacity, owners, paintPropertyScope),
    [viewZoom.key]: bindProperty(viewZoom, owners, paintPropertyScope),
    [viewAngle.key]: bindProperty(viewAngle, owners, paintPropertyScope),
    [viewMirrored.key]: bindProperty(viewMirrored, owners, paintPropertyScope),
    [symmetryMode.key]: bindProperty(symmetryMode, owners, paintPropertyScope)
  };

  return {
    /** Looks up a session handle by its stable property key. */
    get<Key extends keyof typeof handles>(key: Key) {
      return handles[key];
    },
    /**
     * Returns the session descriptors in registry order with current values, bounds and availability, then the keyed
     * templates, such as `layer[id].opacity`, which have no value until a layer is bound.
     */
    describe: (): (PropertyDescriptor | PropertyFacts)[] => [
      ...Object.values(handles).map((handle) => handle.describe()),
      ...describeKeyedProperties()
    ]
  };
}

/**
 * Describes every property from the definitions `createPaintProperties` binds, without owners: the session
 * properties first, then the keyed templates. A hint or availability that depends on live owners is marked dynamic.
 * Runs without a DOM, a GPU or a Solid owner.
 */
export function describePaintProperties(): PropertyFacts[] {
  return [...Object.values(paintPropertyDefinitions), ...Object.values(layerPropertyDefinitions)].map(
    describePropertyFacts
  );
}

function describeKeyedProperties() {
  return Object.values(layerPropertyDefinitions).map(describePropertyFacts);
}

/** Existing session capabilities used by the first set of properties. */
export type PaintPropertyOwners = {
  tools: { brush: () => Brush; updateBrush: (patch: Partial<Brush>) => void };
  camera: { camera: () => Camera };
  symmetry: { symmetry: () => PaintSymmetry; setMode: (mode: PaintSymmetry['mode'], viewCenter: Point) => boolean };
  canUpdateSymmetry: () => boolean;
};

/** Target shared by the session property handles and their operators. */
export const paintPropertyScope = { kind: 'session' } as const;

type PaintPropertyDefinition<Key extends string, Schema extends z.ZodType<PropertyValue>> = PropertyDefinition<
  Key,
  typeof paintPropertyScope,
  Schema,
  PaintPropertyOwners
>;

const sizeSchema = z.number().positive();
const opacitySchema = z.number().min(0).max(1);
const zoomSchema = z.number().positive();
const angleSchema = z.number();
const mirroredSchema = z.boolean();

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
