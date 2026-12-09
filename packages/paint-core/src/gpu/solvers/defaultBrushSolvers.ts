import type { BrushSolverFactory } from '../brushSolver';
import { createAbrBrushSolver } from './abrBrushSolver';
import { createRoundBrushSolver } from './roundBrushSolver';

/** Standalone renderers support the round brush and canvas-dependent preset tools. */
export const defaultBrushSolvers = {
  round: createRoundBrushSolver,
  abr: createAbrBrushSolver
} satisfies Record<string, BrushSolverFactory>;
