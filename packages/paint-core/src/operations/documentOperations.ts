import { adjustmentSettingsSchema } from '../adjustments';
import { layerEffectSchema } from '../layerEffects';
import { z } from 'zod';
import { layerActionSchema, layerOpacitySchema } from './layerAction';
import type { ModalOperation } from './modalPolicy';
import type { Brush } from '../brush';
import { validBrush } from '../protocol/validBrush';

/** Resolves a layer target in the editor before crossing the transport. */
const resolvedOpacityParams = z.object({ id: z.string().min(1), opacity: layerOpacitySchema });

/** Document actions await the runtime. View and session actions settle when their controller finishes. */
export type OperationScope = 'document' | 'view' | 'session';

/** Serializable generation hints supplied by an operation definition to the seeded fuzzer. */
export type GremlinOperatorSpec = {
  readonly weight: number;
  readonly samples?: readonly unknown[];
  readonly groupSamples?: readonly unknown[];
  readonly adds?: 'layer' | 'group';
  readonly targetLayer?: true;
  readonly mask?: 'missing' | 'present' | 'raster';
  readonly selection?: 'paintable' | 'clipboard';
  readonly history?: 'undo' | 'redo';
  readonly transform?: 'open' | 'close';
};

/** Input accepted by operations with no arguments. */
export const noOperationParams = z.undefined();

const exportParams = z.object({
  region: z.object({ left: z.number(), top: z.number(), width: z.number().positive(), height: z.number().positive() }).optional(),
  name: z.string().optional()
}).optional();

