import type { PaintEvent } from '@app-game/paint-core/protocol';

type FrameEvent = Extract<PaintEvent, { type: 'frame' }>;
import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, untrack } from 'solid-js';
import { ring } from '../../shared/ring';
import { paintBuild } from '../pwa';
import {
  abbreviate,
  describeTarget,
  readEnvironment,
  readKey,
  readWheel,
  recordedPointerTypes,
  recordingVersion,
  type InputRecording,
  type RecordedEvent,
  type RecordedPointer
} from './inputRecording';

/** Clock snapshot correlating browser `performance.now()` with wall-clock time for native-shell alignment. */
export type FlightClockAnchor = {
  perfNow: number;
  timeOrigin: number;
  wallMs: number;
};

/** One worker frame timing entry materialized from the fixed frame ring. */
export type FlightFrameSample = {
  arrivalMs: number;
  renderMs: number;
  queueWaitMs: number;
  oldestInputAgeMs: number;
  processedInputAgeMs: number;
};

/** Pointer-delivery summary computed from `dispatchNow - timeStamp` across the captured pointer ring. */
export type FlightPointerSummary = {
  totalSamples: number;
  rawSamples: number;
  moveSamples: number;
  avgDeliveryLagMs: number;
  maxDeliveryLagMs: number;
};

/** Snapshot returned by {@link FlightRecorder.snapshot}; `recording` is standard `InputRecording` v1. */
export type FlightSnapshot = {
  recording: InputRecording;
  flight: {
    version: 1;
    capturedAt: string;
    clockAnchor: FlightClockAnchor;
    pointerSummary: FlightPointerSummary;
    frames: FlightFrameSample[];
    state: Record<string, unknown>;
    extra?: Record<string, unknown>;
  };
};

/**
 * Always-on, zero-GC flight recorder for debug builds.
 *
 * Keeps a fixed-size Structure-of-Arrays TypedArray ring for high-frequency pointer/stylus events (~1.2 MB, 16,384
 * slots — ~55 s of continuous 300 Hz drawing or 10–20 min of normal sketching) alongside small discrete and frame
 * rings. Hot `pointerrawupdate`/`pointermove` handlers allocate no JS objects and trigger no Solid signals; everything
 * is materialized into a standard `InputRecording` v1 + diagnostics bundle only when `snapshot()` is called.
 *
 * When `enabled` is false, attaches no listeners and allocates no typed rings. Must be created within a Solid owner.
 */
