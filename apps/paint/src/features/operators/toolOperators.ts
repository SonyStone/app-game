import { standardGremlinOperators } from '@app-game/paint-core/fuzz/standardOperators';
import { documentOperations, type OperationSettlement } from '@app-game/paint-core/operations/document';
import type { SelectionAction } from '@app-game/paint-core/protocol';
import { z } from 'zod';
import { paintTools, toggleTools, type SelectionBarTool, type ToggleTool } from '../../shared/paintTools';
import type { createBrushTools, PaintTool } from '../brush';
import type { PaintEngine } from '../engine';
import type { createFill } from '../fill';
import type { createGradient } from '../gradient';
import type { createSelection } from '../selection';
import { OperatorUnavailable, settleEdit } from './operatorSettlement';
import { defineDocumentOperator, defineLocalOperator, type AnyOperator } from './defineOperator';

/** Dependencies of the tool commands, shared by editor and catalogue hosts. */
export type ToolOperatorContext = {
  selection: Pick<
    ReturnType<typeof createSelection>,
    'drawing' | 'selected' | 'selectAll' | 'clear' | 'invert' | 'finish' | 'cancel' | 'setTool' | 'setMode' | 'feather' | 'updateWand'
  >;
  selectionAction: (action: SelectionAction, requestId: string) => Promise<OperationSettlement>;
  fill: Pick<ReturnType<typeof createFill>, 'update'>;
  gradient: Pick<ReturnType<typeof createGradient>, 'fillSelection' | 'update'>;
  chooseTool: (next: PaintTool) => void;
  toggleTool: (next: ToggleTool) => boolean;
  selectionTool: () => SelectionBarTool | undefined;
  engine: Pick<PaintEngine, 'canEdit'>;
  tools: Pick<ReturnType<typeof createBrushTools>, 'canClear' | 'setEraserMode'>;
};

/** Paint tool identifiers accepted by `tool.choose`. */
export const paintToolSchema = z.enum(paintTools);

/** Tools that toggle back to the previous brush slot. */
export const toggleToolSchema = z.enum(toggleTools);

/** Selection sub-tools accepted by `selection.setTool`. */
export const selectionToolSchema = z.enum(['lasso', 'polygon', 'rectangle', 'ellipse', 'wand']);

/** Eraser mode values accepted by `tool.setEraserMode`. */
export const eraserModeSchema = z.enum(['clear', 'preset']);

