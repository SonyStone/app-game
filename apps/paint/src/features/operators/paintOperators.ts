import { standardGremlinOperators } from '@app-game/paint-core/fuzz/standardOperators';
import {
  documentOperations, type DocumentOperation, type OperationSettlement
} from '@app-game/paint-core/operations/document';
import { layerBlendSchema, layerPlaceSchema, type LayerAction } from '@app-game/paint-core/operations/layers';
import type { PaintCommand, SelectionAction } from '@app-game/paint-core/protocol';
import { paintSymmetrySchema } from '@app-game/paint-core/symmetry';
import type { Result } from 'neverthrow';
import { latest } from 'solid-js';
import { z } from 'zod';
import { downloadBlob } from '../../shared/downloadBlob';
import type { PaintError } from '../../shared/errors';
import type { BrushEdit, createBrushTools, createMixerBrush, PaintTool } from '../brush';
import { loadPaintbrushFile, presetErases, presetGroups, type createBrushLibrary } from '../brush-library';
import type { createPaintCamera } from '../camera';
import type { createCanvasColorPicker, createRecentColors } from '../color';
import type { createDeveloperSettings } from '../developer';
import type { DrawingFolderControl } from '../drawing-folder';
import type { PaintEngine } from '../engine';
import type { createFill } from '../fill';
import type { createFrames } from '../frames';
import type { createGradient } from '../gradient';
import { layerCommand } from '../layers';
import type { createLocalUndo } from '../local-undo';
import type { createPressureCalibration } from '../pressure-calibration';
import {
  brushSettingAvailable, brushSizeRejection, patchBrushSetting, propertyBrushSetting,
  propertyOperations, type PaintPropertyOwners
} from '../properties';
import type { createQuickShape } from '../quickshape';
import type { createSelection } from '../selection';
import type { createSymmetry } from '../symmetry';
import { maxWarpCells, warpCells, type createTransform } from '../transform';
import type { createViewOptions } from '../view-options';
import { OperatorUnavailable, settleEdit } from './operatorSettlement';
import { defineDocumentOperator, defineOperator, type AnyOperator, type EditorSettlement, type OperatorDefinition } from './defineOperator';

/** The slice of a drawing session read and invoked by session-level operators. */
export type PaintOperatorSession = PaintPropertyOwners & {
  ready: PaintEngine['ready'];
  tool: () => PaintTool;
  tools: Pick<
    ReturnType<typeof createBrushTools>,
    'scaleSize' | 'swapColors' | 'resetColors' | 'canClear' | 'setEraserMode' |
    'resetPreset' | 'savePreset' | 'savePresetAs' | 'deletePreset' | 'abandonPreset' | 'setSharedSize'
  >;
  engine: Pick<PaintEngine, 'state' | 'canEdit'>;
  selection: Pick<
    ReturnType<typeof createSelection>,
    'isBusy' | 'drawing' | 'selectAll' | 'clear' | 'invert' | 'finish' | 'cancel' | 'setTool' | 'setMode' | 'feather' | 'updateWand'
  >;
  selectionAction: (action: SelectionAction, requestId: string) => Promise<OperationSettlement>;
  camera: Pick<ReturnType<typeof createPaintCamera>,
    'zoomBy' | 'resetZoom' | 'resetRotation' | 'toggleMirror' | 'reset' | 'present'> & {
    navigate: (...args: Parameters<ReturnType<typeof createPaintCamera>['navigate']>) => void;
    navigation: Pick<ReturnType<typeof createPaintCamera>['navigation'], 'close'>;
  };
  symmetry: Pick<ReturnType<typeof createSymmetry>, 'toggle' | 'update'>;
  frames: Pick<ReturnType<typeof createFrames>, 'canUpdate' | 'add' | 'activate' | 'rename' | 'resize' | 'remove' | 'goTo'>;
  drawingFolder: Pick<DrawingFolderControl, 'supported' | 'save' | 'open' | 'unlink' | 'allow'>;
  mixer: Pick<ReturnType<typeof createMixerBrush>, 'cancelPick' | 'command' | 'pick' | 'available'>;
  colorPicker: Pick<ReturnType<typeof createCanvasColorPicker>, 'cancel' | 'arm'> & {
    settings: Pick<ReturnType<typeof createCanvasColorPicker>['settings'], 'update'>;
  };
  fill: Pick<ReturnType<typeof createFill>, 'update'>;
  gradient: Pick<ReturnType<typeof createGradient>, 'fillSelection' | 'update'>;
  placeImage: (file: File, requestId: string) => Promise<OperationSettlement>;
  transform: Pick<ReturnType<typeof createTransform>,
    'active' | 'end' | 'cancelAndWait' | 'reset' | 'setBox' | 'setSettings' | 'flip' | 'rotate' | 'distort' | 'warp' | 'warpGrid'
  >;
  localUndo: Pick<ReturnType<typeof createLocalUndo>, 'open' | 'apply' | 'cancelAndWait' | 'update' | 'setDepth'>;
  /** The full screen toggle's button (`createFullscreenToggle` in the session) and whether it belongs in the UI. */
  fullscreen: { shown: boolean; props: { readonly disabled: boolean; onClick: () => void } };
  recentColors: Pick<ReturnType<typeof createRecentColors>, 'remember'>;
  /** The session's floating windows (`createSessionWindows`). */
  windows: Record<'open' | 'close' | 'toggle', (id: z.infer<typeof sessionWindowSchema>) => void>;
  pressureCalibration: Pick<ReturnType<typeof createPressureCalibration>, 'calibration' | 'save' | 'reset'>;
  quickShape: Pick<ReturnType<typeof createQuickShape>, 'settings' | 'update' | 'cancel'>;
  developer: ReturnType<typeof createDeveloperSettings>;
  viewOptions: Pick<ReturnType<typeof createViewOptions>, 'update'>;
  library: Pick<ReturnType<typeof createBrushLibrary>,
    'find' | 'update' | 'importPreset' | 'addImported' | 'assets' | 'resources'>;
  /** Studio baselines are owned by the live editor. The catalogue preview has no editor session to restore. */
  brushCheckpoints?: {
    capture: () => string;
    has: (id: string) => boolean;
    revert: (id: string) => boolean;
    saveAs: (id: string, name: string) => Promise<boolean>;
  };
  /** Connection controls exist only when the operator registry belongs to an open drawing. */
  drawingConnection?: {
    canSwitchWorker: () => boolean;
    setWorkerEnabled: (enabled: boolean) => boolean;
    retry: () => boolean;
    canTakeOver: () => boolean;
    takeOver: () => void;
  };
  chooseTool: (next: PaintTool) => void;
  chooseLocalUndo: () => void;
  toggleTransform: ReturnType<typeof createTransform>['start'];
  choosePreset: (id: string, slot?: 'brush' | 'eraser') => PresetReply;
  usePreset: (id: string) => PresetReply;
  loadColor: (color: string) => void;
  setColor: (color: string) => void;
  toggleTool: (next: 'eraser' | 'lasso' | 'fill' | 'local-undo') => boolean;
  operate: (operation: DocumentOperation, requestId: string) => Promise<OperationSettlement>;
  selectionTool: () => 'lasso' | 'fill' | 'gradient' | undefined;
};

