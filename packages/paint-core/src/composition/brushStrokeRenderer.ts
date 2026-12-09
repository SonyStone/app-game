import type { BrushStrokeRenderer } from './contracts';

/**
 * The engine's view of `renderer`: only the members of `BrushStrokeRenderer`, so an engine cannot reach residency,
 * targets, reset or destroy even by widening the type. Every call goes through `renderer`, so a class-based renderer
 * keeps its receiver and private state. Selection clipping and LOD stay with the caller.
 */
export function brushStrokeRenderer(renderer: BrushStrokeRenderer): BrushStrokeRenderer {
  return {
    supportsPaintRound: renderer.supportsPaintRound,
    begin: (...args) => renderer.begin(...args),
    paint: (...args) => renderer.paint(...args),
    preview: (...args) => renderer.preview(...args),
    finish: (...args) => renderer.finish(...args),
    cancel: (...args) => renderer.cancel(...args),
    readCommittedPixel: (...args) => renderer.readCommittedPixel(...args),
    mixerCommand: (...args) => renderer.mixerCommand(...args),
    loadMixerFromCanvas: (...args) => renderer.loadMixerFromCanvas(...args)
  };
}
