import type { ObserverCommand, PaintRuntimeCommand } from '../protocol';
import { commandTags, type ProtocolCommand } from './command';
import { lifecycleTags, replyTags, type PaintConnectionEvent, type ProtocolEvent, type ProtocolReply } from './event';
import { queryTags, type ProtocolQuery } from './query';
import { inputStreamTags, outputStreamTags, type ProtocolInputStream, type ProtocolOutputStream } from './stream';
import { positiveInteger, record, validInput, validOutput } from './validate';

/** Sequence numbers increase independently in each direction within one runtime generation. */
type Envelope<Channel, Payload> = {
  version: 1;
  generation: number;
  seq: number;
  channel: Channel;
  payload: Payload;
};

/** V1 messages sent by the client. */
export type PaintInputEnvelope =
  | Envelope<'command', ProtocolCommand>
  | Envelope<'query', ProtocolQuery>
  | Envelope<'stream', ProtocolInputStream>;

/** V1 messages sent by the runtime. */
export type PaintOutputEnvelope =
  | Envelope<'stream', ProtocolOutputStream>
  | Envelope<'reply', ProtocolReply>
  | Envelope<'event', ProtocolEvent>;

/** Payload and correlation retained when a wire message is queued for dispatch. */
export type PaintIngress = { command: PaintRuntimeCommand; seq?: number; generation?: number };

/** Identifies a v1 sender even if the first payload fails validation. */
export function inputGeneration(value: unknown): number | undefined {
  if (record(value) && value.version === 1 && positiveInteger(value.generation)) {
    return value.generation;
  }
}

/** Wraps an existing command without copying its payload or its transferables. */
export function encodePaintInput(payload: PaintRuntimeCommand, generation: number, seq: number): PaintInputEnvelope {
  return { version: 1, generation, seq, channel: inputChannel(payload), payload } as PaintInputEnvelope;
}

/** Wraps an existing event without copying its payload or its transferables. */
export function encodePaintOutput(payload: PaintConnectionEvent, generation: number, seq: number): PaintOutputEnvelope {
  return { version: 1, generation, seq, channel: outputChannel(payload), payload } as PaintOutputEnvelope;
}

/** Accepts the legacy payload or a v1 envelope. The runtime pins the format at its first init. */
export function decodePaintInput(
  value: unknown,
  hasObserver: (type: ObserverCommand['type']) => boolean
): PaintIngress | undefined {
  if (!record(value)) {
    return;
  }

  if (!('version' in value)) {
    return validInput(value, hasObserver) ? { command: value } : undefined;
  }

  if (!validEnvelope(value) || !record(value.payload) || !validInput(value.payload, hasObserver) || inputChannel(value.payload) !== value.channel) {
    return;
  }

  return { command: value.payload, generation: value.generation, seq: value.seq };
}

/** Reads a runtime event after checking its header, tag and transport fields. */
export function decodePaintOutput(value: unknown): PaintOutputEnvelope | undefined {
  if (!record(value) || !validEnvelope(value) || !validOutput(value.payload) || outputChannel(value.payload) !== value.channel) {
    return;
  }

  if (value.payload.type === 'receipt' && 'lifecycle' in value.payload && value.payload.lifecycle.generation !== value.generation) {
    return;
  }

  return value as PaintOutputEnvelope;
}

function validEnvelope(value: Record<string, unknown>): value is Record<string, unknown> & Envelope<unknown, unknown> {
  return value.version === 1 && positiveInteger(value.generation) && positiveInteger(value.seq);
}

function inputChannel(payload: PaintRuntimeCommand): PaintInputEnvelope['channel'] {
  if (payload.type === 'brush-resources' && payload.action === 'stats') {
    return 'query';
  }
  if (payload.type === 'debug-probe' && payload.probe.kind === 'inject-fault') {
    return 'command';
  }
  if (Object.hasOwn(commandTags, payload.type)) {
    return 'command';
  }
  return Object.hasOwn(queryTags, payload.type) ? 'query' : 'stream';
}

function outputChannel(payload: PaintConnectionEvent): PaintOutputEnvelope['channel'] {
  if (payload.type === 'download') {
    return payload.requestId === undefined ? 'event' : 'reply';
  }
  if (Object.hasOwn(lifecycleTags, payload.type)) {
    return 'event';
  }
  return Object.hasOwn(replyTags, payload.type) ? 'reply' : 'stream';
}

// A new facade tag must be assigned to a channel before either encoder can accept it.
type AllInputTags = keyof typeof commandTags | keyof typeof queryTags | keyof typeof inputStreamTags | ObserverCommand['type'];
type AllOutputTags = keyof typeof lifecycleTags | keyof typeof replyTags | keyof typeof outputStreamTags |
  ProtocolOutputStream['type'] | 'download';
type AssertCovered<Missing extends never> = Missing;
type _InputTagsCovered = AssertCovered<Exclude<PaintRuntimeCommand['type'], AllInputTags>>;
type _OutputTagsCovered = AssertCovered<Exclude<PaintConnectionEvent['type'], AllOutputTags>>;