export function createFlightRecorder(options: {
  /** Whether always-on flight recording is active (typically `paintDebugEnabled`). */
  enabled: boolean;
  /** Editor state observed for discrete state-change entries. */
  observe: () => Record<string, unknown>;
  /** Extra diagnostic state read only at `snapshot()` time (active brush, trace, shell info). */
  inspect?: () => Record<string, unknown>;
  /** Pointer ring capacity in slots; defaults to 16,384. */
  pointerCapacity?: number;
  /** Discrete event ring capacity; defaults to 2,048. */
  discreteCapacity?: number;
  /** Frame timing ring capacity; defaults to 1,024. */
  frameCapacity?: number;
}) {
  if (!options.enabled) {
    return {
      enabled: false,
      command(_sent: unknown) {},
      recordFrame(_frame: FrameEvent) {},
      snapshot(note = ''): FlightSnapshot {
        const now = performance.now();
        return {
          recording: {
            version: recordingVersion,
            id: flightId(new Date()),
            startedAt: new Date().toISOString(),
            duration: 0,
            note,
            build: paintBuild,
            environment: readEnvironment(),
            initial: {},
            files: {},
            events: []
          },
          flight: {
            version: 1,
            capturedAt: new Date().toISOString(),
            clockAnchor: { perfNow: now, timeOrigin: performance.timeOrigin, wallMs: Date.now() },
            pointerSummary: { totalSamples: 0, rawSamples: 0, moveSamples: 0, avgDeliveryLagMs: 0, maxDeliveryLagMs: 0 },
            frames: [],
            state: {}
          }
        };
      }
    };
  }

  const pointerRing = createPointerRing(options.pointerCapacity ?? defaultPointerCapacity);
  const discreteRing = ring<TimedDiscrete>(options.discreteCapacity ?? defaultDiscreteCapacity);
  const frameRing = createFrameRing(options.frameCapacity ?? defaultFrameCapacity);

  /** Running scalar rollup for consecutive `samples` commands so the hot path allocates nothing. */
  let samplesBatches = 0;
  let samplesCount = 0;
  let samplesPredicted = 0;
  let samplesFirstTime = 0;
  let samplesLastTime = 0;

  let lastState: Record<string, unknown> = untrack(options.observe);

  createEventListener(
    window,
    [...recordedPointerTypes],
    (event) => {
      if (outsideRecorder(event)) {
        pointerRing.push(event as PointerEvent, performance.now());
      }
    },
    { capture: true, passive: true }
  );

  createEventListener(
    window,
    ['keydown', 'keyup'],
    (event) => {
      if (outsideRecorder(event)) {
        flushSamples();
        const ts = event.timeStamp;
        discreteRing.push({ ts, event: readKey(event as KeyboardEvent, () => ts) });
      }
    },
    { capture: true, passive: true }
  );

  createEventListener(
    window,
    'wheel',
    (event) => {
      if (outsideRecorder(event)) {
        flushSamples();
        const ts = event.timeStamp;
        discreteRing.push({ ts, event: readWheel(event, () => ts) });
      }
    },
    { capture: true, passive: true }
  );

  createEventListener(window, ['blur', 'focus'], (event) => {
    if (event.target === window) {
      flushSamples();
      const ts = event.timeStamp;
      discreteRing.push({ ts, event: { time: ts, kind: 'focus', type: event.type as 'blur' | 'focus' } });
    }
  });

  createEventListener(window, 'resize', (event) => {
    flushSamples();
    const ts = event.timeStamp;
    const { viewport, devicePixelRatio } = readEnvironment();
    discreteRing.push({ ts, event: { time: ts, kind: 'viewport', ...viewport, devicePixelRatio } });
  });

  createEventListener(document, 'visibilitychange', (event) => {
    flushSamples();
    const ts = event.timeStamp;
    discreteRing.push({ ts, event: { time: ts, kind: 'visibility', state: document.visibilityState } });
  });

  createEffect(options.observe, (next) => {
    const changes: Record<string, unknown> = {};
    let changed = false;
    for (const key of Object.keys(next)) {
      if (!shallowEqual(next[key], lastState[key])) {
        changes[key] = next[key];
        changed = true;
      }
    }

    if (changed) {
      lastState = next;
      const ts = performance.now();
      discreteRing.push({ ts, event: { time: ts, kind: 'state', changes } });
    }
  });

  return {
    enabled: true,
    /** Records an editor command without allocating on hot `samples` packets. */
    command(sent: unknown) {
      const now = performance.now();
      if (isSamplesCommand(sent)) {
        if (samplesBatches === 0) {
          samplesFirstTime = now;
        }
        samplesBatches++;
        samplesCount += sent.samples.length;
        samplesPredicted += sent.predicted?.length ?? 0;
        samplesLastTime = now;
        return;
      }

      flushSamples();
      discreteRing.push({ ts: now, event: { time: now, kind: 'command', command: abbreviate(sent) } });
    },
    /** Records one engine frame timing sample into the fixed typed ring with zero allocations. */
    recordFrame(frame: FrameEvent) {
      frameRing.push(performance.now(), frame);
    },
    /** Materializes the current rings into an `InputRecording` v1 + flight diagnostics bundle. */
    snapshot(note = ''): FlightSnapshot {
      flushSamples();
      const now = performance.now();
      const wallMs = Date.now();
      const { entries: pointerEntries, summary: pointerSummary } = pointerRing.materialize();
      const discreteEntries = discreteRing.items();
      const merged = mergeSorted(pointerEntries, discreteEntries);

      const origin = merged.length > 0 ? merged[0]!.ts : now;
      const toRelative = (ts: number) => Math.round((ts - origin) * 100) / 100;
      const events: RecordedEvent[] = merged.map((item) => rebaseEvent(item.event, origin, toRelative));
      const duration = events.length > 0 ? Math.max(0, toRelative(now), events.at(-1)!.time) : 0;
      const startedAt = new Date(wallMs - Math.max(0, now - origin)).toISOString();
      const currentState = untrack(options.observe);

      return {
        recording: {
          version: recordingVersion,
          id: flightId(new Date(wallMs)),
          startedAt,
          duration,
          note: note.trim(),
          build: paintBuild,
          environment: readEnvironment(),
          initial: currentState,
          files: {},
          events
        },
        flight: {
          version: 1,
          capturedAt: new Date(wallMs).toISOString(),
          clockAnchor: { perfNow: now, timeOrigin: performance.timeOrigin, wallMs },
          pointerSummary,
          frames: frameRing.materialize(),
          state: currentState,
          ...(options.inspect ? { extra: untrack(options.inspect) } : {})
        }
      };
    }
  };

  function flushSamples() {
    if (samplesBatches === 0) {
      return;
    }

    discreteRing.push({
      ts: samplesLastTime,
      event: {
        time: samplesLastTime,
        kind: 'command',
        command: {
          type: 'samples',
          batches: samplesBatches,
          samples: samplesCount,
          predicted: samplesPredicted,
          spanMs: Math.round((samplesLastTime - samplesFirstTime) * 100) / 100
        }
      }
    });
    samplesBatches = 0;
    samplesCount = 0;
    samplesPredicted = 0;
  }
}

