import type { DebugProbe, DebugProbeReply } from '../../debugProtocol';
import { createIntentCapture, isIntentProbe } from '../../intentLog/capture';
import type { replayPaintIntents } from '../../intentLog/replay';
import type { Command, RuntimeClock } from '../context';
import { snapshot } from '../drawingState';
import type { MiddlewareHost, PaintRuntimeMiddleware, RuntimeInput } from '../middleware';
import { requireStore } from '../runtimeState';
import type { StrokeHooks } from '../strokeService';
import type { createDebugService } from './probes';

/** Records one live connection and runs replay probes on a separate runtime. */
export function createCaptureMiddleware(clock: RuntimeClock, runReplay: typeof replayPaintIntents, wire: boolean) {
  let host: MiddlewareHost;
  let debug: ReturnType<typeof createDebugService>;
  let capture: ReturnType<typeof createIntentCapture> | undefined;
  let stopped: typeof capture;
  let boundary: { generation: number; seq: number; deferred: (() => void)[] } | undefined;
  let dispatchSeq = 0;
  let nextIdle = 0;
  let closing = false;
  const replays = new Set<AbortController>();
  const tracked = trackBrushResources(() => debug.enabled);
  const stroke: StrokeHooks = {
    idle: {
      setTimeout(run, delay) {
        const recording = capture;
        if (!recording) {
          return clock.setTimeout(run, delay);
        }

        const timer = ++nextIdle;
        return clock.setTimeout(() => {
          if (capture === recording) {
            recording.idleTimer(timer);
          }
          run();
        }, delay);
      },
      clearTimeout: clock.clearTimeout,
      elapsed(value) {
        capture?.idleElapsed(value);
        return value;
      }
    },
    onPlan(plan) {
      capture?.stroke(dispatchSeq, plan);
    },
    drawProgress(draw) {
      capture?.progress(draw);
      return draw;
    }
  };

  return {
    admit,
    dispatch,
    stroke,
    connect(runtime: MiddlewareHost, probes: ReturnType<typeof createDebugService>) {
      host = runtime;
      debug = probes;
    },
    allocateId() {
      const id = crypto.randomUUID();
      capture?.allocateId(id);
      return id;
    },
    wrapResources: tracked.wrap,
    stop,
    dispose() {
      stop();
      capture = stopped = undefined;
      boundary = undefined;
    },
    probe
  };

  function admit(input: RuntimeInput, next: () => void) {
    const { command, seq, generation } = input;
    if (command.type === 'dispose') {
      stop();
    }
    if (boundary) {
      boundary.deferred.push(() => admit(input, next));
      return;
    }

    if (debug.enabled && command.type === 'debug-probe' && isIntentProbe(command.probe.kind)) {
      if (command.probe.kind === 'replay-intents') {
        // This runtime can keep saving and painting while another runtime owns the replay device and store.
        void debug.probe(command);
        return;
      }

      // The baseline and stop watermark also fence controls that usually bypass the queue.
      boundary = { generation, seq, deferred: [] };
    }

    capture?.admit(seq, command);
    next();
  }

  function dispatch(input: RuntimeInput, next: Parameters<NonNullable<PaintRuntimeMiddleware['dispatch']>>[1]) {
    dispatchSeq = input.seq;
    if (boundary?.seq === input.seq && input.command.type === 'debug-probe') {
      return finishBoundary(input.command, boundary);
    }

    const recording = capture;
    if (recording && input.command.type !== 'init' && input.command.type !== 'dispose') {
      return recordDispatch(recording);
    }
    return next();

    async function recordDispatch(recording: NonNullable<typeof capture>) {
      recording.dispatch(input.seq);
      try {
        const pending = next();
        if (pending) {
          await pending;
        }
      } finally {
        recording.complete(input.seq);
      }
    }
  }

  async function finishBoundary(command: Command<'debug-probe'>, fence: NonNullable<typeof boundary>) {
    try {
      await debug.probe(command);
    } finally {
      boundary = undefined;
      for (const resume of fence.deferred) {
        resume();
      }
    }
  }

  async function probe(probe: Extract<DebugProbe, { kind: `${string}-intents` }>): Promise<DebugProbeReply> {
    const { view, frame, document, modules, transactions, selection, stroke } = host;
    switch (probe.kind) {
      case 'start-intents': {
        if (!wire || !frame.renderer || frame.lost) {
          throw new Error('Paint intent capture needs a ready v1 debug connection.');
        }
        if (capture) {
          throw new Error('Paint intent recording is already active.');
        }
        if (!boundary) {
          throw new Error('Paint intent capture requires a queued baseline.');
        }
        ensureBoundary();
        const recording = createIntentCapture(clock, {
          generation: boundary.generation, seq: boundary.seq, lastOpId: transactions.lastOpId
        }, probe.seed);
        await recording.seal({
          snapshot: snapshot(host), read: requireStore(host).read,
          view: { camera: view.camera, size: view.size, dpr: view.dpr },
          history: probe.history ? document.history() : undefined,
          tools: await frame.renderer.snapshotTools(),
          controls: {
            viewport: { pixelView: view.pixelView, maskOverlay: view.maskOverlay, maskPaint: view.maskPaint },
            selection: {
              selection: selection.selection, clipboard: selection.clipboard,
              selectionPreview: selection.selectionPreview, selectionAnimate: selection.selectionAnimate
            },
            stroke: { liveTail: stroke.liveTail, adaptiveQuality: stroke.adaptiveQuality, resources: tracked.snapshot() }
          },
          revisions: { document: document.revision, layer: document.layerRevision },
          deviceLimits: frame.renderer.deviceLimits
        });
        // The tape cannot draw a stroke again that it does not hold.
        stroke.latest = undefined;
        nextIdle = 0;
        stopped = undefined;
        capture = recording;
        return { kind: probe.kind };
      }
      case 'stop-intents':
        stopCapture();
        return { kind: probe.kind };
      case 'export-intents':
        return { kind: probe.kind, tape: await stopCapture().exportTape() };
      case 'replay-intents': {
        if (closing) {
          throw new Error('The drawing engine is closing.');
        }
        const canvas = view.canvas && 'ownerDocument' in view.canvas
          ? view.canvas.ownerDocument.createElement('canvas')
          : new OffscreenCanvas(1, 1);
        const replay = new AbortController();
        replays.add(replay);
        try {
          return { kind: probe.kind, replay: await runReplay(probe.tape, modules, canvas, { ...probe, signal: replay.signal }) };
        } finally {
          replays.delete(replay);
        }
      }
    }

    function ensureBoundary() {
      if (transactions.active || selection.editingSelection) {
        throw new Error('Finish the current stroke or edit before changing Paint intent recording.');
      }
    }

    function stopCapture() {
      if (capture) {
        ensureBoundary();
        capture.stop();
        stopped = capture;
        capture = undefined;
      }
      if (!stopped) {
        throw new Error('Start a Paint intent recording before exporting it.');
      }
      return stopped;
    }
  }

  function stop() {
    closing = true;
    for (const replay of replays) {
      replay.abort(new Error('Paint intent replay cancelled because the drawing engine is closing.'));
    }
    replays.clear();
  }
}

/** Mirrors the order of cache touches so the baseline restores the same eviction order. */
function trackBrushResources(enabled: () => boolean) {
  type Cache = Parameters<NonNullable<PaintRuntimeMiddleware['wrapResources']>>[0];
  let cache: Cache;
  const order = new Set<string>();
  return {
    wrap(resources: Cache): Cache {
      cache = resources;
      return {
        ...resources,
        put(resource) {
          const evicted = resources.put(resource);
          if (enabled()) {
            for (const id of evicted) {
              order.delete(id);
            }
            order.add(resource.id);
          }
          return evicted;
        },
        delete(id) {
          resources.delete(id);
          order.delete(id);
        },
        open() {
          const scope = resources.open();
          if (!enabled()) {
            return scope;
          }
          return {
            release: scope.release,
            get(id) {
              const resource = scope.get(id);
              order.delete(id);
              order.add(id);
              return resource;
            }
          };
        }
      };
    },
    snapshot() {
      const scope = cache.open();
      try {
        return Array.from(order, scope.get);
      } finally {
        scope.release();
      }
    }
  };
}
