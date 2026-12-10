import { attempt, unwrapResult } from '../../asyncResult';
import { checkPixelRect, debugLayerPixels, debugLayerTileHashes, pixelReadout } from '../../debugDocument';
import type { DebugProbe, DebugProbePhase, DebugProbeReply } from '../../debugProtocol';
import { waitForIntentWork } from '../../intentLog/clock';
import { checkPixelPoint, deviceHalfRounding, inspectPixel } from '../../pixelProvenance';
import { documentHash } from '../../tileHash';
import type { Command, RuntimeClock } from '../context';
import { shownLayers } from '../editService';
import type { RuntimeState } from '../runtimeState';
import { clearScheduledSave, save, saveView, startWrite } from '../storageService';
import { flushDraw, status } from '../viewportService';

type DebugDependencies = {
  /** Tracks writes after their initiating command returns, including a timed-out settle. */
  writes: { idle: () => Promise<unknown>; track: (pending: Promise<void>) => void };
  replaySignal?: AbortSignal;
  legacyHash?: boolean;
  intents?: (probe: Extract<DebugProbe, { kind: `${string}-intents` }>) => Promise<DebugProbeReply>;
};

/** Coordinates opt-in probes on the same ordered queue as the document commands. */
export function createDebugService(
  runtime: RuntimeState,
  { writes, intents, replaySignal, legacyHash }: DebugDependencies
) {
  const { document, post, failure, transactions, clock, frame, save: saves, view, stroke, selection } = runtime;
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

    const tileStore = saves.tileStore;
    if (!tileStore) {
      throw new Error('The drawing store is still opening.');
    }

    const wait: ReturnType<typeof debugProbeDeadline> = replaySignal
      ? (work) => waitForIntentWork(work, replaySignal)
      : debugProbeDeadline(probe.kind, clock);
    switch (probe.kind) {
      case 'settle': {
        if ((stroke.strokeSession !== undefined)) {
          return { kind: probe.kind, drawing: true, pendingSaves: saves.pendingSaves };
        }

        await settleDebugFrame(progress, wait);
        progress('observers');
        await wait(Promise.all([...runtime.observers.values()].map((observer) => observer.whenIdle?.())), 'document observers');
        await settleDebugFrame(progress, wait);
        if (probe.persisted) {
          progress('checkpoint');
          await wait(writes.idle(), 'in-flight storage writes');
          if (saves.viewTimer !== undefined) {
            await wait(startWrite(runtime, saveView(runtime)), 'the camera save');
          }

          if (!saves.saved || injectSettledCheckpointFailure) {
            clearScheduledSave(runtime);
            if (injectSettledCheckpointFailure) {
              injectSettledCheckpointFailure();
              injectSettledCheckpointFailure = undefined;
              saves.saved = false;
            }

            const checkpoint = save(runtime).catch((error: unknown) => {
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
        status(runtime);
        return { kind: probe.kind, drawing: false, pendingSaves: saves.pendingSaves };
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
        const { renderer } = frame;
        if (!view.primaryAttached || !renderer?.readDebugPresented) {
          throw new Error('Attach the primary canvas before reading its pixels.');
        }

        const { width, height, data } = await wait(
          renderer.readDebugPresented(shownLayers(runtime), view.camera, view.size, view.dpr, probe.rect),
          'the presented pixels'
        );
        return { kind: probe.kind, pixels: pixelReadout({ x: probe.rect?.x ?? 0, y: probe.rect?.y ?? 0, width, height }, 4, data) };
      }
      case 'composed-pixels': {
        if (probe.rect) {
          checkPixelRect(probe.rect);
        }

        await settleDebugFrame(progress, wait);
        const { renderer } = frame;
        if (!view.primaryAttached || !renderer?.readDebugComposed) {
          throw new Error('Attach the primary canvas before reading its pixels.');
        }

        const { width, height, data, frame: debugFrame } = await wait(
          renderer.readDebugComposed(shownLayers(runtime), view.camera, view.size, view.dpr, probe.rect),
          'the composed pixels'
        );
        return {
          kind: probe.kind,
          pixels: { ...pixelReadout({ x: probe.rect?.x ?? 0, y: probe.rect?.y ?? 0, width, height }, 4, data), frame: debugFrame }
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
        const editingSelection = selection.editingSelection;
        const { renderer } = frame;
        // A lost device cannot be measured, but the committed document is still explained, with the rounding assumed.
        const rounding = await deviceHalfRounding(
          renderer?.debugHalfRounding && !frame.lost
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
            transient: transaction || (stroke.strokeSession !== undefined) || editingSelection
              ? { ...(transaction && { transaction }), drawing: (stroke.strokeSession !== undefined), editingSelection }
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
          const { renderer, lost } = frame;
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
    const current = frame.renderer;
    if (!current || frame.lost) {
      throw new Error('The renderer is waiting for recovery.');
    }

    do {
      progress('draw');
      if (frame.redraw) {
        await wait(flushDraw(runtime), 'the frame draw');
      }

      progress('overview');
      await wait(current.whenOverviewIdle?.(), 'overview refinement');
    } while (frame.redraw && !frame.lost);

    progress('gpu');
    if (frame.previousFrame) {
      unwrapResult(await wait(frame.previousFrame, 'the previous GPU frame'));
    }

    await wait(current.submitted(), 'submitted GPU work');
    if (frame.lost) {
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
