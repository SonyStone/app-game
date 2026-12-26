import type { DebugProbe } from '../debugProtocol';
import type { PaintRuntimeCommand } from '../protocol';
import type { Tagged } from './command';

/** Queries can finalize a stroke, update the live listing, or fence work already requested. */
export const queryTags = {
  'pick-color': true, 'layers-at': true, 'blend-pictures': true, download: true, png: true, psd: true, 'live-list': true, 'live-read': true, 'debug-probe': true
} as const satisfies Partial<Record<PaintRuntimeCommand['type'], true>>;

/** V1 queries include the settle fence, but never fault injection or resource writes. */
export type ProtocolQuery =
  | Tagged<PaintRuntimeCommand, Exclude<keyof typeof queryTags, 'debug-probe'>>
  | Extract<Tagged<PaintRuntimeCommand, 'brush-resources'>, { action: 'stats' }>
  | (Tagged<PaintRuntimeCommand, 'debug-probe'> & { probe: Exclude<DebugProbe, { kind: 'inject-fault' }> });
