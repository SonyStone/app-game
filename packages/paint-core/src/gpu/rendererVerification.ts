import type { GpuError } from '@app-game/solid-gpu/errors';
import type { PaintRendererOptions } from './renderer';
import { openPaintRenderer, type RendererComparisons } from './rendererAssembly';

/**
 * Builds a renderer whose `RendererComparisons` switches may select the reference paths, so a GPU verification can
 * compare their pixels or timing with the production paths. Otherwise identical to `createPaintRenderer`.
 */
export function createPaintRendererForVerification(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  onLost: (message: string, error: GpuError) => void,
  options: PaintRendererOptions & RendererComparisons = {}
) {
  const {
    sharedScratch,
    adaptiveMipmaps,
    displayCache,
    batchSampledMasks,
    directSmudge,
    batchedMipmaps,
    batchViewMipmaps,
    adaptivePickupMipmaps,
    batchSmudgePasses,
    batchSmudgeDabs,
    ...rendererOptions
  } = options;
  return openPaintRenderer(canvas, onLost, rendererOptions, {
    sharedScratch,
    adaptiveMipmaps,
    displayCache,
    batchSampledMasks,
    directSmudge,
    batchedMipmaps,
    batchViewMipmaps,
    adaptivePickupMipmaps,
    batchSmudgePasses,
    batchSmudgeDabs
  });
}
