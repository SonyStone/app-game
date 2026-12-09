import type { PaintRuntimeCommand } from '../protocol';

/** Selects a tag even when a payload type groups several tags in one union member. */
export type Tagged<Message, Tag> = Message extends { type: infer Type }
  ? Tag extends Type ? Message & { type: Tag } : never
  : never;

/** Commands can change engine state. Stats and read probes are classified separately. */
export const commandTags = {
  init: true, dispose: true, recover: true, checkpoint: true, save: true, import: true,
  folder: true, layer: true, operation: true, undo: true, redo: true, selection: true, edit: true, feature: true,
  'history-source': true, 'brush-command': true, 'brush-resources': true, 'live-apply': true,
  debug: true, receipts: true, diagnostics: true, telemetry: true, 'live-tail': true,
  'adaptive-quality': true, blending: true, 'pixel-view': true, 'mask-overlay': true, 'mask-paint': true
} as const satisfies Partial<Record<PaintRuntimeCommand['type'], true>>;

/** Fault injection changes runtime state and shares the debug-probe tag with read-only queries. */
export type ProtocolCommand =
  | Tagged<PaintRuntimeCommand, Exclude<keyof typeof commandTags, 'brush-resources'>>
  | Exclude<Tagged<PaintRuntimeCommand, 'brush-resources'>, { action: 'stats' }>
  | (Tagged<PaintRuntimeCommand, 'debug-probe'> & { probe: { kind: 'inject-fault' } });