/** Paint tool identifiers accepted by `tool.choose`. */
export const paintToolSchema = z.enum(['brush', 'eraser', 'lasso', 'fill', 'gradient', 'local-undo']);

/** Tools that toggle back to the previous brush slot. */
export const toggleToolSchema = z.enum(['eraser', 'lasso', 'fill', 'local-undo']);

/** Selection sub-tools accepted by `selection.setTool`. */
export const selectionToolSchema = z.enum(['lasso', 'polygon', 'rectangle', 'ellipse', 'wand']);

/** Eraser mode values accepted by `tool.setEraserMode`. */
export const eraserModeSchema = z.enum(['clear', 'preset']);

/** Session floating window identifiers accepted by `window.*` operators. */
export const sessionWindowSchema = z.enum(['palette', 'pen', 'pressure', 'local-undo']);

/** Developer face rendering modes accepted by `developer.setFaceMode`. */
export const faceModeSchema = z.enum(['dom', 'gpu-canvas', 'gpu-overlay']);

export { pressureCurveSchema } from '../properties';

/** Builds the session-scoped operator set over `PaintOperatorSession`. */
export function createPaintOperators(): readonly AnyOperator<PaintOperatorSession>[] {
  const documentOperator = defineDocumentOperator<PaintOperatorSession>();
  const localOperator = <Schema extends z.ZodType | undefined = undefined>(
    definition: OperatorDefinition<PaintOperatorSession, Schema>
  ) => defineOperator(definition);
  const runLayer = (s: PaintOperatorSession, action: LayerAction, requestId: string) =>
    s.operate({ id: documentOperations.layer.id, params: action }, requestId);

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
    }),

    // History
    documentOperator({
      ...documentOperations.undo,
      gremlin: standardGremlinOperators['history.undo'],
      run: (s, _params, requestId) => s.operate({ id: documentOperations.undo.id }, requestId)
    }),
    documentOperator({
      ...documentOperations.redo,
      gremlin: standardGremlinOperators['history.redo'],
      run: (s, _params, requestId) => s.operate({ id: documentOperations.redo.id }, requestId)
    }),
    documentOperator({
      ...documentOperations.historySource,
      run: (s, params, requestId) => s.operate({ id: documentOperations.historySource.id, params }, requestId)
    }),

    // Layers
    documentOperator({
      id: 'layer.add',
      gremlin: standardGremlinOperators['layer.add'],
      scope: 'document',
      modal: 'edit',
      label: 'Add layer',
      category: 'layer',
      description: 'Adds a new empty raster layer.',
      params: z.object({ place: layerPlaceSchema.optional() }).optional(),
      when: (s) => !layerCommand('add', s.engine.state(), s.ready()).disabled,
      run: (s, params, requestId) => runLayer(s, { type: 'add', ...(params?.place ? { place: params.place } : {}) }, requestId)
    }),
    documentOperator({
      id: 'layer.addGroup',
      gremlin: standardGremlinOperators['layer.addGroup'],
      scope: 'document',
      modal: 'edit',
      label: 'Add folder',
      category: 'layer',
      description: 'Adds a new layer folder.',
      params: z.object({ place: layerPlaceSchema.optional() }).optional(),
      when: (s) => s.ready(),
      run: (s, params, requestId) =>
        runLayer(s, { type: 'add-group', ...(params?.place ? { place: params.place } : {}) }, requestId)
    }),
    documentOperator({
      id: 'layer.duplicate',
      gremlin: standardGremlinOperators['layer.duplicate'],
      scope: 'document',
      modal: 'edit',
      label: 'Duplicate layer',
      category: 'layer',
      description: 'Duplicates the active or specified layer.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s, params) => layerTargetAvailable(s, 'duplicate', params?.id),
      run: (s, params, requestId) =>
        runLayer(s, layerCommand('duplicate', s.engine.state(), s.ready(), params?.id).action, requestId)
    }),
    documentOperator({
      id: 'layer.delete',
      gremlin: standardGremlinOperators['layer.delete'],
      scope: 'document',
      modal: 'edit',
      label: 'Delete layer',
      category: 'layer',
      description: 'Deletes the active or specified layer while keeping at least one raster layer.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s, params) => layerTargetAvailable(s, 'delete', params?.id),
      run: (s, params, requestId) =>
        runLayer(s, layerCommand('delete', s.engine.state(), s.ready(), params?.id).action, requestId)
    }),
    documentOperator({
      id: 'layer.mergeDown',
      gremlin: standardGremlinOperators['layer.mergeDown'],
      scope: 'document',
      modal: 'edit',
      label: 'Merge down',
      category: 'layer',
      description: 'Merges the active or specified visible raster layer into the visible layer below it.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s, params) => !layerCommand('merge-down', s.engine.state(), s.ready(), params?.id).disabled,
      run: (s, params, requestId) =>
        runLayer(s, layerCommand('merge-down', s.engine.state(), s.ready(), params?.id).action, requestId)
    }),
    documentOperator({
      id: 'layer.moveUp',
      gremlin: standardGremlinOperators['layer.moveUp'],
      scope: 'document',
      modal: 'edit',
      label: 'Move layer up',
      category: 'layer',
      description: 'Moves the active layer up one position among its siblings.',
      when: (s) => !layerCommand('up', s.engine.state(), s.ready()).disabled,
      run: (s, _params, requestId) => runLayer(s, { type: 'move', id: activeLayerId(s), direction: 1 }, requestId)
    }),
    documentOperator({
      id: 'layer.moveDown',
      gremlin: standardGremlinOperators['layer.moveDown'],
      scope: 'document',
      modal: 'edit',
      label: 'Move layer down',
      category: 'layer',
      description: 'Moves the active layer down one position among its siblings.',
      when: (s) => !layerCommand('down', s.engine.state(), s.ready()).disabled,
      run: (s, _params, requestId) => runLayer(s, { type: 'move', id: activeLayerId(s), direction: -1 }, requestId)
    }),
    documentOperator({
      id: 'layer.toggleAlphaLock',
      gremlin: standardGremlinOperators['layer.toggleAlphaLock'],
      scope: 'document',
      modal: 'edit',
      label: 'Lock transparent pixels',
      category: 'layer',
      description: 'Toggles transparent pixel locking on the active raster layer.',
      when: (s) => !layerCommand('lock', s.engine.state(), s.ready()).disabled,
      run: (s, _params, requestId) => runLayer(s, layerCommand('lock', s.engine.state(), s.ready()).action, requestId)
    }),
    documentOperator({
      id: 'layer.toggleClip',
      gremlin: standardGremlinOperators['layer.toggleClip'],
      scope: 'document',
      modal: 'edit',
      label: 'Clip to layer below',
      category: 'layer',
      description: 'Toggles clipping on the active raster layer.',
      when: (s) => !layerCommand('clip', s.engine.state(), s.ready()).disabled,
      run: (s, _params, requestId) => runLayer(s, layerCommand('clip', s.engine.state(), s.ready()).action, requestId)
    }),
    documentOperator({
      id: 'layer.select',
      gremlin: standardGremlinOperators['layer.select'],
      scope: 'document',
      modal: 'edit',
      label: 'Select layer',
      category: 'layer',
      description: 'Makes the specified layer active and optionally selects its pixels or mask as the paint target.',
      params: z.object({ id: z.string(), target: z.enum(['pixels', 'mask']).optional() }),
      when: (s) => s.ready(),
      run: (s, { id, target }, requestId) =>
        runLayer(s, { type: 'select', id, ...(target ? { target } : {}) }, requestId)
    }),
    documentOperator({
      id: 'layer.setVisibility',
      gremlin: standardGremlinOperators['layer.setVisibility'],
      scope: 'document',
      modal: 'edit',
      label: 'Set layer visibility',
      category: 'layer',
      description: 'Shows or hides the active or specified layer.',
      params: z.object({ id: z.string().optional(), visible: z.boolean() }),
      when: (s) => s.ready(),
      run: (s, { id, visible }, requestId) =>
        runLayer(s, { type: 'update', id: activeLayerId(s, id), patch: { visible } }, requestId)
    }),
    documentOperator({
      ...documentOperations.opacity,
      gremlin: standardGremlinOperators['layer.setOpacity'],
      run: (s, { id, opacity }, requestId) =>
        s.operate({
          id: documentOperations.opacity.id, params: { id: activeLayerId(s, id), opacity }
        }, requestId)
    }),
    documentOperator({
      id: 'layer.setBlend',
      gremlin: standardGremlinOperators['layer.setBlend'],
      scope: 'document',
      modal: 'edit',
      label: 'Set layer blend mode',
      category: 'layer',
      description: 'Sets the blend mode on the active or specified layer.',
      params: z.object({ id: z.string().optional(), blend: layerBlendSchema }),
      run: (s, { id, blend }, requestId) =>
        runLayer(s, { type: 'update', id: activeLayerId(s, id), patch: { blend } }, requestId)
    }),
    documentOperator({
      id: 'layer.setName',
      scope: 'document',
      modal: 'edit',
      label: 'Rename layer',
      category: 'layer',
      description: 'Sets the name of the active or specified layer.',
      params: z.object({ id: z.string().optional(), name: z.string() }),
      when: (s) => s.ready(),
      run: (s, { id, name }, requestId) =>
        runLayer(s, { type: 'update', id: activeLayerId(s, id), patch: { name } }, requestId)
    }),
    documentOperator({
      id: 'layer.move',
      scope: 'document',
      modal: 'edit',
      label: 'Move layer',
      category: 'layer',
      description: 'Swaps a layer with the sibling above (1) or below (-1) it.',
      params: z.object({ id: z.string(), direction: z.union([z.literal(-1), z.literal(1)]) }),
      when: (s) => s.ready(),
      run: (s, { id, direction }, requestId) => runLayer(s, { type: 'move', id, direction }, requestId)
    }),
    documentOperator({
      id: 'layer.addMask',
      gremlin: standardGremlinOperators['layer.addMask'],
      scope: 'document',
      modal: 'edit',
      label: 'Add layer mask',
      category: 'layer',
      description: 'Adds a raster mask to the active or specified layer and targets it for painting.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => s.ready(),
      run: (s, params, requestId) =>
        runLayer(s, { type: 'add-mask', id: activeLayerId(s, params?.id) }, requestId)
    }),
    documentOperator({
      id: 'layer.deleteMask',
      gremlin: standardGremlinOperators['layer.deleteMask'],
      scope: 'document',
      modal: 'edit',
      label: 'Delete layer mask',
      category: 'layer',
      description: 'Removes the mask from the active or specified layer.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => s.ready(),
      run: (s, params, requestId) =>
        runLayer(s, { type: 'delete-mask', id: activeLayerId(s, params?.id) }, requestId)
    }),
    documentOperator({
      id: 'layer.applyMask',
      gremlin: standardGremlinOperators['layer.applyMask'],
      scope: 'document',
      modal: 'edit',
      label: 'Apply layer mask',
      category: 'layer',
      description: 'Multiplies the mask into the active or specified raster layer’s pixels and removes the mask.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => s.ready(),
      run: (s, params, requestId) =>
        runLayer(s, { type: 'apply-mask', id: activeLayerId(s, params?.id) }, requestId)
    }),
    documentOperator({
      ...documentOperations.maskOverlay,
      gremlin: standardGremlinOperators['layer.setMaskOverlay'],
      run: (s, params, requestId) => s.operate({ id: documentOperations.maskOverlay.id, params }, requestId)
    }),
    documentOperator({
      ...documentOperations.maskPaint,
      gremlin: standardGremlinOperators['layer.setMaskPaint'],
      run: (s, params, requestId) => s.operate({ id: documentOperations.maskPaint.id, params }, requestId)
    }),
    documentOperator({
      ...documentOperations.blending,
      run: (s, params, requestId) => s.operate({ id: documentOperations.blending.id, params }, requestId)
    }),
    documentOperator({
      id: 'layer.toggleLinearBlending',
      gremlin: standardGremlinOperators['layer.toggleLinearBlending'],
      scope: 'document',
      modal: 'edit',
      label: 'Smooth color',
      category: 'layer',
      description: 'Toggles linear-light layer compositing (Smooth color).',
      run: (s, _params, requestId) =>
        s.operate({ id: documentOperations.blending.id, params: { linear: !s.engine.state().linearBlending } }, requestId)
    }),
    documentOperator({
      ...propertyOperations.layer,
      run: (s, params, requestId) => s.operate({ id: documentOperations.layer.id, params }, requestId)
    }),

    // Brush & Presets
    localOperator({
      id: 'brush.update',
      label: 'Adjust brush',
      description: 'Updates the supplied settings of the active brush.',
      params: brushSettingsPatch,
      run: (s, patch) => s.tools.updateBrush(patch)
    }),
    localOperator({
      ...propertyOperations.brushSize,
      gremlin: standardGremlinOperators['brush.setSize'],
      run: (s, { size }) => {
        const rejection = brushSizeRejection(size, s.tools.brush());
        if (rejection !== undefined) {
          return new OperatorUnavailable(rejection);
        }

        s.tools.updateBrush({ size });
      }
    }),
    documentOperator({
      ...propertyOperations.brushSetting,
      when: (s, params) => !params || brushSettingAvailable(propertyBrushSetting(params.id)!, s.brushSettings.latest()),
      run: async (s, { id, value }) => {
        const current = s.brushSettings.latest();
        const next = current && patchBrushSetting(propertyBrushSetting(id)!.setting, current, value);
        if (next === undefined || next === current?.text) {
          return { status: 'noop', reason: 'The setting is unchanged.' };
        }

        const edit = await s.brushSettings.edit(next);
        if (edit.status === 'failed') {
          throw new Error(edit.message);
        }

        return settleBrushEdit(edit);
      }
    }),
    documentOperator({
      id: 'brush.editSettingsDocument',
      label: 'Edit brush settings document',
      scope: 'session',
      modal: 'view',
      description: 'Applies the next brush settings document, with the same field ordering and publication as brush.setSetting.',
      params: z.object({ text: z.string() }),
      run: async (s, { text }) => settleBrushEdit(await s.brushSettings.edit(text))
    }),
    localOperator({
      id: 'brush.captureSettingsCheckpoint',
      label: 'Capture brush settings checkpoint',
      description: 'Returns a checkpoint ID for reverting or saving a copy within the current brush selection.',
      when: (s) => s.brushCheckpoints !== undefined,
      run: (s) => s.brushCheckpoints!.capture()
    }),
    localOperator({
      id: 'brush.revertSettings',
      label: 'Revert brush settings',
      description: 'Restores the brush settings at the checkpoint and discards pending edits to this selection.',
      params: z.object({ checkpoint: z.string().min(1) }),
      when: (s, params) => canUseBrushCheckpoint(s, params?.checkpoint),
      run: (s, { checkpoint }) => s.brushCheckpoints!.revert(checkpoint)
    }),
    localOperator({
      id: 'brush.saveSettingsAs',
      label: 'Save brush settings as a new preset',
      description: 'Waits for the edited brush, saves it as a new preset, and restores the source from the checkpoint.',
      params: z.object({ name: z.string().min(1), checkpoint: z.string().min(1) }),
      when: (s, params) => canUseBrushCheckpoint(s, params?.checkpoint),
      run: (s, { name, checkpoint }) => s.brushCheckpoints!.saveAs(checkpoint, name)
    }),
    localOperator({
      id: 'brush.scaleSize',
      gremlin: standardGremlinOperators['brush.scaleSize'],
      label: 'Scale brush size',
      category: 'brush',
      description: 'Multiplies the active brush size by `factor`.',
      params: z.object({ factor: z.number().positive() }),
      run: (s, { factor }) => s.tools.scaleSize(factor)
    }),
    localOperator({
      ...propertyOperations.brushOpacity,
      gremlin: standardGremlinOperators['brush.setOpacity'],
      run: (s, { opacity }) => s.tools.updateBrush({ opacity })
    }),
    documentOperator({
      id: 'brush.usePreset',
      label: 'Use brush preset',
      category: 'brush',
      scope: 'session',
      modal: 'view',
      description: 'Paints with preset `id`; keeps the eraser active unless the preset itself erases.',
      params: z.object({ id: z.string().min(1) }),
      run: (s, { id }) => settlePreset(s.usePreset(id))
    }),
    documentOperator({
      id: 'brush.selectPreset',
      label: 'Set brush slot preset',
      scope: 'session',
      modal: 'view',
      description: 'Selects a preset for a brush slot without switching tools.',
      params: z.object({ id: z.string().min(1), slot: z.enum(['brush', 'eraser']).optional() }),
      run: (s, { id, slot }) => settlePreset(s.choosePreset(id, slot))
    }),
    documentOperator({
      id: 'brush.choosePreset',
      label: 'Choose brush preset',
      category: 'brush',
      scope: 'session',
      modal: 'view',
      description: 'Selects preset `id` on the brush tool, or on the eraser tool when the preset erases.',
      params: z.object({ id: z.string().min(1) }),
      run: (s, { id }) => {
        const chosen = s.library.find(id);
        const slot = chosen && presetErases(chosen) ? 'eraser' : 'brush';
        if (s.tool() !== slot) {
          s.chooseTool(slot);
        }

        return settlePreset(s.choosePreset(id, slot));
      }
    }),
    localOperator({
      id: 'brush.managePreset',
      label: 'Manage brush presets',
      description: 'Resets, renames, saves, or deletes a preset, stops using a preset pending deletion, or sets shared brush sizing.',
      params: brushPresetParams,
      run: (s, params) => {
        switch (params.action) {
          case 'reset': return s.tools.resetPreset(params.id);
          case 'save': return s.tools.savePreset();
          case 'save-as': return s.tools.savePresetAs(params.name, params.groups);
          case 'rename': return renamePreset(s.library, params.id, params.name);
          case 'delete': return s.tools.deletePreset(params.id);
          case 'abandon': return s.tools.abandonPreset(params.id);
          case 'shared-size': return s.tools.setSharedSize(params.shared);
        }
      }
    }),
    localOperator({
      id: 'brush.importPreset',
      label: 'Import prepared brush preset',
      description: 'Stores a prepared preset and its decoded coverage. Importing the same source replaces it in place. Returns its ID.',
      params: preparedBrushParams,
      run: async (s, { preset, resources }) => (await s.library.importPreset(preset, resources)).id
    }),
    localOperator({
      id: 'brush.importFile',
      hostOnly: true,
      label: 'Import brush file',
      category: 'brush',
      description: 'Imports brushes from a `.paintbrush` archive into the library.',
      params: z.object({ file: z.instanceof(File) }),
      run: async (s, { file }) => {
        const { importPaintbrush } = await loadPaintbrushFile();
        const result = await importPaintbrush(new Uint8Array(await file.arrayBuffer()), s.library);
        if (result.imported === 0 && result.rejected.length) {
          throw new Error(result.rejected.join('\n'));
        }

        return result;
      }
    }),
    localOperator({
      id: 'brush.exportFile',
      label: 'Export brush file',
      category: 'brush',
      description: 'Exports the specified brush preset as a `.paintbrush` download.',
      params: z.object({ id: z.string().min(1) }),
      run: async (s, { id }) => {
        const selected = s.library.find(id);
        if (!selected) {
          throw new Error('Brush no longer exists');
        }

        const images = await (selected.abrDocument ? s.library.assets(selected) : s.library.resources(selected));
        if (images.isErr()) {
          throw new Error(images.error.message);
        }

        const { exportPaintbrush } = await loadPaintbrushFile();
        const bytes = await exportPaintbrush(selected, images.value);
        downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), `${selected.name}.paintbrush`);
      }
    }),

    // Color
    localOperator({
      id: 'color.configurePicker',
      label: 'Configure color picker',
      description: 'Sets the sample size and whether the picker samples the view or the active layer.',
      params: z.object({ source: z.enum(['view', 'layer']), size: z.literal([1, 3, 5]) }).partial(),
      run: (s, patch) => s.colorPicker.settings.update(patch)
    }),
    localOperator({
      id: 'color.armPicker',
      label: 'Pick color from canvas',
      run: (s) => { s.colorPicker.arm(); }
    }),
    localOperator({
      id: 'color.cancelPicker',
      label: 'Cancel color pick',
      run: (s) => s.colorPicker.cancel()
    }),
    localOperator({
      id: 'mixer.cancelPick',
      label: 'Cancel Mixer Brush pick',
      run: (s) => s.mixer.cancelPick()
    }),
    localOperator({
      id: 'mixer.pick',
      label: 'Pick paint for Mixer Brush',
      when: (s) => s.mixer.available(),
      run: (s) => s.mixer.pick()
    }),
    documentOperator({
      id: 'mixer.command',
      label: 'Change Mixer Brush reservoir',
      scope: 'session',
      modal: 'view',
      params: z.object({ action: z.enum(['load', 'clean']) }),
      when: (s) => s.mixer.available(),
      run: (s, { action }, requestId) => settleEdit(s.mixer.command(action, requestId))
    }),
    localOperator({
      ...propertyOperations.color,
      gremlin: standardGremlinOperators['color.set'],
      run: (s, { color }) => s.setColor(color)
    }),
    localOperator({
      id: 'color.restore',
      label: 'Restore color',
      category: 'color',
      description: 'Restores a cancelled foreground color edit without changing the active tool.',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.tools.updateBrush({ color })
    }),
    localOperator({
      id: 'color.load',
      label: 'Load brush color',
      category: 'color',
      description: 'Loads a color into the brush (and Mixer Brush reservoir when active).',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.loadColor(color)
    }),
    localOperator({
      id: 'color.swap',
      gremlin: standardGremlinOperators['color.swap'],
      label: 'Swap colors',
      category: 'color',
      description: 'Swaps foreground and background colors.',
      run: (s) => s.tools.swapColors()
    }),
    localOperator({
      id: 'color.reset',
      gremlin: standardGremlinOperators['color.reset'],
      label: 'Reset colors',
      category: 'color',
      description: 'Resets foreground and background colors to default.',
      run: (s) => s.tools.resetColors()
    }),
    localOperator({
      id: 'color.remember',
      label: 'Remember recent color',
      category: 'color',
      description: 'Records a settled color in the session’s recent-color history.',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.recentColors.remember(color)
    }),

    // Camera
    localOperator({
      id: 'camera.navigate',
      label: 'Navigate canvas',
      description: 'Sets the canvas center, rotation, zoom, and mirror state.',
      scope: 'view',
      params: z.object({ x: z.number(), y: z.number(), angle: z.number(), zoom: z.number().positive(), mirrored: z.boolean() }),
      run: (s, params) => s.camera.navigate(params)
    }),
    localOperator({
      id: 'camera.present',
      label: 'Refresh canvas',
      scope: 'view',
      run: (s) => s.camera.present()
    }),
    localOperator({
      id: 'camera.zoomBy',
      gremlin: standardGremlinOperators['camera.zoomBy'],
      scope: 'view',
      modal: 'view',
      label: 'Zoom canvas',
      category: 'camera',
      description: 'Zooms around the viewport center by `factor`.',
      params: z.object({ factor: z.number().positive() }),
      run: (s, { factor }) => s.camera.zoomBy(factor)
    }),
    localOperator({
      id: 'camera.resetZoom',
      gremlin: standardGremlinOperators['camera.resetZoom'],
      scope: 'view',
      modal: 'view',
      label: 'Reset zoom',
      category: 'camera',
      description: 'Resets the canvas zoom to 100% around the viewport center.',
      run: (s) => s.camera.resetZoom()
    }),
    localOperator({
      id: 'camera.resetRotation',
      scope: 'view',
      modal: 'view',
      label: 'Reset rotation',
      category: 'camera',
      description: 'Resets the canvas rotation to 0 degrees.',
      run: (s) => s.camera.resetRotation()
    }),
    localOperator({
      id: 'camera.toggleMirror',
      gremlin: standardGremlinOperators['camera.toggleMirror'],
      scope: 'view',
      modal: 'view',
      label: 'Mirror canvas view',
      category: 'camera',
      description: 'Toggles horizontal mirroring of the canvas view.',
      run: (s) => s.camera.toggleMirror()
    }),
    localOperator({
      id: 'camera.reset',
      gremlin: standardGremlinOperators['camera.reset'],
      scope: 'view',
      modal: 'view',
      label: 'Reset view',
      category: 'camera',
      description: 'Returns the canvas to the origin at 100% zoom, unrotated and unmirrored.',
      run: (s) => s.camera.reset()
    }),

    // Symmetry
    documentOperator({
      id: 'symmetry.toggle',
      scope: 'document',
      modal: 'safe',
      gremlin: standardGremlinOperators['symmetry.toggle'],
      label: 'Toggle symmetry',
      category: 'symmetry',
      description: 'Toggles paint symmetry on using the last enabled mode (or vertical) or off.',
      when: (s) => s.canUpdateSymmetry(),
      run: (s, _params, requestId) => runFeature(s, requestId, (send) => s.symmetry.toggle(s.camera.camera(), send))
    }),
    documentOperator({
      ...propertyOperations.symmetryMode,
      gremlin: standardGremlinOperators['symmetry.setMode'],
      when: (s) => s.canUpdateSymmetry(),
      run: (s, { mode }, requestId) => runFeature(s, requestId, (send) => s.symmetry.setMode(mode, s.camera.camera(), send))
    }),
    documentOperator({
      id: 'symmetry.configure',
      label: 'Configure symmetry',
      scope: 'document',
      modal: 'safe',
      params: paintSymmetrySchema,
      when: (s) => s.canUpdateSymmetry(),
      run: (s, settings, requestId) => runFeature(s, requestId, (send) => s.symmetry.update(settings, send))
    }),

    // Frames
    documentOperator({
      id: 'frame.edit',
      label: 'Edit frames',
      scope: 'document',
      modal: 'safe',
      params: z.discriminatedUnion('action', [
        z.object({ action: z.literal('add') }),
        z.object({ action: z.literal('activate'), id: z.string().optional() }),
        z.object({ action: z.literal('rename'), id: z.string(), name: z.string() }),
        z.object({
          action: z.literal('resize'),
          id: z.string(),
          rect: z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() })
        }),
        z.object({ action: z.literal('remove'), id: z.string() })
      ]),
      when: (s) => s.frames.canUpdate(),
      run: (s, params, requestId) => runFeature(s, requestId, (send) => {
        switch (params.action) {
          case 'add': return s.frames.add(send);
          case 'activate': return s.frames.activate(params.id, send);
          case 'rename': return s.frames.rename(params.id, params.name, send);
          case 'resize': return s.frames.resize(params.id, params.rect, send);
          case 'remove': return s.frames.remove(params.id, send);
        }
      })
    }),
    localOperator({
      id: 'frame.goTo',
      label: 'Fit frame in view',
      scope: 'view',
      params: z.object({ id: z.string() }),
      run: (s, { id }) => s.frames.goTo(id)
    }),

    // Transform
    localOperator({
      id: 'transform.editPreview',
      label: 'Edit transform preview',
      scope: 'view',
      modal: 'transform-contact',
      description: 'Moves the preview box or changes its settings, orientation, or warp.',
      params: transformPreviewParams,
      when: (s) => s.transform.active(),
      run: (s, params) => {
        switch (params.action) {
          case 'box': return s.transform.setBox(params.box);
          case 'settings': return s.transform.setSettings(params.patch);
          case 'flip': return s.transform.flip(params.axis);
          case 'rotate': return s.transform.rotate();
          case 'distort': return s.transform.distort(params.on);
          case 'warp': return s.transform.warp(params.on);
          case 'warp-grid': return s.transform.warpGrid(params.cells);
        }
      }
    }),
    localOperator({
      id: 'transform.reset',
      label: 'Reset transform preview',
      scope: 'view',
      when: (s) => s.transform.active(),
      run: (s) => s.transform.reset()
    }),
    documentOperator({
      id: 'transform.toggle',
      gremlin: { weight: 2, transform: 'open' },
      scope: 'document',
      modal: 'safe',
      label: 'Transform',
      category: 'transform',
      description: 'Starts transforming the selection or active layer, or applies the transform in progress.',
      run: (s, _params, requestId) => settleEdit(s.toggleTransform(requestId))
    }),
    documentOperator({
      id: 'transform.confirm',
      gremlin: { weight: 4, transform: 'close' },
      scope: 'document',
      modal: 'transform-contact',
      label: 'Apply transform',
      category: 'transform',
      description: 'Applies the active transform.',
      when: (s) => s.transform.active(),
      run: (s, _params, requestId) => settleEdit(s.transform.end(requestId))
    }),
    documentOperator({
      id: 'transform.cancel',
      gremlin: { weight: 4, transform: 'close' },
      scope: 'document',
      modal: 'transform-contact',
      label: 'Cancel transform',
      category: 'transform',
      description: 'Cancels the active transform without modifying pixels.',
      when: (s) => s.transform.active(),
      run: (s, _params, requestId) =>
        settleEdit(s.transform.cancelAndWait(requestId), { status: 'rolled-back', reason: 'Transform canceled.', canceledModal: true })
    }),

    // Local undo
    localOperator({
      id: 'localUndo.setDepth',
      label: 'Set Local Undo depth',
      scope: 'view',
      params: z.object({ depth: z.number().int().positive() }),
      run: (s, { depth }) => s.localUndo.setDepth(depth)
    }),
    documentOperator({
      id: 'localUndo.configure',
      label: 'Configure Local Undo',
      scope: 'document',
      modal: 'safe',
      params: z.object({
        mode: z.enum(['brush', 'lasso', 'tap']), area: z.enum(['new', 'add', 'remove']),
        size: z.number(), hardness: z.number()
      }).partial(),
      run: (s, patch, requestId) => {
        const applied = s.localUndo.update(patch, requestId);
        return applied ? settleEdit(applied, { status: 'committed' }) : { status: 'committed' };
      }
    }),
    localOperator({
      id: 'localUndo.choose',
      label: 'Local undo',
      category: 'local-undo',
      description: 'Chooses the local undo tool and opens its settings window.',
      run: (s) => s.chooseLocalUndo()
    }),
    documentOperator({
      id: 'localUndo.apply',
      scope: 'document',
      modal: 'safe',
      label: 'Apply local undo',
      category: 'local-undo',
      description: 'Commits the open local undo preview as one undo step.',
      when: (s) => s.localUndo.open(),
      run: (s, _params, requestId) => settleEdit(s.localUndo.apply(requestId))
    }),
    documentOperator({
      id: 'localUndo.cancel',
      scope: 'document',
      modal: 'safe',
      label: 'Cancel local undo',
      category: 'local-undo',
      description: 'Discards the open local undo preview without modifying pixels.',
      when: (s) => s.localUndo.open(),
      run: (s, _params, requestId) =>
        settleEdit(s.localUndo.cancelAndWait(requestId), { status: 'rolled-back', reason: 'Local Undo canceled.', canceledModal: true })
    }),

    // QuickShape
    localOperator({
      id: 'quickShape.configure',
      label: 'Configure QuickShape',
      description: 'Enables QuickShape or changes how long a held stroke takes to snap.',
      params: z.object({ enabled: z.boolean(), delay: z.number() }).partial(),
      run: (s, patch) => s.quickShape.update(patch)
    }),
    localOperator({
      id: 'quickShape.toggle',
      label: 'QuickShape',
      category: 'quickshape',
      description: 'Toggles snapping held strokes into clean geometric shapes.',
      run: (s) => s.quickShape.update({ enabled: !s.quickShape.settings().enabled })
    }),

    // File
    documentOperator({
      ...documentOperations.import,
      run: (s, params, requestId) => s.operate({ id: documentOperations.import.id, params }, requestId)
    }),
    documentOperator({
      ...documentOperations.download,
      run: (s, _params, requestId) => s.operate({ id: documentOperations.download.id }, requestId)
    }),
    documentOperator({
      ...documentOperations.png,
      run: (s, params, requestId) => s.operate({ id: documentOperations.png.id, params }, requestId)
    }),
    documentOperator({
      ...documentOperations.psd,
      run: (s, params, requestId) => s.operate({ id: documentOperations.psd.id, params }, requestId)
    }),
    documentOperator({
      ...documentOperations.folder,
      params: z.object({ action: z.enum(['save', 'open', 'unlink', 'allow']) }),
      when: (s, params) => !params || (params.action !== 'save' && params.action !== 'open') || s.drawingFolder.supported,
      run: async (s, { action }, requestId) => {
        let outcome: Promise<OperationSettlement> | undefined;
        await s.drawingFolder[action]((params) => {
          outcome = s.operate({ id: documentOperations.folder.id, params }, requestId);
        });
        return outcome ?? { status: 'noop', reason: 'The drawing folder did not change.' };
      }
    }),
    documentOperator({
      id: 'file.placeImage',
      hostOnly: true,
      scope: 'document',
      modal: 'edit',
      label: 'Place image',
      category: 'file',
      description: 'Places an image file as a new layer centered in the current view.',
      params: z.object({ file: z.instanceof(File) }),
      run: (s, { file }, requestId) => s.placeImage(file, requestId)
    }),

    // Drawing connection. Each replaces the engine, whose disposal rolls back an open transform preview, so the modal
    // policy refuses them mid-transform (master let them start and left the box without its pixels).
    localOperator({
      id: 'document.setWorkerEnabled',
      label: 'Set drawing worker mode',
      modal: 'edit',
      description: 'Switches a ready drawing after a checkpoint, or restarts an unavailable engine in the selected mode.',
      params: z.object({ enabled: z.boolean() }),
      when: (s) => s.drawingConnection?.canSwitchWorker() ?? false,
      run: (s, { enabled }) => s.drawingConnection!.setWorkerEnabled(enabled)
    }),
    localOperator({
      id: 'document.retryDrawing',
      label: 'Retry opening the drawing',
      modal: 'edit',
      description: 'Restarts an unavailable drawing engine in its current mode.',
      when: (s) => s.drawingConnection !== undefined,
      run: (s) => s.drawingConnection!.retry()
    }),
    localOperator({
      id: 'document.takeOverDrawing',
      label: 'Take over drawing storage',
      modal: 'replace',
      description: 'Reopens a drawing whose storage lock was held by another tab.',
      when: (s) => s.drawingConnection?.canTakeOver() ?? false,
      run: (s) => s.drawingConnection!.takeOver()
    }),

    // Session (Enter / Escape semantics)
    documentOperator({
      id: 'session.confirm',
      label: 'Confirm active edit',
      category: 'session',
      scope: 'document',
      modal: 'safe',
      description: 'Applies an open local undo, active transform, or open polygon selection.',
      run: (s, _params, requestId) => {
        if (s.localUndo.open()) {
          return settleEdit(s.localUndo.apply(requestId));
        }

        if (s.transform.active()) {
          return settleEdit(s.transform.end(requestId));
        }

        return settleEdit(s.selection.finish(requestId));
      }
    }),
    documentOperator({
      id: 'session.cancel',
      label: 'Cancel active work',
      category: 'session',
      scope: 'document',
      modal: 'safe',
      description: 'Cancels QuickShape, local undo, transform, color/paint picks, navigation puck, or selection.',
      run: async (s, _params, requestId) => {
        s.quickShape.cancel();
        // Escape ends a local undo session without deselecting.
        if (s.localUndo.open()) {
          return settleEdit(s.localUndo.cancelAndWait(requestId), {
            status: 'rolled-back', reason: 'Local Undo canceled.', canceledModal: true
          });
        }

        const transform = s.transform.cancelAndWait();
        s.mixer.cancelPick();
        s.colorPicker.cancel();
        s.camera.navigation.close();
        // Escape ends a selection gesture, and otherwise deselects.
        const drawing = s.selection.drawing();
        if (drawing) {
          s.selection.cancel();
        }

        // Keep Escape's original ordering: close the overlays and post the stroke cancellation in the same turn.
        const outline = drawing ? undefined : s.selection.clear();
        const stroke = s.operate({ id: documentOperations.cancelStroke.id }, requestId);
        const [preview, selected, canceled] = await Promise.all([transform, outline, stroke]);
        if (preview) {
          return settleEdit(preview, { status: 'rolled-back', reason: 'Transform canceled.', canceledModal: true });
        }

        const strokeChanged = canceled.status === 'rolled-back' || canceled.status === 'committed';
        return !strokeChanged && selected ? settleEdit(selected) : canceled;
      }
    }),

    // Windows
    localOperator({
      id: 'window.toggle',
      label: 'Toggle window',
      category: 'window',
      description: 'Opens or closes a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.toggle(id)
    }),
    localOperator({
      id: 'window.open',
      label: 'Open window',
      category: 'window',
      description: 'Opens a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.open(id)
    }),
    localOperator({
      id: 'window.close',
      label: 'Close window',
      category: 'window',
      description: 'Closes a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.close(id)
    }),

    // View
    localOperator({
      id: 'view.configure',
      label: 'Configure pixel display',
      description: 'Sets pixel smoothing or the pixel grid for the canvas view.',
      scope: 'view',
      params: z.object({ smoothPixels: z.boolean(), pixelGrid: z.boolean() }).partial(),
      run: (s, patch) => s.viewOptions.update(patch)
    }),
    localOperator({
      id: 'view.toggleFullscreen',
      scope: 'view',
      modal: 'view',
      label: 'Full screen',
      category: 'view',
      description: 'Enters or exits browser full-screen mode.',
      when: (s) => s.fullscreen.shown && !s.fullscreen.props.disabled,
      run: (s) => s.fullscreen.props.onClick()
    }),

    // Pen
    localOperator({
      ...propertyOperations.pressureCurve,
      run: (s, { curve }) => s.pressureCalibration.save(curve)
    }),
    localOperator({
      id: 'pen.resetCurve',
      label: 'Reset pen pressure curve',
      category: 'pen',
      description: 'Resets the device’s pen pressure curve to linear (uncalibrated).',
      when: (s) => !!s.pressureCalibration.calibration(),
      run: (s) => s.pressureCalibration.reset()
    }),

    // Developer
    localOperator({
      id: 'developer.toggleDebug',
      scope: 'view',
      modal: 'view',
      label: 'Toggle wireframe debug',
      category: 'developer',
      description: 'Toggles the canvas tile/page wireframe and palm rejection debug overlay.',
      run: (s) => { s.developer.setDebug(!s.developer.debug()); }
    }),
    localOperator({
      id: 'developer.toggleLiveTail',
      scope: 'view',
      modal: 'view',
      label: 'Toggle live tail',
      category: 'developer',
      description: 'Toggles the disposable stroke tail preview between the last sample and the pen.',
      run: (s) => { s.developer.setLiveTail(!s.developer.liveTail()); }
    }),
    localOperator({
      id: 'developer.toggleAdaptiveQuality',
      scope: 'view',
      modal: 'view',
      label: 'Toggle adaptive quality',
      category: 'developer',
      description: 'Toggles adaptive brush level-of-detail rendering.',
      run: (s) => { s.developer.setAdaptiveQuality(!s.developer.adaptiveQuality()); }
    }),
    localOperator({
      id: 'developer.togglePenCursor',
      scope: 'view',
      modal: 'view',
      label: 'Toggle pen cursor',
      category: 'developer',
      description: 'Toggles keeping the pen cursor visible while drawing.',
      run: (s) => { s.developer.setShowPenCursor(!s.developer.showPenCursor()); }
    }),
    localOperator({
      id: 'developer.togglePredictStrokes',
      scope: 'view',
      modal: 'view',
      label: 'Toggle stroke prediction',
      category: 'developer',
      description: 'Toggles drawing predicted pen samples ahead of the stroke.',
      run: (s) => s.developer.setPredictStrokes(!s.developer.predictStrokes())
    }),
    localOperator({
      id: 'developer.toggleInkTrail',
      scope: 'view',
      modal: 'view',
      label: 'Toggle ink trail',
      category: 'developer',
      description: 'Toggles the browser compositor ink trail between engine frames.',
      run: (s) => s.developer.setInkTrail(!s.developer.inkTrail())
    }),
    localOperator({
      id: 'developer.toggleWarmGpu',
      scope: 'view',
      modal: 'view',
      label: 'Toggle GPU hover warm-up',
      category: 'developer',
      description: 'Toggles keeping the GPU clock warm while the pen hovers.',
      run: (s) => s.developer.setWarmGpu(!s.developer.warmGpu())
    }),
    localOperator({
      id: 'developer.togglePerformanceMonitor',
      scope: 'view',
      modal: 'view',
      label: 'Toggle performance monitor',
      category: 'developer',
      description: 'Toggles the frame-cost monitor overlay.',
      run: (s) => { s.developer.setPerformanceMonitor(!s.developer.performanceMonitor()); }
    }),
    localOperator({
      id: 'developer.setFaceMode',
      label: 'Set LEGO face mode',
      category: 'developer',
      description: 'Selects how LEGO part faces render (`dom`, `gpu-canvas`, or `gpu-overlay`).',
      params: z.object({ mode: faceModeSchema }),
      run: (s, { mode }) => s.developer.setFaceMode(mode)
    })
  ];
}

