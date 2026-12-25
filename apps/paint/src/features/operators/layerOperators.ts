import { standardGremlinOperators } from '@app-game/paint-core/fuzz/standardOperators';
import { documentOperations } from '@app-game/paint-core/operations/document';
import { layerBlendSchema, layerPlaceSchema, type LayerAction } from '@app-game/paint-core/operations/layers';
import { latest } from 'solid-js';
import { z } from 'zod';
import type { PaintEngine } from '../engine';
import { layerCommand, type createLayerPicker } from '../layers';
import { propertyOperations } from '../properties';
import { OperatorUnavailable } from './operatorSettlement';
import { defineDocumentOperator, defineLocalOperator, type OperationHost, type AnyOperator } from './defineOperator';

/** Dependencies of the layer commands, shared by editor and catalogue hosts. */
export type LayerOperatorContext = OperationHost & {
  ready: PaintEngine['ready'];
  engine: Pick<PaintEngine, 'state'>;
  layerPicker: Pick<ReturnType<typeof createLayerPicker>, 'toggle'>;
};

/** Defines the layer commands in registry order. */
export function createLayerOperators(): readonly AnyOperator<LayerOperatorContext>[] {
  const documentOperator = defineDocumentOperator<LayerOperatorContext>();
  const localOperator = defineLocalOperator<LayerOperatorContext>();
  const runLayer = (s: LayerOperatorContext, action: LayerAction, requestId: string) =>
    s.operate({ id: documentOperations.layer.id, params: action }, requestId);

  return [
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
    localOperator({
      id: 'layer.pick',
      label: 'Pick a layer from the drawing',
      category: 'layer',
      description: 'Makes the next touch of the canvas choose the layer painted there, or stops waiting for it.',
      when: (s) => s.ready(),
      run: (s) => s.layerPicker.toggle()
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
      ...documentOperations.previewAdjustment,
      run: (s, params, requestId) => s.operate({ id: documentOperations.previewAdjustment.id, params }, requestId)
    }),
    documentOperator({
      ...documentOperations.previewEffects,
      run: (s, params, requestId) => s.operate({ id: documentOperations.previewEffects.id, params }, requestId)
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
    })
  ];
}

/** Distinguishes a stale layer ID from a command that cannot run on an existing layer. */
function layerTargetAvailable(session: LayerOperatorContext, command: 'delete' | 'duplicate', target?: string) {
  const state = session.engine.state();
  const id = target ?? state.activeId;
  if (!state.nodes.some((node) => node.id === id)) {
    return new OperatorUnavailable(`Layer ${id} does not exist.`, 'missing-target');
  }

  return !layerCommand(command, state, session.ready(), id).disabled;
}

/** Resolves an omitted layer target against the most recent editor state. */
function activeLayerId(session: LayerOperatorContext, id?: string) {
  return id ?? latest(session.engine.state).activeId;
}