/** The schema and editor metadata of the correlated document operations. */
export const documentOperations = {
  opacity: {
    id: 'layer.setOpacity',
    label: 'Set layer opacity',
    description: 'Sets opacity (0 to 1) on the active or specified layer.',
    modal: 'edit',
    scope: 'document',
    params: resolvedOpacityParams.partial({ id: true })
  },
  layer: {
    id: 'layer.action',
    label: 'Layer action',
    description: 'Dispatches a validated low-level layer tree command.',
    modal: 'edit',
    scope: 'document',
    params: layerActionSchema
  },
  maskOverlay: {
    id: 'layer.setMaskOverlay', label: 'Set mask overlay', description: 'Shows or hides the active layer mask overlay.',
    modal: 'edit', scope: 'view', params: z.object({ enabled: z.boolean() })
  },
  maskPaint: {
    id: 'layer.setMaskPaint', label: 'Set mask painting mode', description: 'Chooses whether mask strokes reveal or hide pixels.',
    modal: 'edit', scope: 'view', params: z.object({ paint: z.enum(['reveal', 'hide']) })
  },
  previewAdjustment: {
    id: 'layer.previewAdjustment', label: 'Preview adjustment',
    description: 'Shows an adjustment layer with other settings until the drawing changes, or its own again without them.',
    modal: 'edit', scope: 'view', params: z.object({ id: z.string().min(1), settings: adjustmentSettingsSchema.optional() })
  },
  previewEffects: {
    id: 'layer.previewEffects', label: 'Preview layer effects',
    description: 'Shows a layer or folder with other effects until the drawing changes, or its own again without them.',
    modal: 'edit', scope: 'view',
    params: z.object({ id: z.string().min(1), effects: z.array(layerEffectSchema).max(100).optional() })
  },
  undo: {
    id: 'history.undo',
    label: 'Undo',
    description: 'Undoes the last edit, or cancels an active transform or local undo session.',
    modal: 'undo',
    scope: 'document',
    params: noOperationParams
  },
  redo: {
    id: 'history.redo',
    label: 'Redo',
    description: 'Redoes the last undone edit.',
    modal: 'history',
    scope: 'document',
    params: noOperationParams
  },
  blending: {
    id: 'layer.setLinearBlending',
    label: 'Set linear blending',
    description: 'Sets whether layers composite in linear light.',
    modal: 'edit',
    scope: 'document',
    params: z.object({ linear: z.boolean() })
  },
  selectionPixels: {
    id: 'selection.pixels',
    label: 'Edit selected pixels',
    description: 'Applies a command to the selected pixels in the active layer.',
    modal: 'selection',
    scope: 'document',
    params: z.object({
      action: z.enum(['copy', 'cut', 'paste', 'delete', 'new-layer', 'copy-layer', 'move'])
    })
  },
  import: {
    id: 'file.import',
    label: 'Open drawing',
    description: 'Opens a Paint or PSD file or a serialized Paint drawing.',
    modal: 'replace',
    scope: 'document',
    params: z.union([
      z.object({ file: z.instanceof(Blob).describe('Drawing file supplied by the host') }),
      z.object({ text: z.string() })
    ])
  },
  download: {
    id: 'file.download', label: 'Save drawing', description: 'Downloads a Paint file.',
    modal: 'safe', scope: 'document', params: noOperationParams
  },
  png: {
    id: 'file.exportPng', label: 'Export picture', description: 'Exports the visible canvas as a PNG image.',
    modal: 'safe', scope: 'document', params: exportParams
  },
  psd: {
    id: 'file.exportPsd', label: 'Export layers', description: 'Exports the drawing layers as a PSD file.',
    modal: 'edit', scope: 'document', params: exportParams
  },
  historySource: {
    id: 'history.setSource', label: 'Set history source', description: 'Selects a Local Undo source.',
    modal: 'edit', scope: 'document', params: z.object({ id: z.number().int().nonnegative() })
  },
  feature: {
    id: 'document.configureFeature', label: 'Configure feature', description: 'Persists a drawing feature command.',
    modal: 'safe', scope: 'document', params: z.object({ feature: z.string().min(1), command: z.unknown() })
  },
  folder: {
    id: 'file.folder', label: 'Drawing folder', description: 'Opens or changes the folder that holds the drawing.',
    modal: 'edit', scope: 'document', recordable: false,
    params: z.discriminatedUnion('action', [
      z.object({ action: z.enum(['unlink', 'access']) }),
      z.object({
        action: z.enum(['save', 'open']),
        directory: z.custom<FileSystemDirectoryHandle>((value) =>
          typeof value === 'object' && value !== null &&
          Reflect.get(value, 'kind') === 'directory' && typeof Reflect.get(value, 'getDirectoryHandle') === 'function'
        )
      })
    ])
  },
  cancelStroke: {
    id: 'stroke.cancel', label: 'Cancel stroke', description: 'Discards the stroke in progress.',
    modal: 'safe', scope: 'document', params: noOperationParams
  },
  /**
   * Draws the latest stroke again with `brush`, or without one as it was first drawn: the same pen movement, view,
   * selection and random seed, in place of the stroke and its undo step. Refused once anything else changed the drawing
   * since, or another layer or mask is the paint target.
   */
  redrawStroke: {
    id: 'stroke.redraw', label: 'Redraw last stroke', description: 'Draws the latest stroke again with other brush settings.',
    modal: 'edit', scope: 'document', params: z.object({ brush: z.custom<Brush>(validBrush).optional() })
  }
} as const satisfies Record<string, ModalOperation & {
  id: string; label: string; description: string; scope: OperationScope; params: z.ZodType; recordable?: false
}>;

const definitionsById = new Map(Object.values(documentOperations).map((definition) => [definition.id, definition]));

const selectionTarget = documentOperations.selectionPixels.params.extend({
  layerId: z.string().min(1),
  offset: z.object({ x: z.number(), y: z.number() }).optional()
});

/** Earlier recordings supplied the full document revision. Current commands supply the layer revision. */
export const selectionPixelParams = z.union([
  selectionTarget.extend({ layerRevision: z.number().int().nonnegative() }).strict(),
  selectionTarget.extend({ revision: z.number().int().nonnegative() }).strict()
]);

/** Resolves an engine request to its operation metadata. */
export function documentOperationDefinition(operation: DocumentOperation) {
  return definitionsById.get(operation.id)!;
}