/** Distinguishes a stale layer ID from a command that cannot run on an existing layer. */
function layerTargetAvailable(session: PaintOperatorSession, command: 'delete' | 'duplicate', target?: string) {
  const state = session.engine.state();
  const id = target ?? state.activeId;
  if (!state.nodes.some((node) => node.id === id)) {
    return new OperatorUnavailable(`Layer ${id} does not exist.`, 'missing-target');
  }

  return !layerCommand(command, state, session.ready(), id).disabled;
}

/** Resolves an omitted layer target against the most recent editor state. */
function activeLayerId(session: PaintOperatorSession, id?: string) {
  return id ?? latest(session.engine.state).activeId;
}

function runFeature(
  session: PaintOperatorSession, requestId: string,
  update: (send: (command: Extract<PaintCommand, { type: 'feature' }>) => Promise<OperationSettlement>) => void
) {
  let outcome: Promise<OperationSettlement> | undefined;
  update(({ type: _type, ...params }) => {
    outcome = session.operate({ id: documentOperations.feature.id, params }, requestId);
    return outcome;
  });
  return outcome ?? { status: 'noop', reason: 'The feature settings did not change.' } as const;
}

type PresetReply = Promise<Result<void, PaintError> | undefined>;

async function settlePreset(reply: PresetReply): Promise<OperationSettlement> {
  const result = await reply;
  if (!result) {
    return { status: 'refused', code: 'missing-target', reason: 'The brush preset no longer exists.' };
  }

  if (result.isErr() && result.error.kind === 'aborted') {
    return { status: 'noop', reason: 'Another brush choice superseded this one.' };
  }

  return settleEdit(result);
}


