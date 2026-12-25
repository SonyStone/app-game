import type { Brush } from '@app-game/paint-core/brush';
import type { Camera } from '@app-game/paint-core/camera';
import { identityPressureCurve, type PressureCurve } from '@app-game/paint-core/pressureCurve';
import type { PaintSymmetry } from '@app-game/paint-core/symmetry';
import { z } from 'zod';
import { maxBrushSize } from '../brush-library';
import { brushSizeRejection, propertyOperations } from './propertyOperations';
import type { createSymmetry } from '../symmetry';
import type { BrushSettingsOwner } from './brushSettingRules';
import { propertyNumberBounds, type PropertyDefinition, type PropertyOperation, type PropertyValue } from './defineProperty';

/** Existing session capabilities used by the scalar properties. */
export type PaintPropertyOwners = {
  tools: {
    brush: () => Brush;
    updateBrush: (patch: Partial<Brush>) => void;
    /** Presets do not change the size, so none has one to return to. */
    sharedSize?: () => boolean;
  };
  camera: { camera: () => Camera };
  symmetry: { symmetry: () => PaintSymmetry; setMode: ReturnType<typeof createSymmetry>['setMode'] };
  canUpdateSymmetry: () => boolean;
  /** Whether the editor is in full screen; see `createFullscreenToggle`. */
  fullscreen: { isActive: () => boolean };
  /** The session's one brush settings editor, which the `brush.setting[<id>]` properties read and edit. */
  brushSettings: BrushSettingsOwner;
  /** Device calibration, when supplied by the host. An uncalibrated pen uses the identity curve. */
  pressureCalibration?: { calibration: () => { curve: PressureCurve } | undefined };
};

/** Target shared by the session property handles and their operators. */
export const paintPropertyScope = { kind: 'session' } as const;

type PaintPropertyDefinition<Key extends string, Schema extends z.ZodType<PropertyValue>, Operation extends PropertyOperation = never> = PropertyDefinition<
  { kind: 'scalar'; key: Key },
  typeof paintPropertyScope,
  Schema,
  PaintPropertyOwners,
  Operation
>;

const sizeSchema = propertyOperations.brushSize.params.shape.size;
const opacitySchema = propertyOperations.brushOpacity.params.shape.opacity;
const colorSchema = propertyOperations.color.params.shape.color;
const zoomSchema = z.number().positive();
const angleSchema = z.number();
const mirroredSchema = z.boolean();
const fullscreenSchema = z.boolean();
const pressureCurveValueSchema: z.ZodType<PressureCurve> = propertyOperations.pressureCurve.params.shape.curve;
const opacityFormat = 'percent';
const opacityBounds = propertyNumberBounds(opacitySchema, opacityFormat);

/** Symmetry modes accepted by Paint's document feature and setter operator. */
export const symmetryModeSchema = propertyOperations.symmetryMode.params.shape.mode;

