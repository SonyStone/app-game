import type { ViewSize } from '@app-game/paint-core/camera';
import { makeFrameCostHistory } from '@app-game/solid-gpu/performance/makeFrameCostHistory';
import { describeMonitor } from '@app-game/solid-gpu/performance/makePerformanceReports';
import { makeTimer } from '@solid-primitives/timer';
import { createEffect, createSignal, untrack, type Accessor } from 'solid-js';
import type { FrameEvent } from '../engine';
import { paintPerformance } from './paintPerformance';

/**
 * Records the drawing engine's frame timing while `enabled` and reports it through `window.paintPerformance` and the
 * dev server's `/__performance` endpoint. Each frame's cost is the engine's CPU submission time (`renderMs`) plus its
 * wait for submitted GPU work (`queueWaitMs`), both measured by the engine on its own thread. The frame's start and
 * the interval between frames are measured on the main thread when the event arrives, so intervals include message
 * delivery. Frames starting within `continuityMs` of the previous one count as back to back for the frame rate.
 *
 * Disabling forgets recorded frames and removes the monitor from reports. Must be created within a Solid owner.
 */
export function createPerformanceMonitor(options: {
  /** Whether frames are recorded and reported; other diagnostics may also request frames. */
  enabled: Accessor<boolean>;
  /** Names this monitor in reports, such as the execution mode. Read when a report is requested. */
  label: Accessor<string>;
  /** Drawing stage size in CSS pixels, reported with the device pixel ratio. */
  size: Accessor<ViewSize>;
}) {
  const history = makePaintFrameHistory(reportCapacity);
  /** Notifies `samples` readers; the history mutates its array in place. */
  const [changed, notifyChanged] = createSignal<void>(undefined, { equals: false });
  const [idle, setIdle] = createSignal(true);
  let clearSettle: (() => void) | undefined;

  createEffect(options.enabled, (enabled) => {
    if (!enabled) {
      return;
    }

    const unregister = paintPerformance.register({
      label: options.label,
      samples: () => history.samples,
      idle,
      canvas: () => canvasSize(options.size()),
      reset
    });

    return () => {
      unregister();
      reset();
    };
  });

  return {
    /** Recorded frames, oldest first; reading it tracks new frames and resets. */
    samples: () => {
      changed();
      return history.samples;
    },
    /** No frame has arrived for `settleMs`, so no frame rate applies. */
    idle,
    record,
    reset
  };

  /** Records an engine frame event; ignored while disabled, such as a late event after disabling. */
  function record(frame: Parameters<typeof history.record>[0]) {
    if (!untrack(options.enabled)) {
      return;
    }

    history.record(frame);
    setIdle(false);
    notifyChanged();
    clearSettle?.();
    clearSettle = makeTimer(() => setIdle(true), settleMs, setTimeout);
  }

  /** Forgets recorded frames. */
  function reset() {
    clearSettle?.();
    clearSettle = undefined;
    history.reset();
    setIdle(true);
    notifyChanged();
  }
}

/** Collect one timed contact without resetting the live panel or discarding its earliest frames at high pen rates. */
export function makeStrokeMonitor(label: string, size: ViewSize) {
  const history = makePaintFrameHistory(Infinity);
  return {
    record: history.record,
    report: () => describeMonitor({
      label: () => label,
      samples: () => history.samples,
      idle: () => performance.now() - history.lastArrival() >= settleMs,
      canvas: () => canvasSize(size),
      reset: history.reset
    }, false)
  };
}

function canvasSize({ width, height }: ViewSize) {
  const dpr = devicePixelRatio;
  return { width: Math.round(width * dpr), height: Math.round(height * dpr), dpr };
}

function makePaintFrameHistory(capacity: number) {
  const history = makeFrameCostHistory(capacity);
  let pendingInput: number | undefined;
  let lastArrival = -Infinity;

  return {
    samples: history.samples,
    lastArrival: () => lastArrival,
    record,
    reset() {
      pendingInput = undefined;
      lastArrival = -Infinity;
      history.reset();
    }
  };

  function record(frame: Pick<FrameEvent, 'renderMs' | 'queueWaitMs' | 'oldestInputTime' | 'processedInputTime'>) {
    const arrival = performance.now();
    lastArrival = arrival;
    const timestamp = arrival - frame.renderMs - frame.queueWaitMs;
    const gap = timestamp - (history.samples.at(-1)?.timestamp ?? -Infinity);
    const sample = history.record({ timestamp, delta: gap > 0 && gap <= continuityMs ? gap : 0 }, frame.renderMs);

    if (frame.oldestInputTime !== undefined && frame.oldestInputTime <= arrival) {
      pendingInput ??= frame.oldestInputTime;
      sample.oldestInputAgeMs = arrival - frame.oldestInputTime;
    }

    // A progress frame can arrive halfway through a sample packet. Wait for its processed timestamp
    // to catch up, then ignore redraws carrying the same timestamp without fresh input.
    const processed = frame.processedInputTime;
    if (pendingInput !== undefined && processed !== undefined && processed >= pendingInput && processed <= arrival) {
      sample.processedInputAgeMs = arrival - processed;
      pendingInput = frame.oldestInputTime !== undefined && frame.oldestInputTime > processed ? frame.oldestInputTime : undefined;
    }

    sample.gpuMs = frame.queueWaitMs;
  }
}

/** Frames kept for reports, about 30 seconds of continuous drawing at 120 Hz. The panel shows the latest few. */
const reportCapacity = 3600;

/** Milliseconds without a frame after which the monitor reports idle. */
const settleMs = 150;

/** Longest gap between frame starts that still counts as back-to-back drawing, in milliseconds. */
const continuityMs = 100;
