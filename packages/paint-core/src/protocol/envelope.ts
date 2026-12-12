import { documentOperations, operationCommandSchema, type DocumentOperation } from '../operations/documentOperations';
import type { ObserverCommand, PaintConnectionCommand, PaintRuntimeCommand } from '../protocol';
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

/** Identifies a v1 sender even if the first payload fails validation. */
export function inputGeneration(value: unknown): number | undefined {
  if (record(value) && value.version === 1 && positiveInteger(value.generation)) {
    return value.generation;
  }
}

/** Wraps a command without copying its payload or transferables. */
export function encodePaintInput(payload: PaintConnectionCommand, generation: number, seq: number): PaintInputEnvelope {
  return { version: 1, generation, seq, channel: inputChannel(payload), payload } as PaintInputEnvelope;
}

/** Encodes direct-runtime fixture commands for tests that exercise the current connection. */
export function encodeRecordedPaintInput(input: PaintRuntimeCommand, generation: number, seq: number): PaintInputEnvelope {
  return encodePaintInput(connectionCommand(input, `legacy:${generation}:${seq}`), generation, seq);
}

function connectionCommand(command: PaintRuntimeCommand, requestId: string): PaintConnectionCommand {
  let operation: DocumentOperation;
  switch (command.type) {
    case 'undo': operation = { id: documentOperations.undo.id }; break;
    case 'redo': operation = { id: documentOperations.redo.id }; break;
    case 'layer': operation = { id: documentOperations.layer.id, params: command.action }; break;
    case 'blending': operation = { id: documentOperations.blending.id, params: { linear: command.linear } }; break;
    case 'history-source': operation = { id: documentOperations.historySource.id, params: { id: command.id } }; break;
    case 'feature':
      operation = { id: documentOperations.feature.id, params: { feature: command.feature, command: command.command } };
      break;
    case 'import':
      operation = { id: documentOperations.import.id, params: 'file' in command ? { file: command.file } : { text: command.text } };
      break;
    case 'folder': {
      const { type: _type, ...params } = command;
      operation = { id: documentOperations.folder.id, params };
      break;
    }
    case 'selection': {
      const { type: _type, ...params } = command;
      operation = { id: documentOperations.selectionPixels.id, params };
      break;
    }
    default: return command;
  }

  return { type: 'operation', operation, requestId };
}

/** Wraps an existing event without copying its payload or its transferables. */
export function encodePaintOutput(payload: PaintConnectionEvent, generation: number, seq: number): PaintOutputEnvelope {
  return { version: 1, generation, seq, channel: outputChannel(payload), payload } as PaintOutputEnvelope;
}

/** Validates the v1 header, payload and channel before admitting a command. */
export function decodePaintInput(
  value: unknown,
  hasObserver: (type: ObserverCommand['type']) => boolean
): PaintInputEnvelope | undefined {
  if (!record(value) || !validEnvelope(value) || !validInput(value.payload, hasObserver) || inputChannel(value.payload) !== value.channel) {
    return;
  }

  return value as PaintInputEnvelope;
}

/** Only a well-addressed command with a known operation can receive a parameter refusal after decoding fails. */
export function invalidOperationRequest(value: unknown) {
  if (!record(value) || !validEnvelope(value) || value.channel !== 'command') {
    return;
  }

  const { payload } = value;
  if (!record(payload) || payload.type !== 'operation' || !record(payload.operation)) {
    return;
  }

  const { id } = payload.operation;
  const requestId = operationCommandSchema.shape.requestId.safeParse(payload.requestId);
  if (requestId.success && Object.values(documentOperations).some((definition) => definition.id === id)) {
    return { generation: value.generation, seq: value.seq, requestId: requestId.data };
  }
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

function inputChannel(payload: PaintConnectionCommand): PaintInputEnvelope['channel'] {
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
type _InputTagsCovered = AssertCovered<Exclude<PaintConnectionCommand['type'], AllInputTags>>;
type _OutputTagsCovered = AssertCovered<Exclude<PaintConnectionEvent['type'], AllOutputTags>>;