/** Always-on flight recorder handle; see {@link createFlightRecorder}. */
export type FlightRecorder = ReturnType<typeof createFlightRecorder>;

type TimedEvent = { ts: number; event: RecordedEvent };
type TimedDiscrete = TimedEvent;

const pointerTypeNames = ['pen', 'touch', 'mouse', 'other'] as const;
const pointerTypeToIndex: Record<string, number> = { pen: 0, touch: 1, mouse: 2 };
const eventTypeToIndex: Record<string, number> = Object.fromEntries(
  recordedPointerTypes.map((name, index) => [name, index])
);

const FLAG_IS_PRIMARY = 1 << 0;
const FLAG_IS_COALESCED = 1 << 1;
const FLAG_ALT = 1 << 2;
const FLAG_CTRL = 1 << 3;
const FLAG_META = 1 << 4;
const FLAG_SHIFT = 1 << 5;
const FLAG_IS_TRUSTED = 1 << 6;

/**
 * Fixed-capacity Structure-of-Arrays ring for pointer events. Pushing writes only primitive numbers into pre-allocated
 * TypedArrays (zero object allocation on `pointermove` and `pointerrawupdate`).
 */
function createPointerRing(capacity: number) {
  const timeStamp = new Float64Array(capacity);
  const dispatchNow = new Float64Array(capacity);
  const clientX = new Float32Array(capacity);
  const clientY = new Float32Array(capacity);
  const pressure = new Float32Array(capacity);
  const tangentialPressure = new Float32Array(capacity);
  const tiltX = new Float32Array(capacity);
  const tiltY = new Float32Array(capacity);
  const twist = new Float32Array(capacity);
  const altitudeAngle = new Float32Array(capacity);
  const azimuthAngle = new Float32Array(capacity);
  const width = new Float32Array(capacity);
  const height = new Float32Array(capacity);
  const pointerId = new Int32Array(capacity);
  const eventType = new Uint8Array(capacity);
  const pointerType = new Uint8Array(capacity);
  const button = new Int8Array(capacity);
  const buttons = new Uint16Array(capacity);
  const flags = new Uint8Array(capacity);
  const targetId = new Int32Array(capacity);
  const targetTable: string[] = [];
  const targetIds = new Map<string, number>();

  let head = 0;
  let size = 0;

  function internTarget(target: EventTarget | null) {
    const label = describeTarget(target);
    let id = targetIds.get(label);
    if (id === undefined) {
      if (targetTable.length >= maxInternedTargets) {
        return -1;
      }
      id = targetTable.length;
      targetTable.push(label);
      targetIds.set(label, id);
    }
    return id;
  }

  function writeSlot(
    sample: PointerEvent,
    now: number,
    typeIdx: number,
    pTypeIdx: number,
    bitFlags: number,
    targetIdx: number
  ) {
    const slot = (head + size) % capacity;
    if (size === capacity) {
      head = (head + 1) % capacity;
    } else {
      size++;
    }

    timeStamp[slot] = sample.timeStamp;
    dispatchNow[slot] = now;
    clientX[slot] = sample.clientX;
    clientY[slot] = sample.clientY;
    pressure[slot] = sample.pressure;
    tangentialPressure[slot] = sample.tangentialPressure;
    tiltX[slot] = sample.tiltX;
    tiltY[slot] = sample.tiltY;
    twist[slot] = sample.twist;
    altitudeAngle[slot] = sample.altitudeAngle ?? 0;
    azimuthAngle[slot] = sample.azimuthAngle ?? 0;
    width[slot] = sample.width;
    height[slot] = sample.height;
    pointerId[slot] = sample.pointerId;
    eventType[slot] = typeIdx;
    pointerType[slot] = pTypeIdx;
    button[slot] = sample.button;
    buttons[slot] = sample.buttons;
    flags[slot] = bitFlags;
    targetId[slot] = targetIdx;
  }

  return {
    push(event: PointerEvent, now: number) {
      const typeIdx = eventTypeToIndex[event.type];
      if (typeIdx === undefined) {
        return;
      }

      const pTypeIdx = pointerTypeToIndex[event.pointerType] ?? 3;
      const baseFlags =
        (event.isPrimary ? FLAG_IS_PRIMARY : 0) |
        (event.altKey ? FLAG_ALT : 0) |
        (event.ctrlKey ? FLAG_CTRL : 0) |
        (event.metaKey ? FLAG_META : 0) |
        (event.shiftKey ? FLAG_SHIFT : 0) |
        (event.isTrusted ? FLAG_IS_TRUSTED : 0);

      const isMove = event.type === 'pointermove' || event.type === 'pointerrawupdate';
      const targetIdx = isMove ? -1 : internTarget(event.target);

      writeSlot(event, now, typeIdx, pTypeIdx, baseFlags, targetIdx);

      if (isMove) {
        const coalesced = event.getCoalescedEvents?.();
        if (coalesced && coalesced.length > 1) {
          const coalescedFlags = baseFlags | FLAG_IS_COALESCED;
          for (let i = 0; i < coalesced.length; i++) {
            writeSlot(coalesced[i]!, now, typeIdx, pTypeIdx, coalescedFlags, -1);
          }
        }
      }
    },
    materialize(): { entries: TimedEvent[]; summary: FlightPointerSummary } {
      const entries: TimedEvent[] = [];
      let rawSamples = 0;
      let moveSamples = 0;
      let lagSum = 0;
      let lagCount = 0;
      let maxLag = 0;

      for (let i = 0; i < size; i++) {
        const slot = (head + i) % capacity;
        const f = flags[slot]!;
        if ((f & FLAG_IS_COALESCED) !== 0) {
          // Attach coalesced child to its immediately preceding parent move/rawupdate if present.
          const parent = entries.at(-1)?.event;
          if (parent && parent.kind === 'pointer') {
            parent.coalesced ??= [];
            parent.coalesced.push({
              time: timeStamp[slot]!,
              clientX: clientX[slot]!,
              clientY: clientY[slot]!,
              buttons: buttons[slot]!,
              pressure: pressure[slot]!,
              tangentialPressure: tangentialPressure[slot]!,
              tiltX: tiltX[slot]!,
              tiltY: tiltY[slot]!,
              twist: twist[slot]!,
              altitudeAngle: altitudeAngle[slot]!,
              azimuthAngle: azimuthAngle[slot]!,
              width: width[slot]!,
              height: height[slot]!
            });
          }
          continue;
        }

        const type = recordedPointerTypes[eventType[slot]!]!;
        if (type === 'pointerrawupdate') {
          rawSamples++;
        } else if (type === 'pointermove') {
          moveSamples++;
        }

        const lag = dispatchNow[slot]! - timeStamp[slot]!;
        if (Number.isFinite(lag) && lag >= 0 && lag < 5000) {
          lagSum += lag;
          lagCount++;
          if (lag > maxLag) {
            maxLag = lag;
          }
        }

        const recorded: RecordedPointer = {
          time: timeStamp[slot]!,
          kind: 'pointer',
          type,
          pointerId: pointerId[slot]!,
          pointerType: pointerTypeNames[pointerType[slot]!] ?? 'other',
          isPrimary: (f & FLAG_IS_PRIMARY) !== 0,
          button: button[slot]!,
          clientX: clientX[slot]!,
          clientY: clientY[slot]!,
          buttons: buttons[slot]!,
          pressure: pressure[slot]!,
          tangentialPressure: tangentialPressure[slot]!,
          tiltX: tiltX[slot]!,
          tiltY: tiltY[slot]!,
          twist: twist[slot]!,
          altitudeAngle: altitudeAngle[slot]!,
          azimuthAngle: azimuthAngle[slot]!,
          width: width[slot]!,
          height: height[slot]!,
          ...(f & FLAG_ALT ? { altKey: true as const } : {}),
          ...(f & FLAG_CTRL ? { ctrlKey: true as const } : {}),
          ...(f & FLAG_META ? { metaKey: true as const } : {}),
          ...(f & FLAG_SHIFT ? { shiftKey: true as const } : {}),
          ...(targetId[slot]! >= 0 ? { target: targetTable[targetId[slot]!] } : {})
        };
        entries.push({ ts: timeStamp[slot]!, event: recorded });
      }

      return {
        entries,
        summary: {
          totalSamples: entries.length,
          rawSamples,
          moveSamples,
          avgDeliveryLagMs: lagCount > 0 ? Math.round((lagSum / lagCount) * 100) / 100 : 0,
          maxDeliveryLagMs: Math.round(maxLag * 100) / 100
        }
      };
    }
  };
}

