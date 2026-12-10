import type { Brush } from '@app-game/paint-core/brush';
import { documentOperations, type OperationScope } from '@app-game/paint-core/operations/document';
import type { ModalOperation } from '@app-game/paint-core/operations/modal';
import { paintSymmetrySchema } from '@app-game/paint-core/symmetry';
import { z } from 'zod';
import { maxBrushSize } from '../brush-library';
import { brushSettingParams } from './brushSettingRules';

/** Pressure curve accepted by `pen.saveCurve`. */
export const pressureCurveSchema = z.object({
  points: z.array(z.object({ x: z.number().finite(), y: z.number().finite() })).min(2)
});

/** Canonical operator IDs, parameter schemas, and registration metadata used by property writes. */
export const propertyOperations = {
  layer: documentOperations.layer,
  brushSize: {
    id: 'brush.setSize', label: 'Set brush size', category: 'brush',
    description: 'Sets the active brush diameter in pixels, from 1 to the brush’s maximum.',
    params: z.object({ size: z.number().min(1) })
  },
  brushOpacity: {
    id: 'brush.setOpacity', label: 'Set brush opacity', category: 'brush',
    description: 'Sets the active brush opacity from 0 to 1.',
    params: z.object({ opacity: z.number().min(0).max(1) })
  },
  brushSetting: {
    id: 'brush.setSetting', label: 'Set brush setting', category: 'brush', scope: 'session', modal: 'view',
    description:
      'Sets brush studio setting `id` (`brush.setting[<id>]` in paint_properties) to `value`, rounded to its step ' +
      'and clamped to its bounds. Resolves `published` once the edited brush is the brush, `superseded` when a ' +
      'later edit overtook it; fails with the reason when the edit could not be resolved or its images uploaded.',
    params: brushSettingParams
  },
  color: {
    id: 'color.set', label: 'Set color', category: 'color',
    description: 'Sets the painting foreground color, leaving only the eraser for the brush.',
    params: z.object({ color: z.string().min(1) })
  },
  symmetryMode: {
    id: 'symmetry.setMode', label: 'Set symmetry mode', category: 'symmetry', scope: 'document', modal: 'safe',
    description: 'Switches paint symmetry to a specific axis mode or turns it off.',
    params: z.object({ mode: paintSymmetrySchema.shape.mode })
  },
  pressureCurve: {
    id: 'pen.saveCurve', label: 'Save pen pressure curve', category: 'pen',
    description: 'Saves the device’s pen pressure calibration curve.',
    params: z.object({ curve: pressureCurveSchema })
  }
} as const satisfies Record<string, {
  id: string;
  label: string;
  category?: string;
  description: string;
  params: z.ZodType;
  scope?: OperationScope;
  modal?: ModalOperation['modal'];
}>;

/** Refuses a size outside the current brush's range. UI controls can clamp before submitting. */
export function brushSizeRejection(size: number, brush: Brush): string | undefined {
  const max = maxBrushSize(brush);
  return size > max ? `Brush size ${size} px is above this brush's maximum of ${max} px.` : undefined;
}
