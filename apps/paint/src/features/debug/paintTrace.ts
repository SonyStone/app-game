import { untrack } from 'solid-js';
import type { DebugProbePhase } from '@app-game/paint-core/debugProtocol';
import type { EditReceipt, PaintConnectionEvent, PaintEvent, TelemetryEvent } from '@app-game/paint-core/protocol';
import type { EngineDebugObserver } from '../engine';
import type { DispatchResult, OperatorDispatchEvent } from '../operators';
import { ring } from '../../shared/ring';
import { stackOf, type PageErrorSource } from './capturePaintErrors';
import { emitPaintBreadcrumb, paintFrameBreadcrumbsEnabled } from './paintBreadcrumbs';

/** Recent editor traffic, with GPU errors retained separately from command and event traffic. */
export type PaintTrace = {
  commands: PaintTraceMessage[];
  events: PaintTraceMessage[];
  operators: PaintTraceOperator[];
  errors: PaintTraceError[];
  warnings: PaintTraceError[];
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
  requestId: string;
  code?: Extract<DispatchResult, { status: 'refused' }>['code'];
  reason?: string;
  params?: TraceValue;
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
  /** Time first seen and time of the most recent repeat, on the browser's performance clock. */
  time: number;
  lastTime: number;
  count: number;
  source: PageErrorSource | 'engine' | 'worker' | 'webgpu';
  message: string;
  /** Stack from the reporting context, if it was available. */
  stack: string | null;
  code?: string;
  recoverable?: boolean;
  background?: boolean;
};

