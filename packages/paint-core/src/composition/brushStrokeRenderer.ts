import type { BrushStrokeRenderer } from './contracts';

/**
 * The engine's view of `renderer`: only the members of `BrushStrokeRenderer`, so an engine cannot reach residency,
 * targets, reset or destroy even by widening the type. Every call goes through `renderer`, so a class-based renderer
 * keeps its receiver and private state. Selection clipping and LOD stay with the caller.
 */
export function brushStrokeRenderer(renderer: BrushStrokeRenderer): BrushStrokeRenderer {
  return {
    supportsPaintRound: renderer.supportsPaintRound,
    begin: (layer, brush, solver, settings, firstUse) => renderer.begin(layer, brush, solver, settings, firstUse),
    paint: (dabs) => renderer.paint(dabs),
    preview: (dabs) => renderer.preview(dabs),
    finish: () => renderer.finish(),
    cancel: () => renderer.cancel(),
    readCommittedPixel: (layer, point) => renderer.readCommittedPixel(layer, point),
    mixerCommand: (action, key, color, settings) => renderer.mixerCommand(action, key, color, settings),
    loadMixerFromCanvas: (load) => renderer.loadMixerFromCanvas(load)
  };
}