/** The operation as executed by the engine. All layer targets are already concrete. */
export const documentOperationSchema = z.discriminatedUnion('id', [
  z.object({ id: z.literal(documentOperations.opacity.id), params: resolvedOpacityParams }),
  z.object({ id: z.literal(documentOperations.layer.id), params: documentOperations.layer.params }),
  wireOperation(documentOperations.maskOverlay),
  wireOperation(documentOperations.maskPaint),
  wireOperation(documentOperations.previewAdjustment),
  wireOperation(documentOperations.previewEffects),
  z.object({ id: z.literal(documentOperations.undo.id) }),
  z.object({ id: z.literal(documentOperations.redo.id) }),
  wireOperation(documentOperations.blending),
  z.object({
    id: z.literal(documentOperations.selectionPixels.id),
    params: selectionPixelParams
  }),
  wireOperation(documentOperations.import),
  z.object({ id: z.literal(documentOperations.download.id) }),
  wireOperation(documentOperations.png),
  wireOperation(documentOperations.psd),
  wireOperation(documentOperations.historySource),
  wireOperation(documentOperations.feature),
  wireOperation(documentOperations.folder),
  z.object({ id: z.literal(documentOperations.cancelStroke.id) }),
  wireOperation(documentOperations.redrawStroke)
]);

function wireOperation<Id extends string, Schema extends z.ZodType>({ id, params }: { id: Id; params: Schema }) {
  return z.object({ id: z.literal(id), params });
}

export type DocumentOperation = z.infer<typeof documentOperationSchema>;

/** A worker request and its client-generated correlation ID. */
export const operationCommandSchema = z.object({
  type: z.literal('operation'),
  requestId: z.string().min(1),
  operation: documentOperationSchema
});

export type OperationCommand = z.infer<typeof operationCommandSchema>;

/** Builds a request, reusing the dispatcher's ID when one already exists. */
export function createOperationCommand(operation: DocumentOperation, requestId: string = crypto.randomUUID()): OperationCommand {
  return { type: 'operation', operation, requestId };
}

/** Intent tapes can replay portable commands, but cannot recreate a local directory handle. */
export function canRecordOperation(operation: DocumentOperation): boolean {
  const definition = documentOperationDefinition(operation);
  return !('recordable' in definition) || definition.recordable;
}

/** Why an operation could not start. */
const refusalCodeSchema = z.enum(['invalid-params', 'unknown-operator', 'disabled', 'modal', 'missing-target', 'failed']);

/**
 * The terminal result of an operation. Accepted indicates that the request was handed off and its final document
 * effect is unknown. Rolled back means an in-flight operation failed or a modal preview was discarded.
 */
export const operationSettlementSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('committed') }),
  z.object({ status: z.literal('refused'), code: refusalCodeSchema, reason: z.string() }),
  z.object({ status: z.literal('rolled-back'), reason: z.string(), canceledModal: z.boolean().optional() }),
  z.object({ status: z.literal(['noop', 'accepted']), reason: z.string() })
]);

export type OperationSettlement = z.infer<typeof operationSettlementSchema>;

/** Settles a completed edit using the effect observed by its owner. */
export function settleOperationChange(changed: boolean, unchanged: string): OperationSettlement {
  return changed ? { status: 'committed' } : { status: 'noop', reason: unchanged };
}

/** Settles a failure by the last known point in the request's lifecycle. */
export function settleOperationFailure(
  reason: string, effect: 'not-started' | 'unconfirmed' | 'rolled-back' | 'committed'
): OperationSettlement {
  switch (effect) {
    case 'not-started': return { status: 'refused', code: 'failed', reason };
    case 'unconfirmed': return { status: 'accepted', reason };
    case 'rolled-back': return { status: 'rolled-back', reason };
    case 'committed': return { status: 'committed' };
  }
}

/** Whether the operation failed, excluding requested preview cancellations. */
export function operationFailed(settlement: OperationSettlement): settlement is
  | Extract<OperationSettlement, { status: 'refused' }>
  | (Extract<OperationSettlement, { status: 'rolled-back' }> & { canceledModal?: false }) {
  return settlement.status === 'refused' || (settlement.status === 'rolled-back' && !settlement.canceledModal);
}

/** Adds correlation to the result returned to the caller and to dispatch observers. */
export type OperationOutcome = OperationSettlement & { requestId: string };

/** The final reply uses the request ID even if there was no edit transaction (for example, a missing target). */
export const operationReplySchema = z.object({
  type: z.literal('operated'),
  requestId: operationCommandSchema.shape.requestId,
  result: z.object({ ok: z.literal(true), value: operationSettlementSchema })
});

export type OperationReply = z.infer<typeof operationReplySchema>;
