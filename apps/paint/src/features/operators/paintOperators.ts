import type { LayerAction } from '@app-game/paint-core/document';
import type { PressureCurve } from '@app-game/paint-core/pressureCurve';
import type { PaintSymmetry } from '@app-game/paint-core/symmetry';
import { z } from 'zod';
import { downloadBlob } from '../../shared/downloadBlob';
import type { createBrushTools, createMixerBrush, PaintTool } from '../brush';
import { presetErases, type createBrushLibrary } from '../brush-library';
import type { createPaintCamera } from '../camera';
import type { createCanvasColorPicker } from '../color';
import type { createRecentColors } from '../color/createRecentColors';
import type { createDeveloperSettings } from '../developer';
import type { PaintEngine } from '../engine/createPaintEngine';
import type { createImagePlacement } from '../layers';
import { layerCommand } from '../layers/LayerControls';
import type { createLocalUndo } from '../local-undo';
import type { createPressureCalibration } from '../pressure-calibration';
import type { createQuickShape } from '../quickshape';
import type { createSelection } from '../selection';
import type { createFullscreenToggle } from '../session/createFullscreenToggle';
import type { createSessionWindows } from '../session/createSessionWindows';
import type { createSymmetry } from '../symmetry';
import type { createTransform } from '../transform';
import { defineOperator, type AnyOperator } from './defineOperator';