function settleBrushEdit(edit: BrushEdit): EditorSettlement {
  switch (edit.status) {
    case 'published': return { status: 'committed', value: edit.status };
    case 'superseded': return { status: 'noop', reason: 'A later brush edit superseded this setting.', value: edit.status };
    case 'failed': return { status: 'refused', code: 'failed', reason: edit.message, value: edit.status };
  }
}

function canUseBrushCheckpoint(session: PaintOperatorSession, id: string | undefined) {
  if (!session.brushCheckpoints) {
    return false;
  }

  return id === undefined || session.brushCheckpoints.has(id) ||
    new OperatorUnavailable('This checkpoint no longer belongs to the current brush selection.', 'missing-target');
}

function renamePreset(library: Pick<PaintOperatorSession['library'], 'find' | 'update'>, id: string, name: string) {
  const preset = library.find(id);
  if (!preset) {
    return new OperatorUnavailable('The brush preset no longer exists.', 'missing-target');
  }

  if (preset.builtIn) {
    return new OperatorUnavailable('Built-in brush presets cannot be renamed.');
  }

  if (preset.name === name) {
    return false;
  }

  library.update(id, { name });
}

const presetGroup = z.enum(Object.keys(presetGroups) as (keyof typeof presetGroups)[]);
const brushPresetActions = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['reset', 'delete', 'abandon']), id: z.string().min(1) }),
  z.object({ action: z.literal('save') }),
  z.object({
    action: z.literal('save-as'),
    name: z.string().min(1),
    groups: z.array(presetGroup).optional()
  }),
  z.object({ action: z.literal('rename'), id: z.string().min(1), name: z.string().trim().min(1) }),
  z.object({ action: z.literal('shared-size'), shared: z.boolean() })
]);

