import type { Brush } from '@app-game/paint-core/brush';

/** Preset-backed tools, in the order used by saved tool state. */
export const brushSlots = ['brush', 'eraser'] as const satisfies readonly Brush['tool'][];

/** These tools apply the current color, and only inside the selection while there is one. */
const selectionPainters = ['fill', 'gradient'] as const;

/** Tools offered by the selection bar, including the tool that creates a selection. */
export type SelectionBarTool = 'lasso' | (typeof selectionPainters)[number];

/** Stable IDs shared by commands and stored settings. Order is visible to operator discovery. */
export const paintTools = [...brushSlots, 'lasso', ...selectionPainters, 'local-undo'] as const;

export type PaintTool = (typeof paintTools)[number];

/** Toggle commands return to the previous slot. Gradient is only available through explicit choice. */
export const toggleTools = ['eraser', 'lasso', 'fill', 'local-undo'] as const satisfies readonly PaintTool[];

export type ToggleTool = (typeof toggleTools)[number];

/** Narrows a stored value before using it to select a preset slot. */
export function isBrushSlot(value: unknown): value is (typeof brushSlots)[number] {
  return brushSlots.some((slot) => slot === value);
}

/** Whether `tool` applies the color to an area rather than along a stroke; see `needsSelection`. */
export function paintsSelection(tool: PaintTool): tool is (typeof selectionPainters)[number] {
  return selectionPainters.some((painter) => painter === tool);
}

/** Whether `tool` has no area to paint without a selection; the fill finds its own, up to the lines around it. */
export function needsSelection(tool: PaintTool) {
  return tool === 'gradient';
}