/** Fixed-capacity TypedArray ring for worker frame timings (zero allocation, zero reactivity). */
function createFrameRing(capacity: number) {
  const arrivalMs = new Float64Array(capacity);
  const renderMs = new Float32Array(capacity);
  const queueWaitMs = new Float32Array(capacity);
  const oldestInputAgeMs = new Float32Array(capacity);
  const processedInputAgeMs = new Float32Array(capacity);
  let head = 0;
  let size = 0;

  return {
    push(now: number, frame: FrameEvent) {
      const slot = (head + size) % capacity;
      if (size === capacity) {
        head = (head + 1) % capacity;
      } else {
        size++;
      }

      arrivalMs[slot] = now;
      renderMs[slot] = frame.renderMs;
      queueWaitMs[slot] = frame.queueWaitMs ?? -1;
      oldestInputAgeMs[slot] = frame.oldestInputTime === undefined ? -1 : Math.max(0, now - frame.oldestInputTime);
      processedInputAgeMs[slot] =
        frame.processedInputTime === undefined ? -1 : Math.max(0, now - frame.processedInputTime);
    },
    materialize(): FlightFrameSample[] {
      const out: FlightFrameSample[] = [];
      for (let i = 0; i < size; i++) {
        const slot = (head + i) % capacity;
        out.push({
          arrivalMs: Math.round(arrivalMs[slot]! * 100) / 100,
          renderMs: Math.round(renderMs[slot]! * 100) / 100,
          queueWaitMs: queueWaitMs[slot]! >= 0 ? Math.round(queueWaitMs[slot]! * 100) / 100 : -1,
          oldestInputAgeMs: oldestInputAgeMs[slot]! >= 0 ? Math.round(oldestInputAgeMs[slot]! * 100) / 100 : -1,
          processedInputAgeMs:
            processedInputAgeMs[slot]! >= 0 ? Math.round(processedInputAgeMs[slot]! * 100) / 100 : -1
        });
      }
      return out;
    }
  };
}

