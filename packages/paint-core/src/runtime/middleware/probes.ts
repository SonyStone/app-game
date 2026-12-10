import { attempt, unwrapResult } from '../../asyncResult';
import { checkPixelRect, debugLayerPixels, debugLayerTileHashes, pixelReadout } from '../../debugDocument';
import type { DebugProbe, DebugProbePhase, DebugProbeReply } from '../../debugProtocol';
import type { Layer } from '../../document';
import { waitForIntentWork } from '../../intentLog/clock';
import { checkPixelPoint, deviceHalfRounding, inspectPixel } from '../../pixelProvenance';
import { documentHash } from '../../tileHash';
import type { Command, RuntimeClock, RuntimeContext } from '../context';
import type { createStorageService } from '../storageService';
import type { createViewportService } from '../viewportService';

type DebugDependencies = {
  storage: Pick<ReturnType<typeof createStorageService>,
    'store' | 'pendingSaves' | 'saved' | 'hasPendingView' | 'flushView' | 'invalidateCheckpoint' | 'clearScheduledSave' | 'save'>;
  viewport: Pick<ReturnType<typeof createViewportService>,
    'renderer' | 'lost' | 'camera' | 'size' | 'dpr' | 'canvas' | 'primaryAttached' | 'frameFence' | 'status'>;
  shownLayers: () => Layer[];
  isDrawing: () => boolean;
  isEditingSelection: () => boolean;
  observersIdle: () => Promise<unknown>;
  /** Tracks writes after their initiating command returns, including a timed-out settle. */
  writes: { idle: () => Promise<unknown>; track: (pending: Promise<void>) => void };
  replaySignal?: AbortSignal;
  legacyHash?: boolean;
  intents?: (probe: Extract<DebugProbe, { kind: `${string}-intents` }>) => Promise<DebugProbeReply>;
};