/** Canonical schemas and owner bindings, shared by the registry and the setter operators. */
export const paintPropertyDefinitions = {
  brushSize: {
    address: { kind: 'scalar', key: 'brush.size' },
    schema: sizeSchema,
    read: (s) => s.tools.brush().size,
    write: {
      operation: propertyOperations.brushSize,
      params: (_target, size) => ({ size }),
      rejects: (size, s) => brushSizeRejection(size, s.tools.brush())
    },
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: {
      label: 'Size',
      short: 'Sz',
      unit: 'px',
      min: sizeSchema.minValue!,
      max: (s) => maxBrushSize(s.tools.brush()),
      saved: (s) => (s.tools.sharedSize?.() ? undefined : s.brushSettings.saved?.()?.brush.size),
      curve: 'log',
      format: 'integer'
    }
  } satisfies PaintPropertyDefinition<'brush.size', typeof sizeSchema, typeof propertyOperations.brushSize>,
  brushOpacity: {
    address: { kind: 'scalar', key: 'brush.opacity' },
    schema: opacitySchema,
    read: (s) => s.tools.brush().opacity,
    write: {
      operation: propertyOperations.brushOpacity,
      params: (_target, opacity) => ({ opacity })
    },
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: {
      label: 'Opacity', short: 'Op', unit: '%',
      // Keep the slider's 1% floor. The operator also accepts zero from callers such as MCP.
      min: Math.max(1, opacityBounds.min!),
      max: opacityBounds.max!,
      saved: (s) => {
        const opacity = s.brushSettings.saved?.()?.brush.opacity;
        return opacity === undefined ? undefined : opacity * 100;
      },
      format: opacityFormat
    }
  } satisfies PaintPropertyDefinition<'brush.opacity', typeof opacitySchema, typeof propertyOperations.brushOpacity>,
  colorValue: {
    address: { kind: 'scalar', key: 'color.value' },
    schema: colorSchema,
    read: (s) => s.tools.brush().color,
    // `color.set` leaves only the eraser for the brush, so writing the color the brush has is still a command.
    // A picker's hue or chroma through black and white is its own intent, kept beside this value, not in it.
    write: { operation: propertyOperations.color, params: (_target, color) => ({ color }) },
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Color' }
  } satisfies PaintPropertyDefinition<'color.value', typeof colorSchema, typeof propertyOperations.color>,
  colorBackground: {
    address: { kind: 'scalar', key: 'color.background' },
    schema: colorSchema,
    read: (s) => s.tools.brush().backgroundColor ?? '#ffffff',
    persistence: 'brush-tools',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Background color' }
  } satisfies PaintPropertyDefinition<'color.background', typeof colorSchema>,
  viewZoom: {
    address: { kind: 'scalar', key: 'view.zoom' },
    schema: zoomSchema,
    read: (s) => s.camera.camera().zoom,
    persistence: 'document',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Zoom', unit: '%', format: 'percent' }
  } satisfies PaintPropertyDefinition<'view.zoom', typeof zoomSchema>,
  viewAngle: {
    address: { kind: 'scalar', key: 'view.angle' },
    schema: angleSchema,
    read: (s) => s.camera.camera().angle,
    persistence: 'document',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Rotation', unit: '°', format: 'degrees' }
  } satisfies PaintPropertyDefinition<'view.angle', typeof angleSchema>,
  viewMirrored: {
    address: { kind: 'scalar', key: 'view.mirrored' },
    schema: mirroredSchema,
    read: (s) => s.camera.camera().mirrored,
    persistence: 'document',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Mirror canvas view' }
  } satisfies PaintPropertyDefinition<'view.mirrored', typeof mirroredSchema>,
  viewFullscreen: {
    address: { kind: 'scalar', key: 'view.fullscreen' },
    schema: fullscreenSchema,
    // Read-only: the browser enters full screen only from a user gesture, which `view.toggleFullscreen` answers.
    read: (s) => s.fullscreen.isActive(),
    persistence: 'session',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Full screen' }
  } satisfies PaintPropertyDefinition<'view.fullscreen', typeof fullscreenSchema>,
  symmetryMode: {
    address: { kind: 'scalar', key: 'symmetry.mode' },
    schema: symmetryModeSchema,
    read: (s) => s.symmetry.symmetry().mode,
    available: (s, _scope) => s.canUpdateSymmetry(),
    write: {
      operation: propertyOperations.symmetryMode,
      params: (_target, mode) => ({ mode })
    },
    persistence: 'document',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Symmetry' }
  } satisfies PaintPropertyDefinition<'symmetry.mode', typeof symmetryModeSchema, typeof propertyOperations.symmetryMode>,
  pressureCurve: {
    address: { kind: 'scalar', key: 'pen.pressureCurve' },
    schema: pressureCurveValueSchema,
    available: (s) => s.pressureCalibration !== undefined,
    read: (s) => s.pressureCalibration?.calibration()?.curve ?? identityPressureCurve,
    write: { operation: propertyOperations.pressureCurve, params: (_target, { points }) => ({ curve: { points: [...points] } }) },
    persistence: 'device',
    undo: 'none',
    commit: 'live',
    ui: { label: 'Pen pressure' }
  } satisfies PaintPropertyDefinition<'pen.pressureCurve', typeof pressureCurveValueSchema, typeof propertyOperations.pressureCurve>
};
