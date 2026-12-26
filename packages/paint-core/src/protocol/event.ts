import type { EditReceipt, PaintEvent } from '../protocol';
import type { Tagged } from './command';

type OperationIdentity = {
  generation: number;
  opId: number;
  kind: EditReceipt['kind'];
  revision: number;
} & ({ requestId: string; ingressSeq?: never } | { ingressSeq: number; requestId?: never });

/**
 * An operation's document, presentation and storage boundaries. A successful primary submission certifies
 * every pending committed operation at or before the submitted document revision.
 */
export type EditMilestone = OperationIdentity & (
  | { milestone: 'accepted'; preview: boolean }
  | { milestone: 'committed' }
  | { milestone: 'rolled-back' | 'rejected'; reason?: string }
  | { milestone: 'hashed'; documentHash: string }
  | { milestone: 'presented'; rendererEpoch: number }
  | { milestone: 'presentation-skipped'; reason: 'no-primary' | 'device-lost' | 'failed' | 'closed'; rendererEpoch: number }
  | { milestone: 'durable'; saveVersion: number; savedRevision: number }
  | { milestone: 'durability-skipped'; reason: 'memory' | 'failed' | 'closed' | 'lease-lost'; saveVersion: number; savedRevision: number }
);

/** Lifecycle milestones share the receipt tag with completed edit receipts. */
export type MilestoneEvent = { type: 'receipt'; lifecycle: EditMilestone };

export const lifecycleTags = {
  ready: true, receipt: true, disposed: true, 'storage-lock': true, restored: true, error: true, 'ingress-warning': true
} as const satisfies Partial<Record<PaintEvent['type'], true>>;

type Download = Tagged<PaintEvent, 'download'>;

/** Runtime events may arrive without a pending request, including explicit UI downloads. */
export type ProtocolEvent = Tagged<PaintEvent, keyof typeof lifecycleTags> | MilestoneEvent |
  (Download & { requestId?: undefined });

export const replyTags = {
  'brush-resources': true, 'debug-probed': true, imported: true, 'brush-command': true, edited: true, operated: true,
  'picked-color': true, 'layers-found': true, 'blend-pictures': true, 'live-listed': true, 'live-tiles': true, checkpointed: true
} as const satisfies Partial<Record<PaintEvent['type'], true>>;

/** A checkpoint handshake or the result of an RPC. */
export type ProtocolReply = Tagged<PaintEvent, keyof typeof replyTags> | (Download & { requestId: string });

/** Events visible to a reader that understands v1 receipts. */
export type PaintConnectionEvent = PaintEvent | MilestoneEvent;
