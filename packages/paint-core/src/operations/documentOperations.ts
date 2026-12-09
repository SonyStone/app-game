import { z } from 'zod';
import { layerActionSchema, layerOpacitySchema, type LayerAction } from './layerAction';

/** Resolves a layer target in the editor before crossing the transport. */
const resolvedOpacityParams = z.object({ id: z.string().min(1), opacity: layerOpacitySchema });

/** The schema and editor metadata of the correlated document operations. */
export const documentOperations = {
  opacity: {
    id: 'layer.setOpacity',
    label: 'Set layer opacity',
    description: 'Sets opacity (0 to 1) on the active or specified layer.',
    params: resolvedOpacityParams.partial({ id: true })
  },
  layer: {
    id: 'layer.action',
    label: 'Layer action',
    description: 'Dispatches a validated low-level layer tree command.',
    params: layerActionSchema
  },
  undo: {
    id: 'history.undo',
    label: 'Undo',
    description: 'Undoes the last edit, or cancels an active transform or local undo session.',
    shortcut: 'z'
  }
} as const;

/** Recognizes an older layer update that writes only opacity, preserving its captured target. */
export function opacityUpdateParams(action: LayerAction): z.infer<typeof resolvedOpacityParams> | undefined {
  if (action.type === 'update' && action.patch.opacity !== undefined && Object.keys(action.patch).length === 1) {
    return { id: action.id, opacity: action.patch.opacity };
  }
}

/** The operation as executed by the engine. All layer targets are already concrete. */
export const documentOperationSchema = z.discriminatedUnion('id', [
  z.object({ id: z.literal(documentOperations.opacity.id), params: resolvedOpacityParams }),
  z.object({ id: z.literal(documentOperations.layer.id), params: documentOperations.layer.params }),
  z.object({ id: z.literal(documentOperations.undo.id) })
]);

export type DocumentOperation = z.infer<typeof documentOperationSchema>;

/** A worker request and its client-generated correlation ID. */
export const operationCommandSchema = z.object({
  type: z.literal('operation'),
  requestId: z.string().min(1),
  operation: documentOperationSchema
});

export type OperationCommand = z.infer<typeof operationCommandSchema>;

/**
 * The terminal result of an operation. Accepted indicates that the request was handed off and its final document
 * effect is unknown. Rolled back means an in-flight operation failed or a modal preview was discarded.
 */
export const operationSettlementSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('committed') }),
  z.object({ status: z.literal(['noop', 'refused', 'rolled-back', 'accepted']), reason: z.string() })
]);

export type OperationSettlement = z.infer<typeof operationSettlementSchema>;

/** Adds correlation to the result returned to the caller and to dispatch observers. */
export type OperationOutcome = OperationSettlement & { requestId: string };

/** The final reply uses the request ID even if there was no edit transaction (for example, a missing target). */
export const operationReplySchema = z.object({
  type: z.literal('operated'),
  requestId: operationCommandSchema.shape.requestId,
  result: z.object({ ok: z.literal(true), value: operationSettlementSchema })
});

export type OperationReply = z.infer<typeof operationReplySchema>;

/** The document action a host should take while one of its previews is open. */
export type ModalEditDecision =
  | { action: 'allow' }
  | { action: 'refuse'; reason: string }
  | { action: 'cancel'; modal: 'localUndo' | 'transform'; reason: string };

/** Undo cancels the top modal. Transform blocks document edits until canceled or applied. */
export function modalEditPolicy(
  command: string, active: { localUndo: boolean; transform: boolean }
): ModalEditDecision {
  const undo = command === 'undo' || command === documentOperations.undo.id;
  if (undo && active.localUndo) {
    return { action: 'cancel', modal: 'localUndo', reason: 'Local Undo canceled.' };
  }

  if (active.transform) {
    if (undo) {
      return { action: 'cancel', modal: 'transform', reason: 'Transform canceled.' };
    }

    if (!transformSafeCommands.has(command)) {
      return { action: 'refuse', reason: 'Apply or cancel the transform before making this edit.' };
    }
  }

  return { action: 'allow' };
}

const transformSafeCommands = new Set([
  'view', 'selection-view', 'debug', 'live-tail', 'adaptive-quality', 'diagnostics', 'telemetry',
  'download', 'png', 'cancel'
]);
