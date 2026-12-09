import type { Brush } from '@app-game/paint-core/brush';

/** Largest brush size in pixels: 5000 for ABR presets, 512 for the round brush and eraser. */
export function maxBrushSize(brush: Brush) {
  return brush.engine?.id === 'abr' ? 5000 : 512;
}
