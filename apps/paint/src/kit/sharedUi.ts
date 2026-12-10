/** Shared UI atoms and small utilities (icons, press handling, slider scales, number helpers) that Paint Lab reuses. */
export { createTransactionalStore } from '../shared/createTransactionalStore';
export { brushError } from '../shared/errors';
export { clamp, formatSize } from '../shared/numbers';
export { SeededLayers, fourLayers, seededDocument, type LayerSeed } from '../shared/seededLayers';
export {
  geometricFraction,
  geometricValue,
  linearFraction,
  linearValue,
  minBrushSize,
  minOpacity,
  trackFraction
} from '../shared/sliderScale';
export { discColor, discPoint, paintDisc } from '../shared/ui/colorDisc';
export { createHoverHints } from '../shared/ui/createHoverHints';
export { HintCard, hintDemo, type Hint } from '../shared/ui/HintCard';
export { PopoverHeader } from '../shared/ui/PopoverHeader';
export { pressHandlers, type Press } from '../shared/ui/pressHandlers';
export { ScrubNumber } from '../shared/ui/ScrubNumber';
export { SketchIcon, type SketchIconName } from '../shared/ui/SketchIcon';
export { watchTapTargets } from '../shared/ui/watchTapTargets';