/** Collects bounded diagnostics and maintains the command watermark used by settlement. */
export function createPaintTrace(capacity = 500, breadcrumbs = false) {
  const commands = ring<PaintTraceMessage>(capacity);
  const events = ring<PaintTraceMessage>(capacity);
  const operators = ring<PaintTraceOperator>(capacity);
  const errors = ring<PaintTraceError>(capacity);
  const warnings = ring<PaintTraceError>(capacity);
  const gpuErrors = ring<PaintTraceError>(capacity);
  const changes = new EventTarget();
  let sequence = 0;
  let posted = 0;
  let acknowledged = 0;
  let ended = 0;
  let generation = 0;
  let frame = 0;
  let lastFrameAt = -Infinity;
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
        generation = command.generation ?? generation + 1;
        acknowledged = posted - 1;
        phase = undefined;
        pendingSaves = 0;
        telemetry = undefined;
      }

      if (breadcrumbs && ('requestId' in command || command.type === 'init' || command.type === 'begin' || command.type === 'end')) {
        emitPaintBreadcrumb({
          kind: 'request', generation, requestId: 'requestId' in command ? command.requestId : undefined,
          detail: command.type === 'debug-probe' ? command.probe.kind : command.type
        });
      }

      const { type, ...payload } = command;
      commands.push({ ...stamp(), type, details: summarizeFields(payload, 3) });
      notify();
    },
    event(event, sourceGeneration = generation) {
      if (event.type === 'frame') {
        // The performance monitor can make the engine emit frames while no client or sink wants breadcrumbs for them.
        if (breadcrumbs && untrack(paintFrameBreadcrumbsEnabled)) {
          recordActivity(event, sourceGeneration);
        }

        return;
      }

      if (event.type === 'telemetry' && sourceGeneration === generation) {
        telemetry = event;
        pendingSaves = event.debugPendingSaves ?? pendingSaves;
      }

      if (event.type === 'debug-progress' && sourceGeneration === generation) {
        phase = event.phase;
      }

      if (event.type === 'debug-probed' && sourceGeneration === generation) {
        phase = undefined;
      }

      if (breadcrumbs) {
        recordActivity(event, sourceGeneration);
      }

      if (event.type === 'error') {
        const { message, code, recoverable, background } = event;
        recordError({ source: code ? 'webgpu' : 'engine', message, code, recoverable, background }, sourceGeneration);
      } else if (event.type === 'ingress-warning') {
        const detail = event.reason === 'invalid-samples' ? `Dropped ${event.discarded} invalid stroke samples` : event.reason;
        recordError({ source: 'engine', message: `Input ${event.generation}/${event.seq}: ${detail}`, warning: true });
      } else if ('result' in event && !event.result.ok) {
        recordError({ source: 'engine', message: event.result.error }, sourceGeneration);
      }

      if (event.type !== 'state' && event.type !== 'telemetry') {
        if (event.type === 'receipt' && 'lifecycle' in event) {
          events.push({ ...stamp(), type: 'milestone', details: summarizeFields(event.lifecycle, 2) });
        } else {
          events.push({ ...stamp(), type: event.type, details: eventDetails(event) });
        }
      }

      notify();
    },
    error(error) {
      const cause = 'cause' in error ? error.cause : undefined;
      const native = workerFailure(cause);
      recordError({
        source: error.kind === 'gpu' ? 'webgpu' : native ? 'worker' : 'engine',
        message: error.message, code: 'code' in error ? error.code : undefined,
        stack: stackOf(cause) ?? native?.stack
      });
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
    /** Records page diagnostics, deduplicating repeats and routing console warnings to their own ring. */
    recordPageError: recordError,
    /** Most recent full telemetry event since the latest runtime initialization. */
    telemetry: () => telemetry,
    recentErrors: () => errors.items().slice(-10).map((entry) => ({ ...entry })),
    read(receipts: EditReceipt[] = []): PaintTrace {
      return structuredClone({
        commands: commands.items(),
        events: events.items(),
        operators: operators.items(),
        errors: errors.items(),
        warnings: warnings.items(),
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
        requestId: event.outcome.requestId,
        ...(event.outcome.status === 'refused' ? { code: event.outcome.code } : {}),
        ...('reason' in event.outcome ? { reason: event.outcome.reason } : {}),
        ...(event.params !== undefined ? { params: summarize(event.params, 3) } : {})
      });
      notify();
    },
    clear() {
      commands.clear();
      events.clear();
      operators.clear();
      errors.clear();
      warnings.clear();
      gpuErrors.clear();
    }
  };

  function recordActivity(event: PaintConnectionEvent, generation: number) {
    if (event.type === 'debug-progress') {
      emitPaintBreadcrumb({ kind: 'phase', generation, requestId: event.requestId, phase: event.phase });
    } else if (event.type === 'ready' || event.type === 'disposed') {
      emitPaintBreadcrumb({ kind: 'phase', generation, phase: event.type });
    } else if (event.type === 'receipt') {
      if ('lifecycle' in event) {
        const { generation, opId, requestId, milestone } = event.lifecycle;
        emitPaintBreadcrumb({ kind: 'milestone', generation, opId, requestId, milestone });
      } else {
        const { opId, requestId, status } = event.receipt;
        emitPaintBreadcrumb({ kind: 'receipt', generation, opId, requestId, detail: status });
      }
    } else if ('requestId' in event) {
      if (event.requestId !== undefined) {
        emitPaintBreadcrumb({ kind: 'reply', generation, requestId: event.requestId, detail: event.type });
      }
    } else if (event.type === 'frame') {
      frame++;
      const now = performance.now();
      if (now - lastFrameAt >= 100) {
        lastFrameAt = now;
        emitPaintBreadcrumb({ kind: 'frame', generation, frame });
      }
    }
  }

  function recordError({
    stack, warning, fallbackStack, ...error
  }: Omit<PaintTraceError, 'sequence' | 'time' | 'lastTime' | 'count' | 'stack'> & {
    stack?: string; warning?: true; fallbackStack?: () => string | undefined
  }, sourceGeneration = generation) {
    const { source } = error;
    const message = error.message.slice(0, 2_048);
    const isWarning = warning || source === 'console.warn';
    if (breadcrumbs && !isWarning) {
      emitPaintBreadcrumb({ kind: 'error', generation: sourceGeneration, detail: `${source}: ${message}` });
    }

    const log = isWarning ? warnings : errors;
    if (source !== 'engine' && source !== 'worker' && source !== 'webgpu') {
      const previous = log.items().find((entry) => entry.source === source && entry.message === message);
      if (previous) {
        previous.count++;
        previous.lastTime = performance.now();
        return;
      }
    }

    const { sequence, time } = stamp();
    const entry = { ...error, sequence, time, lastTime: time, count: 1, message, stack: (stack ?? fallbackStack?.())?.slice(0, 4_096) ?? null };
    log.push(entry);
    if (source === 'webgpu') {
      gpuErrors.push(entry);
    }
  }
}

function workerFailure(value: unknown) {
  if (value && typeof value === 'object' && 'kind' in value && 'cause' in value) {
    if (value.kind === 'error' && typeof ErrorEvent !== 'undefined' && value.cause instanceof ErrorEvent) {
      const { error, filename, lineno, colno } = value.cause;
      return { stack: stackOf(error) ?? (filename ? `${filename}:${lineno}:${colno}` : undefined) };
    }

    if (value.kind === 'messageerror' || value.kind === 'create' || value.kind === 'post') {
      return { stack: stackOf(value.cause) };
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