/** Defines the tool commands in registry order. */
export function createToolOperators(): readonly AnyOperator<ToolOperatorContext>[] {
  const localOperator = defineLocalOperator<ToolOperatorContext>();
  const documentOperator = defineDocumentOperator<ToolOperatorContext>();

  return [
    // Tools
    localOperator({
      id: 'tool.choose',
      gremlin: standardGremlinOperators['tool.choose'],
      label: 'Choose tool',
      category: 'tool',
      description: 'Switches to the specified paint tool.',
      params: z.object({ tool: paintToolSchema }),
      run: (s, { tool }) => s.chooseTool(tool)
    }),
    localOperator({
      id: 'tool.toggle',
      gremlin: standardGremlinOperators['tool.toggle'],
      label: 'Toggle tool',
      category: 'tool',
      description: 'Toggles a tool back to the previous brush slot. Fill requires a selection.',
      params: z.object({ tool: toggleToolSchema }),
      run: (s, { tool }) => s.toggleTool(tool) ? undefined : new OperatorUnavailable('Make a selection before using Fill.')
    }),
    localOperator({
      id: 'tool.chooseWand',
      label: 'Magic wand',
      category: 'tool',
      description: 'Selects the magic wand selection tool and switches to the lasso tool.',
      run: (s) => {
        s.selection.setTool('wand');
        s.chooseTool('lasso');
      }
    }),
    localOperator({
      id: 'tool.setEraserMode',
      label: 'Set eraser mode',
      category: 'tool',
      description: 'Erases with the current brush (`clear`) or with the eraser’s own preset (`preset`).',
      params: z.object({ mode: eraserModeSchema }),
      when: (s) => s.tools.canClear(),
      run: (s, { mode }) => s.tools.setEraserMode(mode)
    }),

    // Selection
    localOperator({
      id: 'selection.setMode',
      label: 'Set selection mode',
      params: z.object({ mode: z.enum(['replace', 'add', 'subtract', 'intersect']) }),
      run: (s, { mode }) => {
        s.selection.setMode(mode);
      }
    }),
    localOperator({
      id: 'selection.configureWand',
      label: 'Configure Magic Wand',
      description: 'Updates color tolerance, connectivity, sampling source, or antialiasing for the Magic Wand.',
      params: z.object({
        tolerance: z.number(), contiguous: z.boolean(), source: z.enum(['layer', 'all']), antialias: z.boolean()
      }).partial(),
      run: (s, patch) => s.selection.updateWand(patch)
    }),
    localOperator({
      id: 'fill.configure',
      label: 'Configure Fill',
      description: 'Updates the bucket fill’s tolerance, coverage, sampling, or opacity.',
      params: z.object({
        tolerance: z.number(), expand: z.number(), gap: z.number(),
        antialias: z.boolean(), opacity: z.number(), source: z.enum(['all', 'layer'])
      }).partial(),
      run: (s, patch) => s.fill.update(patch)
    }),
    localOperator({
      id: 'gradient.configure',
      label: 'Configure gradient',
      description: 'Updates the gradient shape, repeat, stops, opacity, or color mixing.',
      params: z.object({
        kind: z.enum(['linear', 'radial', 'angle', 'diamond']), repeat: z.enum(['none', 'repeat', 'reflect']),
        stops: z.array(z.object({ position: z.number(), color: z.string(), alpha: z.number() })),
        opacity: z.number(), mixing: z.enum(['linear', 'classic'])
      }).partial(),
      run: (s, patch) => s.gradient.update(patch)
    }),
    documentOperator({
      id: 'selection.copy',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Copy selection',
      category: 'selection',
      description: 'Copies selected pixels from the active layer into the editor clipboard.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s, _params, requestId) => s.selectionAction('copy', requestId)
    }),
    documentOperator({
      id: 'selection.cut',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Cut selection',
      category: 'selection',
      description: 'Cuts selected pixels from the active layer into the editor clipboard.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s, _params, requestId) => s.selectionAction('cut', requestId)
    }),
    documentOperator({
      id: 'selection.paste',
      gremlin: { weight: 2, selection: 'clipboard' },
      scope: 'document',
      modal: 'selection',
      label: 'Paste selection',
      category: 'selection',
      description: 'Pastes copied pixels into the active layer.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s, _params, requestId) => s.selectionAction('paste', requestId)
    }),
    documentOperator({
      id: 'selection.delete',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Delete selection',
      category: 'selection',
      description: 'Clears selected pixels from the active layer.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s, _params, requestId) => s.selectionAction('delete', requestId)
    }),
    documentOperator({
      id: 'selection.copyToLayer',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Copy to new layer',
      category: 'selection',
      description: 'Copies selected pixels into a new layer, from the layer below when the active one has none there.',
      when: (s) => s.selection.selected(),
      run: (s, _params, requestId) => s.selectionAction('copy-layer', requestId)
    }),
    documentOperator({
      id: 'selection.moveToLayer',
      gremlin: { weight: 2, selection: 'paintable' },
      scope: 'document',
      modal: 'selection',
      label: 'Move to new layer',
      category: 'selection',
      description: 'Moves selected pixels of the active layer into a new layer.',
      when: (s) => s.selection.selected(),
      run: (s, _params, requestId) => s.selectionAction('new-layer', requestId)
    }),
    documentOperator({
      ...documentOperations.selectionPixels,
      run: (s, { action }, requestId) => s.selectionAction(action, requestId)
    }),
    documentOperator({
      id: 'selection.fill',
      label: 'Fill with foreground',
      description: 'Fills the current selection with the foreground color in one undo step.',
      scope: 'document',
      modal: 'edit',
      when: (s) => s.engine.canEdit(),
      run: (s, _params, requestId) => s.gradient.fillSelection(requestId)
    }),
    documentOperator({
      id: 'selection.feather',
      label: 'Feather selection',
      scope: 'view',
      modal: 'selection-outline',
      params: z.object({ radius: z.number().nonnegative() }),
      run: (s, { radius }, requestId) => settleEdit(s.selection.feather(radius, requestId))
    }),
    documentOperator({
      id: 'selection.selectAll',
      gremlin: { weight: 2 },
      scope: 'view',
      modal: 'selection-outline',
      label: 'Select all',
      category: 'selection',
      description: 'Selects the entire canvas.',
      when: (s) => s.engine.canEdit(),
      run: (s, _params, requestId) => settleEdit(s.selection.selectAll(requestId))
    }),
    documentOperator({
      id: 'selection.deselect',
      gremlin: { weight: 2 },
      scope: 'view',
      modal: 'selection-outline',
      label: 'Deselect',
      category: 'selection',
      description: 'Clears the active selection and ends any selection gesture.',
      run: (s, _params, requestId) => settleEdit(s.selection.clear(requestId))
    }),
    documentOperator({
      id: 'selection.invert',
      gremlin: { weight: 2 },
      scope: 'view',
      modal: 'selection-outline',
      label: 'Invert selection',
      category: 'selection',
      description: 'Inverts the current selection.',
      when: (s) => s.engine.canEdit(),
      run: (s, _params, requestId) => settleEdit(s.selection.invert(requestId))
    }),
    documentOperator({
      id: 'selection.finish',
      scope: 'view',
      modal: 'selection-outline',
      label: 'Finish selection',
      category: 'selection',
      description: 'Closes an open polygon selection and applies it.',
      when: (s) => s.selection.drawing(),
      run: (s, _params, requestId) => settleEdit(s.selection.finish(requestId))
    }),
    localOperator({
      id: 'selection.cancel',
      scope: 'view',
      modal: 'view',
      label: 'Cancel selection gesture',
      category: 'selection',
      description: 'Cancels an active selection outline without applying it.',
      when: (s) => s.selection.drawing(),
      run: (s) => s.selection.cancel()
    }),
    localOperator({
      id: 'selection.setTool',
      gremlin: { weight: 1, samples: selectionToolSchema.options.map((tool) => ({ tool })) },
      scope: 'view',
      modal: 'view',
      label: 'Set selection tool',
      category: 'selection',
      description: 'Chooses the selection outline shape or magic wand.',
      params: z.object({ tool: selectionToolSchema }),
      run: (s, { tool }) => s.selection.setTool(tool)
    })
  ];
}
