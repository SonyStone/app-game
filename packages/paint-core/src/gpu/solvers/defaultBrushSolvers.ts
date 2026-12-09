import type { BrushSolverFactory } from '../brushSolver';
import { createAbrBrushSolver } from './abrBrushSolver';
import { createRoundBrushSolver } from './roundBrushSolver';

/** Standalone renderers support the round brush and canvas-dependent preset tools. */
export const defaultBrushSolvers = {
  round: createRoundBrushSolver,
  abr: (root, raster, _capture, host) => createAbrBrushSolver(root, raster, host, host.options)
} satisfies Record<string, BrushSolverFactory>;
