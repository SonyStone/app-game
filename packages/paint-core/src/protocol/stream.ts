import type { ObserverCommand, ObserverEvent, PaintEvent, PaintRuntimeCommand } from '../protocol';
import type { Tagged } from './command';

/** Ordered input and replaceable view updates. Observer subscriptions are registered streams. */
export const inputStreamTags = {
  begin: true, samples: true, 'replace-stroke': true, end: true, cancel: true, view: true,
  warm: true, 'selection-view': true, 'watch-regions': true
} as const satisfies Partial<Record<PaintRuntimeCommand['type'], true>>;

export type ProtocolInputStream = Tagged<PaintRuntimeCommand, keyof typeof inputStreamTags> | ObserverCommand;

/** Continuous reports from the runtime. */
export const outputStreamTags = {
  state: true, frame: true, telemetry: true, selection: true, 'debug-progress': true
} as const satisfies Partial<Record<PaintEvent['type'], true>>;

export type ProtocolOutputStream = Tagged<PaintEvent, keyof typeof outputStreamTags> | ObserverEvent;