/** Coordinates opt-in probes on the same ordered queue as the document commands. */
export function createDebugService(
  { document, post, failure, transactions, clock }: RuntimeContext,
  { viewport, storage, shownLayers, isDrawing, isEditingSelection, observersIdle, writes, intents, replaySignal, legacyHash }: DebugDependencies
) {
  let enabled = false;
  let injectSettledCheckpointFailure: (() => void) | undefined;
  let reportGpuFault: (() => void) | undefined;

  return {
    get enabled() { return enabled; },
    enable(value: boolean) { enabled = value; },
    notifyGpuFault() { reportGpuFault?.(); },
    probe
  };

  async function probe(command: Command<'debug-probe'>) {
    if (enabled) {
      const result = await attempt(() => runDebugProbe(command.probe, (phase) => {
        post({ type: 'debug-progress', requestId: command.requestId, phase });
      }));
      post({
        type: 'debug-probed',
        requestId: command.requestId,
        result: result.ok ? result : { ok: false, error: result.error.message }
      });
    }
  }

  /** Handles probes from inside the command queue, with the same ordering in both execution modes. */
  async function runDebugProbe(probe: DebugProbe, progress: (phase: DebugProbePhase) => void): Promise<DebugProbeReply> {
    switch (probe.kind) {
      case 'start-intents':
      case 'stop-intents':
      case 'export-intents':
      case 'replay-intents':
        if (!intents) {
          throw new Error('Paint intent capture is unavailable on this connection.');
        }
        return intents(probe);
    }

    const tileStore = storage.store;
    if (!tileStore) {
      throw new Error('The drawing store is still opening.');
    }

    const wait: ReturnType<typeof debugProbeDeadline> = replaySignal
      ? (work) => waitForIntentWork(work, replaySignal)
      : debugProbeDeadline(probe.kind, clock);
    switch (probe.kind) {
      case 'settle': {
        if (isDrawing()) {
          return { kind: probe.kind, drawing: true, pendingSaves: storage.pendingSaves };
        }

        await settleDebugFrame(progress, wait);
        progress('observers');
        await wait(observersIdle(), 'document observers');
        await settleDebugFrame(progress, wait);
        if (probe.persisted) {
          progress('checkpoint');
          await wait(writes.idle(), 'in-flight storage writes');
          if (storage.hasPendingView) {
            await wait(storage.flushView(), 'the camera save');
          }

          if (!storage.saved || injectSettledCheckpointFailure) {
            storage.clearScheduledSave();
            if (injectSettledCheckpointFailure) {
              injectSettledCheckpointFailure();
              injectSettledCheckpointFailure = undefined;
              storage.invalidateCheckpoint();
            }

            const checkpoint = storage.save().catch((error: unknown) => {
              failure(error, false, undefined, true);
              throw error;
            });
            writes.track(checkpoint);
            await wait(checkpoint, 'the document checkpoint');
          }

          // Collection can start during the camera or checkpoint write.
          await wait(writes.idle(), 'in-flight storage writes');
        }

        await wait(transactions.whenReceiptsReady(), 'edit receipts');
        viewport.status();
        return { kind: probe.kind, drawing: false, pendingSaves: storage.pendingSaves };
      }
      case 'document-hash':
        return {
          kind: probe.kind,
          hash: await wait(documentHash({
            nodes: document.nodes,
            activeId: document.activeId,
            maskTarget: document.activeTarget.type === 'mask',
            linearBlending: document.linearBlending(),
            features: document.features,
            version: legacyHash ? 1 : 2
          }, tileStore.read), 'the document hash')
        };
      case 'layer-tile-hashes':
        return {
          kind: probe.kind,
          hashes: await wait(debugLayerTileHashes(document.nodes, tileStore.read), 'the layer tile hashes')
        };
      case 'presented-pixels': {
        if (probe.rect) {
          checkPixelRect(probe.rect);
        }

        await settleDebugFrame(progress, wait);
        const { renderer } = viewport;
        if (!viewport.primaryAttached || !renderer?.readDebugPresented) {
          throw new Error('Attach the primary canvas before reading its pixels.');
        }

        const { width, height, data } = await wait(
          renderer.readDebugPresented(shownLayers(), viewport.camera, viewport.size, viewport.dpr, probe.rect),
          'the presented pixels'
        );
        return { kind: probe.kind, pixels: pixelReadout({ x: probe.rect?.x ?? 0, y: probe.rect?.y ?? 0, width, height }, 4, data) };
      }
      case 'composed-pixels': {
        if (probe.rect) {
          checkPixelRect(probe.rect);
        }

        await settleDebugFrame(progress, wait);
        const { renderer } = viewport;
        if (!viewport.primaryAttached || !renderer?.readDebugComposed) {
          throw new Error('Attach the primary canvas before reading its pixels.');
        }

        const { width, height, data, frame } = await wait(
          renderer.readDebugComposed(shownLayers(), viewport.camera, viewport.size, viewport.dpr, probe.rect),
          'the composed pixels'
        );
        return {
          kind: probe.kind,
          pixels: { ...pixelReadout({ x: probe.rect?.x ?? 0, y: probe.rect?.y ?? 0, width, height }, 4, data), frame }
        };
      }
      case 'layer-pixels': {
        const node = document.node(probe.layerId);
        if (!node) {
          throw new Error(`Unknown layer "${probe.layerId}".`);
        }

        return {
          kind: probe.kind,
          pixels: await wait(debugLayerPixels(node, probe.target, tileStore.read, probe.rect), 'the layer pixels')
        };
      }
      case 'inspect-pixel': {
        checkPixelPoint(probe);
        const { nodes } = document;
        const linearBlending = document.linearBlending();
        const transaction = transactions.active;
        const editingSelection = isEditingSelection();
        const { renderer } = viewport;
        // A lost device cannot be measured, but the committed document is still explained, with the rounding assumed.
        const rounding = await deviceHalfRounding(
          renderer?.debugHalfRounding && !viewport.lost
            ? () => wait(renderer.debugHalfRounding!(), 'the GPU rounding mode')
            : undefined
        );
        const hash = await wait(documentHash({
          nodes,
          activeId: document.activeId,
          maskTarget: document.activeTarget.type === 'mask',
          linearBlending,
          features: document.features,
          version: legacyHash ? 1 : 2
        }, tileStore.read), 'the document hash');
        return {
          kind: probe.kind,
          provenance: await wait(inspectPixel({
            nodes,
            linearBlending,
            ...rounding,
            revision: document.revision,
            documentHash: hash,
            transient: transaction || isDrawing() || editingSelection
              ? { ...(transaction && { transaction }), drawing: isDrawing(), editingSelection }
              : null
          }, probe, tileStore.read), 'the pixel provenance')
        };
      }
      case 'inject-fault': {
        if (probe.fault === 'storage-error') {
          if (!tileStore.injectCheckpointFailure) {
            throw new Error('This drawing store does not support fault injection.');
          }

          injectSettledCheckpointFailure = tileStore.injectCheckpointFailure;
        } else {
          const { renderer, lost } = viewport;
          if (lost || !renderer?.injectGpuFault) {
            throw new Error('A ready WebGPU renderer is required to inject this fault.');
          }

          const reported = new Promise<void>((resolve) => (reportGpuFault = resolve));
          try {
            await wait(renderer.injectGpuFault(probe.fault), 'GPU fault injection');
            await wait(reported, 'the GPU fault report');
          } finally {
            reportGpuFault = undefined;
          }
        }

        return { kind: probe.kind };
      }
    }
  }

  /** Runs a deferred draw immediately because the timer's task might be queued behind this probe. */
  async function settleDebugFrame(
    progress: (phase: DebugProbePhase) => void,
    wait: ReturnType<typeof debugProbeDeadline>
  ) {
    const current = viewport.renderer;
    const frame = viewport.frameFence;
    if (!current || viewport.lost) {
      throw new Error('The renderer is waiting for recovery.');
    }

    do {
      progress('draw');
      if (frame.redraw) {
        await wait(frame.flush(), 'the frame draw');
      }

      progress('overview');
      await wait(current.whenOverviewIdle?.(), 'overview refinement');
    } while (frame.redraw && !viewport.lost);

    progress('gpu');
    if (frame.previous) {
      unwrapResult(await wait(frame.previous, 'the previous GPU frame'));
    }

    await wait(current.submitted(), 'submitted GPU work');
    if (viewport.lost) {
      throw new Error('The renderer was lost while waiting for GPU work.');
    }
  }
}

/** Shares one deadline across the probe's awaits so an idle hook or device cannot pin the command queue. */
function debugProbeDeadline(kind: DebugProbe['kind'], clock: RuntimeClock) {
  const timeoutMs = 15_000;
  const expires = clock.now() + timeoutMs;
  return async <Value>(work: Value | PromiseLike<Value>, stage: string) => {
    let timer: ReturnType<typeof clock.setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        const remaining = expires - clock.now();
        const expire = () => reject(new Error(`Paint ${kind} probe timed out after ${timeoutMs} ms waiting for ${stage}.`));
        if (remaining <= 0) {
          expire();
        } else {
          timer = clock.setTimeout(expire, remaining);
        }
      });
      return await Promise.race([timeout, work]);
    } finally {
      clock.clearTimeout(timer);
    }
  };
}
