import type { PaintDocument } from '../composition/contracts';

/** Resolves the active raster layer for tools that only edit layer pixels. */
export function paintTarget(document: PaintDocument) {
  const layer = document.activeLayer;
  if (!layer) {
    throw new Error('Select a layer to edit its pixels: a folder has none of its own.');
  }

  if (document.activeTarget.type === 'mask') {
    throw new Error('This tool cannot change a mask yet. Tap the layer’s pixels to use it, or paint the mask with a brush.');
  }

  return layer;
}