// Keep an object at the root for MCP discovery and validate each action's required fields at dispatch.
const brushPresetParams = z.object({
  action: z.enum(['reset', 'delete', 'abandon', 'save', 'save-as', 'rename', 'shared-size']),
  id: z.string().optional(), name: z.string().optional(), groups: z.array(presetGroup).optional(),
  shared: z.boolean().optional()
}).pipe(brushPresetActions);

const brushSettingsPatch = z.object({
  color: z.string(), backgroundColor: z.string(), size: z.number(), hardness: z.number(),
  flow: z.number(), opacity: z.number(), spacing: z.number(), pressureSize: z.boolean(),
  pressureFlow: z.boolean(), mixing: z.enum(['linear', 'classic']), tool: z.enum(['brush', 'eraser']),
  engine: z.object({ id: z.string().min(1), settings: z.unknown() }),
  stroke: z.object({
    mode: z.enum(['none', 'studio', 'normal', 'smooth', 'stabilizer']),
    normal: z.number(), smooth: z.number(), stabilizer: z.number(), catchUp: z.boolean()
  })
}).partial();

const brushDimension = z.number().int().min(1).max(16384);
const brushCoverage = z.object({
  id: z.string().min(1).max(512).refine((id) => id.trim().length > 0),
  width: brushDimension, height: brushDimension, format: z.literal('r8unorm'),
  pixels: z.union([z.array(z.number().int().min(0).max(255)), z.instanceof(Uint8Array)])
}).refine(({ pixels, width, height }) => pixels.length === width * height, {
  path: ['pixels'], message: 'Provide exactly width × height coverage bytes.'
}).transform(({ pixels, ...resource }) => ({ ...resource, pixels: new Uint8Array(pixels) }));