/** The slice of a drawing session read and invoked by session-level operators. */
export type PaintOperatorSession = {
  ready: PaintEngine['ready'];
  tool: () => PaintTool;
  tools: Pick<
    ReturnType<typeof createBrushTools>,
    'updateBrush' | 'scaleSize' | 'swapColors' | 'resetColors' | 'canClear' | 'setEraserMode'
  >;
  engine: Pick<PaintEngine, 'state' | 'canEdit'>;
  selection: Pick<
    ReturnType<typeof createSelection>,
    'isBusy' | 'drawing' | 'action' | 'selectAll' | 'clear' | 'invert' | 'finish' | 'cancel' | 'setTool'
  >;
  edit: PaintEngine['send'];
  camera: Pick<
    ReturnType<typeof createPaintCamera>,
    'camera' | 'zoomBy' | 'resetZoom' | 'resetRotation' | 'toggleMirror' | 'reset' | 'navigation'
  >;
  symmetry: ReturnType<typeof createSymmetry>;
  mixer: Pick<ReturnType<typeof createMixerBrush>, 'cancelPick'>;
  colorPicker: Pick<ReturnType<typeof createCanvasColorPicker>, 'cancel'>;
  images: ReturnType<typeof createImagePlacement>;
  transform: Pick<ReturnType<typeof createTransform>, 'active' | 'end' | 'cancel'>;
  localUndo: Pick<ReturnType<typeof createLocalUndo>, 'open' | 'apply' | 'cancel'>;
  fullscreen: ReturnType<typeof createFullscreenToggle>;
  recentColors: Pick<ReturnType<typeof createRecentColors>, 'remember'>;
  windows: Pick<ReturnType<typeof createSessionWindows>, 'open' | 'close' | 'toggle'>;
  pressureCalibration: Pick<ReturnType<typeof createPressureCalibration>, 'calibration' | 'save' | 'reset'>;
  quickShape: Pick<ReturnType<typeof createQuickShape>, 'settings' | 'update' | 'cancel'>;
  developer: ReturnType<typeof createDeveloperSettings>;
  library: ReturnType<typeof createBrushLibrary>;
  chooseTool: (next: PaintTool) => void;
  chooseLocalUndo: () => void;
  toggleTransform: () => void;
  choosePreset: (id: string, slot?: 'brush' | 'eraser') => Promise<void>;
  usePreset: (id: string) => void;
  loadColor: (color: string) => void;
  setColor: (color: string) => void;
  toggleTool: (next: 'eraser' | 'lasso' | 'fill' | 'local-undo') => boolean;
  undo: () => void;
  redo: () => void;
  canUpdateSymmetry: () => boolean;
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

/** Symmetry mode values accepted by `symmetry.setMode`. */
export const symmetryModeSchema = z.enum(['off', 'vertical', 'horizontal', 'dual', 'diagonal', 'radial', 'mandala']);

/** Session floating window identifiers accepted by `window.*` operators. */
export const sessionWindowSchema = z.enum(['palette', 'pen', 'pressure', 'local-undo']);

/** Blend modes accepted by raster layers and folders. */
export const layerBlendSchema = z.enum(['normal', 'multiply', 'screen', 'overlay', 'pass-through']);

/** Developer face rendering modes accepted by `developer.setFaceMode`. */
export const faceModeSchema = z.enum(['dom', 'gpu-canvas', 'gpu-overlay']);

/** Pressure curve schema accepted by `pen.saveCurve`. */
export const pressureCurveSchema = z.object({
  points: z.array(z.object({ x: z.number().finite(), y: z.number().finite() })).min(2)
});

/** Placement target within the layer tree. */
export const layerPlaceSchema = z.object({
  parentId: z.string().nullable(),
  anchorId: z.string().optional(),
  side: z.enum(['above', 'below'])
});

/** Validated `LayerAction` union matching `@app-game/paint-core/document`. */
export const layerActionSchema: z.ZodType<LayerAction> = z.union([
  z.object({ type: z.enum(['delete', 'duplicate', 'merge-down', 'ungroup']), id: z.string() }),
  z.object({ type: z.literal('select'), id: z.string(), target: z.enum(['pixels', 'mask']).optional() }),
  z.object({ type: z.enum(['add-mask', 'delete-mask', 'apply-mask']), id: z.string() }),
  z.object({
    type: z.literal('update-mask'),
    id: z.string(),
    patch: z.object({
      enabled: z.boolean().optional(),
      linked: z.boolean().optional(),
      inverted: z.boolean().optional()
    })
  }),
  z.object({ type: z.literal('delete'), ids: z.array(z.string()) }),
  z.object({ type: z.enum(['add', 'add-group']), place: layerPlaceSchema.optional() }),
  z.object({ type: z.literal('group'), ids: z.array(z.string()) }),
  z.object({
    type: z.literal('relocate'),
    id: z.string(),
    clipping: z.boolean().optional(),
    parentId: z.string().nullable(),
    anchorId: z.string().optional(),
    side: z.enum(['above', 'below'])
  }),
  z.object({ type: z.literal('move'), id: z.string(), direction: z.union([z.literal(-1), z.literal(1)]) }),
  z.object({ type: z.literal('reorder'), id: z.string(), index: z.number().int() }),
  z.object({
    type: z.literal('update'),
    id: z.string(),
    patch: z.object({
      name: z.string().optional(),
      visible: z.boolean().optional(),
      opacity: z.number().min(0).max(1).optional(),
      alphaLock: z.boolean().optional(),
      clipping: z.boolean().optional(),
      blend: layerBlendSchema.optional()
    })
  })
]);

/**
 * Builds the session-scoped operator set over `PaintOperatorSession`.
 *
 * Each session gets its own array instance so per-session operator state (the last non-off symmetry mode remembered by
 * `symmetry.toggle`) stays scoped to that session.
 */
export function createPaintOperators(): readonly AnyOperator<PaintOperatorSession>[] {
  /** Last enabled symmetry mode remembered for this session; defaults to vertical. */
  let rememberedSymmetryMode: Exclude<PaintSymmetry['mode'], 'off'> = 'vertical';

  const setSymmetryMode = (session: PaintOperatorSession, mode: PaintSymmetry['mode']) => {
    const current = session.symmetry.symmetry();
    const center = current.mode === 'off' ? session.camera.camera() : current;
    const accepted = session.symmetry.update({
      ...current,
      x: center.x,
      y: center.y,
      mode,
      segments: mode === 'mandala' ? Math.max(3, Math.min(10, current.segments)) : current.segments
    });

    if (accepted && mode !== 'off') {
      rememberedSymmetryMode = mode;
    }

    return accepted;
  };

  return [
    // Tools
    defineOperator<PaintOperatorSession, z.ZodObject<{ tool: typeof paintToolSchema }>>({
      id: 'tool.choose',
      label: 'Choose tool',
      category: 'tool',
      description: 'Switches to the specified paint tool.',
      params: z.object({ tool: paintToolSchema }),
      when: (s) => !s.selection.isBusy(),
      run: (s, { tool }) => s.chooseTool(tool)
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ tool: typeof toggleToolSchema }>, boolean>({
      id: 'tool.toggle',
      label: 'Toggle tool',
      category: 'tool',
      description: 'Toggles a tool back to the previous brush slot; returns false when Fill needs a selection.',
      params: z.object({ tool: toggleToolSchema }),
      when: (s) => !s.selection.isBusy(),
      run: (s, { tool }) => s.toggleTool(tool)
    }),
    defineOperator<PaintOperatorSession>({
      id: 'tool.chooseWand',
      label: 'Magic wand',
      category: 'tool',
      description: 'Selects the magic wand selection tool and switches to the lasso tool.',
      when: (s) => !s.selection.isBusy(),
      run: (s) => {
        s.selection.setTool('wand');
        s.chooseTool('lasso');
      }
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ mode: typeof eraserModeSchema }>>({
      id: 'tool.setEraserMode',
      label: 'Set eraser mode',
      category: 'tool',
      description: 'Erases with the current brush (`clear`) or with the eraser’s own preset (`preset`).',
      params: z.object({ mode: eraserModeSchema }),
      when: (s) => s.tools.canClear(),
      run: (s, { mode }) => s.tools.setEraserMode(mode)
    }),

    // Selection
    defineOperator<PaintOperatorSession>({
      id: 'selection.copy',
      label: 'Copy selection',
      category: 'selection',
      description: 'Copies selected pixels from the active layer into the editor clipboard.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s) => s.selection.action('copy')
    }),
    defineOperator<PaintOperatorSession>({
      id: 'selection.cut',
      label: 'Cut selection',
      category: 'selection',
      description: 'Cuts selected pixels from the active layer into the editor clipboard.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s) => s.selection.action('cut')
    }),
    defineOperator<PaintOperatorSession>({
      id: 'selection.paste',
      label: 'Paste selection',
      category: 'selection',
      description: 'Pastes copied pixels into the active layer.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s) => s.selection.action('paste')
    }),
    defineOperator<PaintOperatorSession>({
      id: 'selection.delete',
      label: 'Delete selection',
      category: 'selection',
      description: 'Clears selected pixels from the active layer.',
      when: (s) => s.selectionTool() !== undefined,
      run: (s) => s.selection.action('delete')
    }),
    defineOperator<PaintOperatorSession>({
      id: 'selection.selectAll',
      label: 'Select all',
      category: 'selection',
      description: 'Selects the entire canvas.',
      when: (s) => s.engine.canEdit() && !s.selection.isBusy(),
      run: (s) => s.selection.selectAll()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'selection.deselect',
      label: 'Deselect',
      category: 'selection',
      description: 'Clears the active selection and ends any selection gesture.',
      when: (s) => s.engine.canEdit() && !s.selection.isBusy(),
      run: (s) => s.selection.clear()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'selection.invert',
      label: 'Invert selection',
      category: 'selection',
      description: 'Inverts the current selection.',
      when: (s) => s.engine.canEdit() && !s.selection.isBusy(),
      run: (s) => s.selection.invert()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'selection.finish',
      label: 'Finish selection',
      category: 'selection',
      description: 'Closes an open polygon selection and applies it.',
      when: (s) => s.selection.drawing(),
      run: (s) => s.selection.finish()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'selection.cancel',
      label: 'Cancel selection gesture',
      category: 'selection',
      description: 'Cancels an active selection outline without applying it.',
      when: (s) => s.selection.drawing(),
      run: (s) => s.selection.cancel()
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ tool: typeof selectionToolSchema }>>({
      id: 'selection.setTool',
      label: 'Set selection tool',
      category: 'selection',
      description: 'Chooses the selection outline shape or magic wand.',
      params: z.object({ tool: selectionToolSchema }),
      run: (s, { tool }) => s.selection.setTool(tool)
    }),

    // History
    defineOperator<PaintOperatorSession>({
      id: 'history.undo',
      label: 'Undo',
      category: 'history',
      description: 'Undoes the last edit, or cancels an active transform or local undo session.',
      when: (s) => (s.engine.state().canUndo && s.ready()) || s.localUndo.open() || s.transform.active(),
      run: (s) => s.undo()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'history.redo',
      label: 'Redo',
      category: 'history',
      description: 'Redoes the last undone edit.',
      when: (s) => s.engine.state().canRedo && s.ready(),
      run: (s) => s.redo()
    }),

    // Layers
    defineOperator<PaintOperatorSession, z.ZodOptional<z.ZodObject<{ place: z.ZodOptional<typeof layerPlaceSchema> }>>>({
      id: 'layer.add',
      label: 'Add layer',
      category: 'layer',
      description: 'Adds a new empty raster layer.',
      params: z.object({ place: layerPlaceSchema.optional() }).optional(),
      when: (s) => !layerCommand('add', s.engine.state(), s.ready()).disabled,
      run: (s, params) => s.edit({ type: 'layer', action: { type: 'add', ...(params?.place ? { place: params.place } : {}) } })
    }),
    defineOperator<PaintOperatorSession, z.ZodOptional<z.ZodObject<{ place: z.ZodOptional<typeof layerPlaceSchema> }>>>({
      id: 'layer.addGroup',
      label: 'Add folder',
      category: 'layer',
      description: 'Adds a new layer folder.',
      params: z.object({ place: layerPlaceSchema.optional() }).optional(),
      when: (s) => s.ready(),
      run: (s, params) =>
        s.edit({ type: 'layer', action: { type: 'add-group', ...(params?.place ? { place: params.place } : {}) } })
    }),
    defineOperator<PaintOperatorSession, z.ZodOptional<z.ZodObject<{ id: z.ZodOptional<z.ZodString> }>>>({
      id: 'layer.duplicate',
      label: 'Duplicate layer',
      category: 'layer',
      description: 'Duplicates the active or specified layer.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => !layerCommand('duplicate', s.engine.state(), s.ready()).disabled,
      run: (s, params) =>
        s.edit({ type: 'layer', action: { type: 'duplicate', id: params?.id ?? s.engine.state().activeId } })
    }),
    defineOperator<PaintOperatorSession, z.ZodOptional<z.ZodObject<{ id: z.ZodOptional<z.ZodString> }>>>({
      id: 'layer.delete',
      label: 'Delete layer',
      category: 'layer',
      description: 'Deletes the active or specified layer while keeping at least one raster layer.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => !layerCommand('delete', s.engine.state(), s.ready()).disabled,
      run: (s, params) =>
        s.edit({ type: 'layer', action: { type: 'delete', id: params?.id ?? s.engine.state().activeId } })
    }),
    defineOperator<PaintOperatorSession, z.ZodOptional<z.ZodObject<{ id: z.ZodOptional<z.ZodString> }>>>({
      id: 'layer.mergeDown',
      label: 'Merge down',
      category: 'layer',
      description: 'Merges the active or specified visible raster layer into the visible layer below it.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => !layerCommand('merge-down', s.engine.state(), s.ready()).disabled,
      run: (s, params) =>
        s.edit({ type: 'layer', action: { type: 'merge-down', id: params?.id ?? s.engine.state().activeId } })
    }),
    defineOperator<PaintOperatorSession>({
      id: 'layer.moveUp',
      label: 'Move layer up',
      category: 'layer',
      description: 'Moves the active layer up one position among its siblings.',
      when: (s) => !layerCommand('up', s.engine.state(), s.ready()).disabled,
      run: (s) => s.edit({ type: 'layer', action: { type: 'move', id: s.engine.state().activeId, direction: 1 } })
    }),
    defineOperator<PaintOperatorSession>({
      id: 'layer.moveDown',
      label: 'Move layer down',
      category: 'layer',
      description: 'Moves the active layer down one position among its siblings.',
      when: (s) => !layerCommand('down', s.engine.state(), s.ready()).disabled,
      run: (s) => s.edit({ type: 'layer', action: { type: 'move', id: s.engine.state().activeId, direction: -1 } })
    }),
    defineOperator<PaintOperatorSession>({
      id: 'layer.toggleAlphaLock',
      label: 'Lock transparent pixels',
      category: 'layer',
      description: 'Toggles transparent pixel locking on the active raster layer.',
      when: (s) => !layerCommand('lock', s.engine.state(), s.ready()).disabled,
      run: (s) => s.edit({ type: 'layer', action: layerCommand('lock', s.engine.state(), s.ready()).action })
    }),
    defineOperator<PaintOperatorSession>({
      id: 'layer.toggleClip',
      label: 'Clip to layer below',
      category: 'layer',
      description: 'Toggles clipping on the active raster layer.',
      when: (s) => !layerCommand('clip', s.engine.state(), s.ready()).disabled,
      run: (s) => s.edit({ type: 'layer', action: layerCommand('clip', s.engine.state(), s.ready()).action })
    }),
    defineOperator<
      PaintOperatorSession,
      z.ZodObject<{ id: z.ZodString; target: z.ZodOptional<z.ZodEnum<{ pixels: 'pixels'; mask: 'mask' }>> }>
    >({
      id: 'layer.select',
      label: 'Select layer',
      category: 'layer',
      description: 'Makes the specified layer active and optionally selects its pixels or mask as the paint target.',
      params: z.object({ id: z.string(), target: z.enum(['pixels', 'mask']).optional() }),
      when: (s) => s.ready(),
      run: (s, { id, target }) =>
        s.edit({ type: 'layer', action: { type: 'select', id, ...(target ? { target } : {}) } })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodOptional<z.ZodString>; visible: z.ZodBoolean }>>({
      id: 'layer.setVisibility',
      label: 'Set layer visibility',
      category: 'layer',
      description: 'Shows or hides the active or specified layer.',
      params: z.object({ id: z.string().optional(), visible: z.boolean() }),
      when: (s) => s.ready(),
      run: (s, { id, visible }) =>
        s.edit({ type: 'layer', action: { type: 'update', id: id ?? s.engine.state().activeId, patch: { visible } } })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodOptional<z.ZodString>; opacity: z.ZodNumber }>>({
      id: 'layer.setOpacity',
      label: 'Set layer opacity',
      category: 'layer',
      description: 'Sets opacity (0 to 1) on the active or specified layer.',
      params: z.object({ id: z.string().optional(), opacity: z.number().min(0).max(1) }),
      when: (s) => s.ready(),
      run: (s, { id, opacity }) =>
        s.edit({ type: 'layer', action: { type: 'update', id: id ?? s.engine.state().activeId, patch: { opacity } } })
    }),
    defineOperator<
      PaintOperatorSession,
      z.ZodObject<{ id: z.ZodOptional<z.ZodString>; blend: typeof layerBlendSchema }>
    >({
      id: 'layer.setBlend',
      label: 'Set layer blend mode',
      category: 'layer',
      description: 'Sets the blend mode on the active or specified layer.',
      params: z.object({ id: z.string().optional(), blend: layerBlendSchema }),
      when: (s) => s.ready(),
      run: (s, { id, blend }) =>
        s.edit({ type: 'layer', action: { type: 'update', id: id ?? s.engine.state().activeId, patch: { blend } } })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodOptional<z.ZodString>; name: z.ZodString }>>({
      id: 'layer.setName',
      label: 'Rename layer',
      category: 'layer',
      description: 'Sets the name of the active or specified layer.',
      params: z.object({ id: z.string().optional(), name: z.string() }),
      when: (s) => s.ready(),
      run: (s, { id, name }) =>
        s.edit({ type: 'layer', action: { type: 'update', id: id ?? s.engine.state().activeId, patch: { name } } })
    }),
    defineOperator<
      PaintOperatorSession,
      z.ZodObject<{ id: z.ZodString; direction: z.ZodUnion<[z.ZodLiteral<-1>, z.ZodLiteral<1>]> }>
    >({
      id: 'layer.move',
      label: 'Move layer',
      category: 'layer',
      description: 'Swaps a layer with the sibling above (1) or below (-1) it.',
      params: z.object({ id: z.string(), direction: z.union([z.literal(-1), z.literal(1)]) }),
      when: (s) => s.ready(),
      run: (s, { id, direction }) => s.edit({ type: 'layer', action: { type: 'move', id, direction } })
    }),
    defineOperator<PaintOperatorSession, z.ZodOptional<z.ZodObject<{ id: z.ZodOptional<z.ZodString> }>>>({
      id: 'layer.addMask',
      label: 'Add layer mask',
      category: 'layer',
      description: 'Adds a raster mask to the active or specified layer and targets it for painting.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => s.ready(),
      run: (s, params) =>
        s.edit({ type: 'layer', action: { type: 'add-mask', id: params?.id ?? s.engine.state().activeId } })
    }),
    defineOperator<PaintOperatorSession, z.ZodOptional<z.ZodObject<{ id: z.ZodOptional<z.ZodString> }>>>({
      id: 'layer.deleteMask',
      label: 'Delete layer mask',
      category: 'layer',
      description: 'Removes the mask from the active or specified layer.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => s.ready(),
      run: (s, params) =>
        s.edit({ type: 'layer', action: { type: 'delete-mask', id: params?.id ?? s.engine.state().activeId } })
    }),
    defineOperator<PaintOperatorSession, z.ZodOptional<z.ZodObject<{ id: z.ZodOptional<z.ZodString> }>>>({
      id: 'layer.applyMask',
      label: 'Apply layer mask',
      category: 'layer',
      description: 'Multiplies the mask into the active or specified raster layer’s pixels and removes the mask.',
      params: z.object({ id: z.string().optional() }).optional(),
      when: (s) => s.ready(),
      run: (s, params) =>
        s.edit({ type: 'layer', action: { type: 'apply-mask', id: params?.id ?? s.engine.state().activeId } })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ enabled: z.ZodBoolean }>>({
      id: 'layer.setMaskOverlay',
      label: 'Set mask overlay',
      category: 'layer',
      description: 'Shows or hides the red mask coverage overlay while painting a mask.',
      params: z.object({ enabled: z.boolean() }),
      run: (s, { enabled }) => s.edit({ type: 'mask-overlay', enabled })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ paint: z.ZodEnum<{ reveal: 'reveal'; hide: 'hide' }> }>>({
      id: 'layer.setMaskPaint',
      label: 'Set mask paint mode',
      category: 'layer',
      description: 'Sets whether brush strokes on a mask reveal or hide pixels.',
      params: z.object({ paint: z.enum(['reveal', 'hide']) }),
      run: (s, { paint }) => s.edit({ type: 'mask-paint', paint })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ linear: z.ZodBoolean }>>({
      id: 'layer.setLinearBlending',
      label: 'Set smooth color blending',
      category: 'layer',
      description: 'Sets whether document layers composite in linear light or classic sRGB.',
      params: z.object({ linear: z.boolean() }),
      run: (s, { linear }) => s.edit({ type: 'blending', linear })
    }),
    defineOperator<PaintOperatorSession>({
      id: 'layer.toggleLinearBlending',
      label: 'Smooth color',
      category: 'layer',
      description: 'Toggles linear-light layer compositing (Smooth color).',
      run: (s) => s.edit({ type: 'blending', linear: !s.engine.state().linearBlending })
    }),
    defineOperator<PaintOperatorSession, typeof layerActionSchema>({
      id: 'layer.action',
      label: 'Layer action',
      category: 'layer',
      description: 'Dispatches a validated low-level layer tree command.',
      params: layerActionSchema,
      run: (s, action) => s.edit({ type: 'layer', action })
    }),

    // Brush & Presets
    defineOperator<PaintOperatorSession, z.ZodObject<{ size: z.ZodNumber }>>({
      id: 'brush.setSize',
      label: 'Set brush size',
      category: 'brush',
      description: 'Sets the active brush diameter in pixels.',
      params: z.object({ size: z.number().positive() }),
      run: (s, { size }) => s.tools.updateBrush({ size })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ factor: z.ZodNumber }>>({
      id: 'brush.scaleSize',
      label: 'Scale brush size',
      category: 'brush',
      description: 'Multiplies the active brush size by `factor`.',
      params: z.object({ factor: z.number().positive() }),
      run: (s, { factor }) => s.tools.scaleSize(factor)
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ opacity: z.ZodNumber }>>({
      id: 'brush.setOpacity',
      label: 'Set brush opacity',
      category: 'brush',
      description: 'Sets the active brush opacity from 0 to 1.',
      params: z.object({ opacity: z.number().min(0).max(1) }),
      run: (s, { opacity }) => s.tools.updateBrush({ opacity })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodString }>>({
      id: 'brush.usePreset',
      label: 'Use brush preset',
      category: 'brush',
      description: 'Paints with preset `id`; keeps the eraser active unless the preset itself erases.',
      params: z.object({ id: z.string().min(1) }),
      run: (s, { id }) => s.usePreset(id)
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodString }>, Promise<void>>({
      id: 'brush.choosePreset',
      label: 'Choose brush preset',
      category: 'brush',
      description: 'Selects preset `id` on the brush tool, or on the eraser tool when the preset erases.',
      params: z.object({ id: z.string().min(1) }),
      run: async (s, { id }) => {
        const chosen = s.library.find(id);
        const slot = chosen && presetErases(chosen) ? 'eraser' : 'brush';
        if (s.tool() !== slot) {
          s.chooseTool(slot);
        }

        await s.choosePreset(id, slot);
      }
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ file: z.ZodCustom<File> }>, Promise<void>>({
      id: 'brush.importFile',
      label: 'Import brush file',
      category: 'brush',
      description: 'Imports brushes from a `.paintbrush` archive into the library.',
      params: z.object({ file: z.instanceof(File) }),
      run: async (s, { file }) => {
        const { importPaintbrush } = await import('../brush-library/paintbrushFile');
        const rejected = await importPaintbrush(new Uint8Array(await file.arrayBuffer()), s.library);
        if (rejected.length) {
          throw new Error(rejected.join('\n'));
        }
      }
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodString }>, Promise<void>>({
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

        const { exportPaintbrush } = await import('../brush-library/paintbrushFile');
        const bytes = await exportPaintbrush(selected, images.value);
        downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), `${selected.name}.paintbrush`);
      }
    }),

    // Color
    defineOperator<PaintOperatorSession, z.ZodObject<{ color: z.ZodString }>>({
      id: 'color.set',
      label: 'Set color',
      category: 'color',
      description: 'Sets the painting foreground color, leaving only the eraser for the brush.',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.setColor(color)
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ color: z.ZodString }>>({
      id: 'color.restore',
      label: 'Restore color',
      category: 'color',
      description: 'Restores a cancelled foreground color edit without changing the active tool.',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.tools.updateBrush({ color })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ color: z.ZodString }>>({
      id: 'color.load',
      label: 'Load brush color',
      category: 'color',
      description: 'Loads a color into the brush (and Mixer Brush reservoir when active).',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.loadColor(color)
    }),
    defineOperator<PaintOperatorSession>({
      id: 'color.swap',
      label: 'Swap colors',
      category: 'color',
      description: 'Swaps foreground and background colors.',
      run: (s) => s.tools.swapColors()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'color.reset',
      label: 'Reset colors',
      category: 'color',
      description: 'Resets foreground and background colors to default.',
      run: (s) => s.tools.resetColors()
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ color: z.ZodString }>>({
      id: 'color.remember',
      label: 'Remember recent color',
      category: 'color',
      description: 'Records a settled color in the session’s recent-color history.',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.recentColors.remember(color)
    }),

    // Camera
    defineOperator<PaintOperatorSession, z.ZodObject<{ factor: z.ZodNumber }>>({
      id: 'camera.zoomBy',
      label: 'Zoom canvas',
      category: 'camera',
      description: 'Zooms around the viewport center by `factor`.',
      params: z.object({ factor: z.number().positive() }),
      run: (s, { factor }) => s.camera.zoomBy(factor)
    }),
    defineOperator<PaintOperatorSession>({
      id: 'camera.resetZoom',
      label: 'Reset zoom',
      category: 'camera',
      description: 'Resets the canvas zoom to 100% around the viewport center.',
      when: (s) => Math.abs(s.camera.camera().zoom - 1) >= 0.005,
      run: (s) => s.camera.resetZoom()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'camera.resetRotation',
      label: 'Reset rotation',
      category: 'camera',
      description: 'Resets the canvas rotation to 0 degrees.',
      when: (s) => Math.abs(s.camera.camera().angle) > 0.005,
      run: (s) => s.camera.resetRotation()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'camera.toggleMirror',
      label: 'Mirror canvas view',
      category: 'camera',
      description: 'Toggles horizontal mirroring of the canvas view.',
      run: (s) => s.camera.toggleMirror()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'camera.reset',
      label: 'Reset view',
      category: 'camera',
      description: 'Returns the canvas to the origin at 100% zoom, unrotated and unmirrored.',
      run: (s) => s.camera.reset()
    }),

    // Symmetry
    defineOperator<PaintOperatorSession>({
      id: 'symmetry.toggle',
      label: 'Toggle symmetry',
      category: 'symmetry',
      description: 'Toggles paint symmetry on using the last enabled mode (or vertical) or off.',
      when: (s) => s.canUpdateSymmetry(),
      run: (s) => {
        const mode = s.symmetry.symmetry().mode;
        if (mode !== 'off') {
          rememberedSymmetryMode = mode;
        }

        return setSymmetryMode(s, mode === 'off' ? rememberedSymmetryMode : 'off');
      }
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ mode: typeof symmetryModeSchema }>>({
      id: 'symmetry.setMode',
      label: 'Set symmetry mode',
      category: 'symmetry',
      description: 'Switches paint symmetry to a specific axis mode or turns it off.',
      params: z.object({ mode: symmetryModeSchema }),
      when: (s) => s.canUpdateSymmetry(),
      run: (s, { mode }) => setSymmetryMode(s, mode)
    }),

    // Transform
    defineOperator<PaintOperatorSession>({
      id: 'transform.toggle',
      label: 'Transform',
      category: 'transform',
      description: 'Starts transforming the selection or active layer, or applies the transform in progress.',
      run: (s) => s.toggleTransform()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'transform.confirm',
      label: 'Apply transform',
      category: 'transform',
      description: 'Applies the active transform.',
      when: (s) => s.transform.active(),
      run: (s) => s.transform.end()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'transform.cancel',
      label: 'Cancel transform',
      category: 'transform',
      description: 'Cancels the active transform without modifying pixels.',
      when: (s) => s.transform.active(),
      run: (s) => s.transform.cancel()
    }),

    // Local undo
    defineOperator<PaintOperatorSession>({
      id: 'localUndo.choose',
      label: 'Local undo',
      category: 'local-undo',
      description: 'Chooses the local undo tool and opens its settings window.',
      when: (s) => !s.selection.isBusy(),
      run: (s) => s.chooseLocalUndo()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'localUndo.apply',
      label: 'Apply local undo',
      category: 'local-undo',
      description: 'Commits the open local undo preview as one undo step.',
      when: (s) => s.localUndo.open(),
      run: (s) => s.localUndo.apply()
    }),
    defineOperator<PaintOperatorSession>({
      id: 'localUndo.cancel',
      label: 'Cancel local undo',
      category: 'local-undo',
      description: 'Discards the open local undo preview without modifying pixels.',
      when: (s) => s.localUndo.open(),
      run: (s) => s.localUndo.cancel()
    }),

    // QuickShape
    defineOperator<PaintOperatorSession>({
      id: 'quickShape.toggle',
      label: 'QuickShape',
      category: 'quickshape',
      description: 'Toggles snapping held strokes into clean geometric shapes.',
      run: (s) => s.quickShape.update({ enabled: !s.quickShape.settings().enabled })
    }),

    // File
    defineOperator<PaintOperatorSession, z.ZodObject<{ file: z.ZodCustom<Blob> }>>({
      id: 'file.import',
      label: 'Open drawing',
      category: 'file',
      description: 'Imports a `.paint` or `.psd` drawing file.',
      params: z.object({ file: z.instanceof(Blob) }),
      when: (s) => s.ready(),
      run: (s, { file }) => s.edit({ type: 'import', file })
    }),
    defineOperator<PaintOperatorSession>({
      id: 'file.download',
      label: 'Save drawing',
      category: 'file',
      description: 'Downloads the drawing as a `.paint` file.',
      when: (s) => s.ready(),
      run: (s) => s.edit({ type: 'download' })
    }),
    defineOperator<PaintOperatorSession>({
      id: 'file.exportPng',
      label: 'Export picture',
      category: 'file',
      description: 'Exports the visible canvas as a PNG image.',
      when: (s) => s.ready(),
      run: (s) => s.edit({ type: 'png' })
    }),
    defineOperator<PaintOperatorSession>({
      id: 'file.exportPsd',
      label: 'Export layers',
      category: 'file',
      description: 'Exports the drawing layers as a PSD file.',
      when: (s) => s.ready(),
      run: (s) => s.edit({ type: 'psd' })
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ file: z.ZodCustom<File> }>>({
      id: 'file.placeImage',
      label: 'Place image',
      category: 'file',
      description: 'Places an image file as a new layer centered in the current view.',
      params: z.object({ file: z.instanceof(File) }),
      when: (s) => s.ready(),
      run: (s, { file }) => s.images.place(file)
    }),

    // Session (Enter / Escape semantics)
    defineOperator<PaintOperatorSession, undefined, boolean>({
      id: 'session.confirm',
      label: 'Confirm active edit',
      category: 'session',
      description: 'Applies an open local undo, active transform, or open polygon selection.',
      run: (s) => {
        if (s.localUndo.open()) {
          void s.localUndo.apply();
          return true;
        }

        if (s.transform.active()) {
          void s.transform.end();
          return true;
        }

        if (s.selection.drawing()) {
          s.selection.finish();
          return true;
        }

        return false;
      }
    }),
    defineOperator<PaintOperatorSession>({
      id: 'session.cancel',
      label: 'Cancel active work',
      category: 'session',
      description: 'Cancels QuickShape, local undo, transform, color/paint picks, navigation puck, or selection.',
      run: (s) => {
        s.quickShape.cancel();
        // Escape ends a local undo session without deselecting.
        if (s.localUndo.open()) {
          void s.localUndo.cancel();
          return;
        }

        void s.transform.cancel();
        s.mixer.cancelPick();
        s.colorPicker.cancel();
        s.camera.navigation.close();
        // Escape ends a selection gesture, and otherwise deselects.
        if (s.selection.drawing()) {
          s.selection.cancel();
        } else {
          s.selection.clear();
        }

        s.edit({ type: 'cancel' });
      }
    }),

    // Windows
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: typeof sessionWindowSchema }>>({
      id: 'window.toggle',
      label: 'Toggle window',
      category: 'window',
      description: 'Opens or closes a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.toggle(id)
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: typeof sessionWindowSchema }>>({
      id: 'window.open',
      label: 'Open window',
      category: 'window',
      description: 'Opens a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.open(id)
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: typeof sessionWindowSchema }>>({
      id: 'window.close',
      label: 'Close window',
      category: 'window',
      description: 'Closes a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.close(id)
    }),

    // View
    defineOperator<PaintOperatorSession>({
      id: 'view.toggleFullscreen',
      label: 'Full screen',
      category: 'view',
      description: 'Enters or exits browser full-screen mode.',
      when: (s) => s.fullscreen.shown && !s.fullscreen.props.disabled,
      run: (s) => s.fullscreen.props.onClick()
    }),

    // Pen
    defineOperator<PaintOperatorSession, z.ZodObject<{ curve: typeof pressureCurveSchema }>>({
      id: 'pen.saveCurve',
      label: 'Save pen pressure curve',
      category: 'pen',
      description: 'Saves the device’s pen pressure calibration curve.',
      params: z.object({ curve: pressureCurveSchema }),
      run: (s, { curve }) => s.pressureCalibration.save(curve as PressureCurve)
    }),
    defineOperator<PaintOperatorSession>({
      id: 'pen.resetCurve',
      label: 'Reset pen pressure curve',
      category: 'pen',
      description: 'Resets the device’s pen pressure curve to linear (uncalibrated).',
      when: (s) => !!s.pressureCalibration.calibration(),
      run: (s) => s.pressureCalibration.reset()
    }),

    // Developer
    defineOperator<PaintOperatorSession>({
      id: 'developer.toggleDebug',
      label: 'Toggle wireframe debug',
      category: 'developer',
      description: 'Toggles the canvas tile/page wireframe and palm rejection debug overlay.',
      run: (s) => s.developer.setDebug(!s.developer.debug())
    }),
    defineOperator<PaintOperatorSession>({
      id: 'developer.toggleLiveTail',
      label: 'Toggle live tail',
      category: 'developer',
      description: 'Toggles the disposable stroke tail preview between the last sample and the pen.',
      run: (s) => s.developer.setLiveTail(!s.developer.liveTail())
    }),
    defineOperator<PaintOperatorSession>({
      id: 'developer.toggleAdaptiveQuality',
      label: 'Toggle adaptive quality',
      category: 'developer',
      description: 'Toggles adaptive brush level-of-detail rendering.',
      run: (s) => s.developer.setAdaptiveQuality(!s.developer.adaptiveQuality())
    }),
    defineOperator<PaintOperatorSession>({
      id: 'developer.togglePenCursor',
      label: 'Toggle pen cursor',
      category: 'developer',
      description: 'Toggles keeping the pen cursor visible while drawing.',
      run: (s) => s.developer.setShowPenCursor(!s.developer.showPenCursor())
    }),
    defineOperator<PaintOperatorSession>({
      id: 'developer.togglePredictStrokes',
      label: 'Toggle stroke prediction',
      category: 'developer',
      description: 'Toggles drawing predicted pen samples ahead of the stroke.',
      run: (s) => s.developer.setPredictStrokes(!s.developer.predictStrokes())
    }),
    defineOperator<PaintOperatorSession>({
      id: 'developer.toggleInkTrail',
      label: 'Toggle ink trail',
      category: 'developer',
      description: 'Toggles the browser compositor ink trail between engine frames.',
      run: (s) => s.developer.setInkTrail(!s.developer.inkTrail())
    }),
    defineOperator<PaintOperatorSession>({
      id: 'developer.toggleWarmGpu',
      label: 'Toggle GPU hover warm-up',
      category: 'developer',
      description: 'Toggles keeping the GPU clock warm while the pen hovers.',
      run: (s) => s.developer.setWarmGpu(!s.developer.warmGpu())
    }),
    defineOperator<PaintOperatorSession>({
      id: 'developer.togglePerformanceMonitor',
      label: 'Toggle performance monitor',
      category: 'developer',
      description: 'Toggles the frame-cost monitor overlay.',
      run: (s) => s.developer.setPerformanceMonitor(!s.developer.performanceMonitor())
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ mode: typeof faceModeSchema }>>({
      id: 'developer.setFaceMode',
      label: 'Set LEGO face mode',
      category: 'developer',
      description: 'Selects how LEGO part faces render (`dom`, `gpu-canvas`, or `gpu-overlay`).',
      params: z.object({ mode: faceModeSchema }),
      run: (s, { mode }) => s.developer.setFaceMode(mode)
    })
  ];
}
