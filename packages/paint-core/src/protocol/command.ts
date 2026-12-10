import type { PaintConnectionCommand } from '../protocol';

/** Selects a tag even when a payload type groups several tags in one union member. */
export type Tagged<Message, Tag> = Message extends { type: infer Type }
  ? Tag extends Type ? Message & { type: Tag } : never
  : never;

/** Commands can change engine state. Stats and read probes are classified separately. */
export const commandTags = {
  init: true, dispose: true, recover: true, checkpoint: true, save: true,
  operation: true, edit: true, 'brush-command': true, 'brush-resources': true, 'live-apply': true,
  debug: true, receipts: true, diagnostics: true, telemetry: true, 'live-tail': true,
  'adaptive-quality': true, 'pixel-view': true, 'mask-overlay': true, 'mask-paint': true
} as const satisfies Partial<Record<PaintConnectionCommand['type'], true>>;

/** Fault injection changes runtime state and shares the debug-probe tag with read-only queries. */
export type ProtocolCommand =
  | Tagged<PaintConnectionCommand, Exclude<keyof typeof commandTags, 'brush-resources'>>
  | Exclude<Tagged<PaintConnectionCommand, 'brush-resources'>, { action: 'stats' }>
  | (Tagged<PaintConnectionCommand, 'debug-probe'> & { probe: { kind: 'inject-fault' } });