const preparedBrushParams = z.object({
  preset: z.object({
    name: z.string().min(1), source: z.string().min(1), settings: brushSettingsPatch,
    abrDocument: z.string().optional(), nativeDocument: z.string().optional(),
    resourceIds: z.array(z.string()).optional(), assetIds: z.array(z.string()).optional(),
    derivedFrom: z.string().optional()
  }),
  resources: z.array(brushCoverage)
});

const point = z.object({ x: z.number(), y: z.number() });
const transformPreviewParams = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('box'),
    box: z.object({
      offset: point, scale: point, angle: z.number(), pivot: point.optional(),
      corners: z.tuple([point, point, point, point]).optional(),
      warp: z.array(point).refine((points) => warpCells(points) !== undefined, 'Invalid warp grid.').optional()
    })
  }),
  z.object({
    action: z.literal('settings'),
    patch: z.object({
      proportional: z.boolean(), interpolation: z.enum(['smooth', 'pixels']), perspective: z.boolean()
    }).partial()
  }),
  z.object({ action: z.literal('flip'), axis: z.enum(['x', 'y']) }),
  z.object({ action: z.literal('rotate') }),
  z.object({ action: z.literal('distort'), on: z.boolean() }),
  z.object({ action: z.literal('warp'), on: z.boolean() }),
  z.object({ action: z.literal('warp-grid'), cells: z.number().int().min(1).max(maxWarpCells) })
]);
