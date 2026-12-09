import type { DebugProbePhase } from '@app-game/paint-core/debugProtocol';
import type { EditReceipt, PaintEvent, TelemetryEvent } from '@app-game/paint-core/protocol';
import type { EngineDebugObserver } from '../engine/createPaintEngine';
import type { DispatchResult, OperatorDispatchEvent } from '../operators';

/** Recent editor traffic, with GPU errors retained separately from command and event traffic. */
export type PaintTrace = {
  commands: PaintTraceMessage[];
  events: PaintTraceMessage[];
  operators: PaintTraceOperator[];
  errors: PaintTraceError[];
  gpuErrors: PaintTraceError[];
  receipts: EditReceipt[];
};

/** One operator dispatch recorded in the bounded trace log. */
export type PaintTraceOperator = {
  sequence: number;
  time: number;
  id: string;
  source?: string;
  status: DispatchResult['status'];
  params?: TraceValue;
  message?: string;
};

/** One abbreviated command or event. Sequence numbers correlate traffic across the trace arrays. */
export type PaintTraceMessage = {
  sequence: number;
  time: number;
  type: string;
  details: Record<string, TraceValue>;
};

type TraceValue = null | boolean | number | string | TraceValue[] | { [key: string]: TraceValue };

/** One reported failure, without non-cloneable error objects or causes. */
export type PaintTraceError = {
  sequence: number;
  time: number;
  message: string;
  code?: string;
  recoverable?: boolean;
  background?: boolean;
};

/** Collects bounded diagnostics and maintains the command watermark used by settlement. */
export function createPaintTrace(capacity = 500) {
  const commands = ring<PaintTraceMessage>(capacity);
  const events = ring<PaintTraceMessage>(capacity);
  const operators = ring<PaintTraceOperator>(capacity);
  const errors = ring<PaintTraceError>(capacity);
  const gpuErrors = ring<PaintTraceError>(capacity);
  const changes = new EventTarget();
  let sequence = 0;
  let posted = 0;
  let acknowledged = 0;
  let ended = 0;
  let phase: DebugProbePhase | undefined;
  let pendingSaves = 0;
  let telemetry: TelemetryEvent | undefined;
  const notify = () => {
    changes.dispatchEvent(new Event('change'));
  };
  const stamp = () => ({ sequence: ++sequence, time: performance.now() });
  const observer: EngineDebugObserver = {
    command(command) {
      if (command.type !== 'debug-probe' || command.probe.kind === 'inject-fault') {
        posted++;
      }

      if (command.type === 'end') {
        ended++;
      }

      if (command.type === 'init') {
        acknowledged = posted - 1;
        phase = undefined;
        pendingSaves = 0;
        telemetry = undefined;
      }

      const { type, ...payload } = command;
      commands.push({ ...stamp(), type, details: summarizeFields(payload, 3) });
      notify();
    },
    event(event) {
      if (event.type === 'telemetry') {
        telemetry = event;
        pendingSaves = event.debugPendingSaves ?? pendingSaves;
      }

      if (event.type === 'debug-progress') {
        phase = event.phase;
      }

      if (event.type === 'debug-probed') {
        phase = undefined;
      }

      if (event.type === 'error') {
        const { message, code, recoverable, background } = event;
        recordError({ message, code, recoverable, background }, code !== undefined);
      } else if ('result' in event && !event.result.ok) {
        recordError({ message: event.result.error }, false);
      }

      if (event.type !== 'state' && event.type !== 'telemetry' && event.type !== 'frame') {
        events.push({ ...stamp(), type: event.type, details: eventDetails(event) });
      }

      notify();
    },
    error(error) {
      recordError({ message: error.message, code: 'code' in error ? error.code : undefined }, error.kind === 'gpu');
      notify();
    }
  };

  return {
    observer,
    notify,
    /** Wakes a waiter once new engine traffic or a readiness transition is observed. */
    change: (signal: AbortSignal) => new Promise<void>((resolve) => {
      changes.addEventListener('change', () => resolve(), { once: true, signal });
    }),
    watermark: () => posted,
    unacknowledged: () => posted - acknowledged,
    acknowledged: (through: number) => { acknowledged = Math.max(acknowledged, through); },
    endCount: () => ended,
    phase: () => phase,
    pendingSaves: () => pendingSaves,
    /** Most recent full telemetry event since the latest runtime initialization. */
    telemetry: () => telemetry,
    recentErrors: () => errors.items().slice(-10).map((entry) => ({ ...entry })),
    read(receipts: EditReceipt[] = []): PaintTrace {
      return structuredClone({
        commands: commands.items(),
        events: events.items(),
        operators: operators.items(),
        errors: errors.items(),
        gpuErrors: gpuErrors.items(),
        receipts
      });
    },
    /** Records one operator dispatch in the bounded log. */
    recordOperator(event: OperatorDispatchEvent) {
      operators.push({
        ...stamp(),
        id: event.id,
        ...(event.source !== undefined ? { source: event.source } : {}),
        status: event.outcome.status,
        ...(event.params !== undefined ? { params: summarize(event.params, 3) } : {}),
        ...('message' in event.outcome ? { message: event.outcome.message } : {})
      });
      notify();
    },
    clear() {
      commands.clear();
      events.clear();
      operators.clear();
      errors.clear();
      gpuErrors.clear();
    }
  };

  function recordError(error: Omit<PaintTraceError, 'sequence' | 'time'>, gpu: boolean) {
    const entry = { ...stamp(), ...error };
    errors.push(entry);
    if (gpu) {
      gpuErrors.push(entry);
    }
  }
}

function eventDetails(event: PaintEvent): Record<string, TraceValue> {
  if (event.type === 'debug-probed') {
    const { requestId, result } = event;
    return { requestId, result: result.ok ? { ok: true, kind: result.value.kind } : { ok: false, error: result.error } };
  }

  const { type: _type, ...payload } = event;
  return summarizeFields(payload, 3);
}

function summarizeFields(value: object, depth: number): Record<string, TraceValue> {
  return Object.fromEntries(Object.entries(value).slice(0, 16).map(([key, field]: [string, unknown]) => {
    if (Array.isArray(field) && (key === 'samples' || key === 'predicted')) {
      return [key, { count: field.length, first: summarize(field[0], depth), last: summarize(field.at(-1), depth) }];
    }

    return [key, summarize(field, depth)];
  }));
}

function summarize(value: unknown, depth: number): TraceValue {
  if (typeof value === 'string') {
    return value.length > 256 ? `${value.slice(0, 256)}…` : value;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'boolean' || value === null) {
    return value;
  }

  if (value instanceof Blob) {
    return { bytes: value.size, type: value.type };
  }

  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return { bytes: value.byteLength };
  }

  if (Array.isArray(value)) {
    return { count: value.length };
  }

  if (typeof value === 'object' && value && depth > 0) {
    return summarizeFields(value, depth - 1);
  }

  return null;
}

/** Keeps the latest entries up to capacity and reads them in insertion order. */
export function ring<T>(capacity: number) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) {
    throw new Error('Trace capacity must be a positive integer.');
  }

  const entries: T[] = [];
  let next = 0;
  return {
    push(value: T) {
      entries[next] = value;
      next = (next + 1) % capacity;
    },
    items: () => entries.length < capacity ? [...entries] : [...entries.slice(next), ...entries.slice(0, next)],
    clear() {
      entries.length = 0;
      next = 0;
    }
  };
}
