import type { RenderGraphSnapshot } from '../../gpu/renderGraph';
import type { replayPaintIntents } from '../../intentLog/replay';
import type { EditReceipt } from '../../protocol';
import type { RuntimeClock } from '../context';
import type { PaintRuntimeMiddleware, RuntimeMiddlewareHost } from '../middleware';
import type { EditTransaction } from '../transactions';
import { createCaptureMiddleware } from './captureIntents';
import { createDebugService } from './probes';
import { createReceiptHashes } from './receiptHashes';
import { createReplayMiddleware, type IntentReplayHooks } from './replayIntents';

/** Installs probes, capture or replay, and receipt enrichment for one diagnostic connection. */
export function createDiagnosticMiddleware(
  { clock, wire, replay, runReplay }: {
    clock: RuntimeClock;
    wire: boolean;
    replay?: IntentReplayHooks;
    runReplay?: typeof replayPaintIntents;
  }
): PaintRuntimeMiddleware {
  let host: RuntimeMiddlewareHost;
  let probes: ReturnType<typeof createDebugService>;
  let hashes: ReturnType<typeof createReceiptHashes> | undefined;
  let renderGraphArmed = false;
  let renderGraph: RenderGraphSnapshot | undefined;
  let telemetrySequence = 0;
  const pendingWrites = new Set<Promise<void>>();
  const strokeReceipts = new WeakMap<EditTransaction, NonNullable<EditReceipt['stroke']>>();
  const legacy = replay?.engineVersion === 1;
  const recording = !replay && runReplay ? createCaptureMiddleware(clock, runReplay, wire) : undefined;
  const playback = replay && createReplayMiddleware(replay);
  const intents = playback ?? recording;

  return {
    connect(runtime) {
      host = runtime;
      const { context, viewport, storage, shownLayers, observersIdle, stroke, selection } = host;
      if (!replay || legacy) {
        hashes = createReceiptHashes(context.document, () => storage.store, context.lifetime, clock, legacy ? 1 : 2);
      }
      probes = createDebugService(context, {
        viewport, storage, shownLayers, isDrawing: () => stroke.drawing, isEditingSelection: () => selection.editing,
        observersIdle, writes: { idle: () => Promise.all(pendingWrites), track: trackWrite },
        replaySignal: replay?.signal, legacyHash: legacy, intents: recording?.probe
      });
      recording?.connect(host, probes);
      playback?.connect(host);
    },
    admit(input, next) {
      if (input.command.type === 'init') {
        const enabled = input.command.debugBridge === true;
        probes.enable(enabled);
        hashes?.enable(enabled);
      }
      if (recording) {
        return recording.admit(input, next);
      }
      next();
    },
    dispatch(input, next) {
      if (intents) {
        return intents.dispatch(input, run);
      }
      return run();

      function run(policy?: Parameters<typeof next>[0]) {
        const { command } = input;
        switch (command.type) {
          case 'debug-probe': return probes.probe(command);
          case 'receipts': return hashes?.enable(command.hash);
          default: return next(policy);
        }
      }
    },
    publish(event) {
      if (event.type === 'telemetry' && probes.enabled) {
        return {
          ...event,
          debugPendingSaves: host.storage.pendingSaves,
          debugRevision: host.context.document.revision,
          debugSequence: ++telemetrySequence,
          ...(renderGraph && { renderGraph })
        };
      }
      return event;
    },
    traceIngress: () => wire && probes.enabled,
    detailedMilestones: () => probes.enabled && !replay,
    stop: recording?.stop,
    beforeClose: !replay || legacy ? () => host.context.transactions.whenReceiptsReady() : undefined,
    dispose() {
      recording?.dispose();
      hashes?.cancel();
    },
    allocateId: intents?.allocateId,
    wrapResources: recording?.wrapResources,
    initialState: playback?.initialState,
    queueView: playback?.queueView,
    interruptOnFeature: playback?.interruptOnFeature,
    stroke: {
      ...intents?.stroke,
      onPlan(plan, transaction) {
        const { engineId, solverId, resourceId } = plan;
        if (probes.enabled && solverId !== null) {
          strokeReceipts.set(transaction, { engineId, solverId, ...(resourceId === undefined ? {} : { resourceId }) });
        }
        return intents?.stroke.onPlan?.(plan, transaction);
      }
    },
    viewport: {
      captureFrames: () => probes.enabled,
      onGpuFault: () => probes.notifyGpuFault(),
      onTelemetryControl(command) {
        const armed = probes.enabled && (command.renderGraph ?? renderGraphArmed);
        const changed = renderGraphArmed !== armed;
        renderGraphArmed = armed;
        return changed;
      },
      configureGraph() {
        renderGraph = undefined;
        if (renderGraphArmed) {
          return (snapshot) => { renderGraph = snapshot; };
        }
      }
    },
    onWriteStarted: trackWrite,
    prepareReceipt(receipt, transaction) {
      const stroke = strokeReceipts.get(transaction);
      strokeReceipts.delete(transaction);
      const annotated = stroke ? { ...receipt, stroke } : receipt;
      // Pin at settlement. Publish once enrichment finishes, even when another operation finishes first.
      let hash: ReturnType<NonNullable<typeof hashes>['capture']>;
      try {
        hash = hashes?.capture();
      } catch {
        return annotated;
      }
      return hash ? Promise.resolve().then(hash).then(
        (documentHash) => ({ ...annotated, documentHash }),
        () => annotated
      ) : annotated;
    },
    pinnedTiles: () => hashes?.tiles() ?? []
  };

  function trackWrite(pending: Promise<void>) {
    if (probes.enabled) {
      pendingWrites.add(pending);
      const done = () => pendingWrites.delete(pending);
      void pending.then(done, done);
    }
  }
}
