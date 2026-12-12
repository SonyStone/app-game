import type { PaintPropertyOwners } from '../properties';
import type { AnyOperator } from './defineOperator';
import { createBrushOperators, type BrushOperatorContext } from './brushOperators';
import { createCameraOperators, type CameraOperatorContext } from './cameraOperators';
import { createColorOperators, type ColorOperatorContext } from './colorOperators';
import { createFeatureOperators, type FeatureOperatorContext } from './featureOperators';
import { createFileOperators, type FileOperatorContext } from './fileOperators';
import { createLayerOperators, type LayerOperatorContext } from './layerOperators';
import { createPreferenceOperators, type PreferenceOperatorContext } from './preferenceOperators';
import { createPreviewOperators, type PreviewOperatorContext } from './previewOperators';
import { createSessionOperators, type SessionOperatorContext } from './sessionOperators';
import { createToolOperators, type ToolOperatorContext } from './toolOperators';

export { paintToolSchema, toggleToolSchema, selectionToolSchema, eraserModeSchema } from './toolOperators';
export { sessionWindowSchema, faceModeSchema } from './preferenceOperators';
export { pressureCurveSchema } from '../properties';

/** Only the composition root needs all operator families and property owners together. */
export type PaintOperatorSession = PaintPropertyOwners &
  ToolOperatorContext &
  LayerOperatorContext &
  BrushOperatorContext &
  ColorOperatorContext &
  CameraOperatorContext &
  FeatureOperatorContext &
  PreviewOperatorContext &
  FileOperatorContext &
  SessionOperatorContext &
  PreferenceOperatorContext;

/** Preserves the public order used by shortcuts, discovery and seeded replay. */
export function createPaintOperators(): readonly AnyOperator<PaintOperatorSession>[] {
  return [
    ...createToolOperators(),
    ...createLayerOperators(),
    ...createBrushOperators(),
    ...createColorOperators(),
    ...createCameraOperators(),
    ...createFeatureOperators(),
    ...createPreviewOperators(),
    ...createFileOperators(),
    ...createSessionOperators(),
    ...createPreferenceOperators()
  ];
}
