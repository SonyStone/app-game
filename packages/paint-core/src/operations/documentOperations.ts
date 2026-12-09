import { z } from 'zod';
import { layerActionSchema, layerOpacitySchema } from './layerAction';
import type { ModalOperation } from './modalPolicy';

/** Resolves a layer target in the editor before crossing the transport. */
const resolvedOpacityParams = z.object({ id: z.string().min(1), opacity: layerOpacitySchema });

/** The schema and editor metadata of the correlated document operations. */
export const documentOperations = {
  opacity: {
    id: 'layer.setOpacity',
    label: 'Set layer opacity',
    description: 'Sets opacity (0 to 1) on the active or specified layer.',
    modal: 'edit',
    params: resolvedOpacityParams.partial({ id: true })
  },
  layer: {
    id: 'layer.action',
    label: 'Layer action',
    description: 'Dispatches a validated low-level layer tree command.',
    modal: 'edit',
    params: layerActionSchema
  },
  undo: {
    id: 'history.undo',
    label: 'Undo',
    description: 'Undoes the last edit, or cancels an active transform or local undo session.',
    modal: 'undo'
  }
} as const satisfies Record<string, ModalOperation & { id: string; label: string; description: string; params?: z.ZodType }>;

const definitionsById = {
  [documentOperations.opacity.id]: documentOperations.opacity,
  [documentOperations.layer.id]: documentOperations.layer,
  [documentOperations.undo.id]: documentOperations.undo
} satisfies Record<DocumentOperation['id'], ModalOperation>;

/** Resolves an engine request to its operation metadata. */
export function documentOperationDefinition(operation: DocumentOperation) {
  return definitionsById[operation.id];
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

/** Adds correlation to the result returned to the caller and to dispatch observers. */
export type OperationOutcome = OperationSettlement & { requestId: string };

/** The final reply uses the request ID even if there was no edit transaction (for example, a missing target). */
export const operationReplySchema = z.object({
  type: z.literal('operated'),
  requestId: operationCommandSchema.shape.requestId,
  result: z.object({ ok: z.literal(true), value: operationSettlementSchema })
});

export type OperationReply = z.infer<typeof operationReplySchema>;