function mergeSorted(a: readonly TimedEvent[], b: readonly TimedEvent[]): TimedEvent[] {
  const out: TimedEvent[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i]!.ts <= b[j]!.ts) {
      out.push(a[i++]!);
    } else {
      out.push(b[j++]!);
    }
  }
  while (i < a.length) {
    out.push(a[i++]!);
  }
  while (j < b.length) {
    out.push(b[j++]!);
  }
  return out;
}

function rebaseEvent(event: RecordedEvent, _origin: number, toRelative: (ts: number) => number): RecordedEvent {
  if (event.kind === 'pointer' && event.coalesced) {
    return {
      ...event,
      time: toRelative(event.time),
      coalesced: event.coalesced.map((sample) => ({ ...sample, time: toRelative(sample.time) }))
    };
  }

  return { ...event, time: toRelative(event.time) };
}

/** Shallow structural equality for flat observed state values without `JSON.stringify` allocations. */
function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }

  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false;
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }

  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]!;
    if (!Object.is(recA[key], recB[key])) {
      return false;
    }
  }

  return true;
}

function isSamplesCommand(
  value: unknown
): value is { type: 'samples'; samples: readonly unknown[]; predicted?: readonly unknown[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'samples' &&
    Array.isArray((value as { samples?: unknown }).samples)
  );
}

function outsideRecorder(event: Event) {
  return !(event.target instanceof Element && event.target.closest('[data-input-recorder]'));
}

function flightId(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}_flight`
  );
}

const defaultPointerCapacity = 16_384;
const defaultDiscreteCapacity = 2_048;
const defaultFrameCapacity = 1_024;
const maxInternedTargets = 512;
