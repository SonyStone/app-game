import { attempt, type Result } from '../asyncResult';
import { defaultCamera, screenToWorld, type Camera } from '../camera';
import { averageOpaque, defaultColorSample, sampleLayer, type PickedColor } from '../colorSample';
import { layersInRect, layersInView, type DocumentRect } from '../layersInView';
import type { CanvasTargetValue, PaintRenderer, PaintStorage } from '../composition/contracts';
import type { Layer } from '../document';
import type { RenderGraphSnapshot } from '../gpu/renderGraph';
import type { StateEvent } from '../protocol';
import type { GpuError } from '@app-game/solid-gpu/errors';
import type { Command, RuntimeContext } from './context';
import { createViewportWarmup } from './viewportWarmup';

/** Hooks at renderer creation, loss, and pass-timing configuration. */
export type ViewportHooks = {
  /** Enables the renderer's capture buffers for the next device. */
  captureFrames?: () => boolean;
  /** Observes loss after the viewport has posted its recovery error. */
  onGpuFault?: () => void;
  /** Applies telemetry controls. Returns true when graph collection changed. */
  onTelemetryControl?: (command: Command<'telemetry'>) => boolean;
  /** Resets graph collection and optionally returns the observer for the next timing configuration. */
  configureGraph?: () => ((snapshot: RenderGraphSnapshot) => void) | undefined;
};

type ViewportDependencies = {
  getStore: () => PaintStorage | undefined;
  /** The opened store; throws before storage opens. */
  requireStore: () => PaintStorage;
  writeInitialCheckpoint: () => Promise<void>;
  viewChanged: () => void;
  isSaved: () => boolean;
  saveState: () => StateEvent['saveState'];
  reportedFeatures: () => StateEvent['features'];
  isDrawing: () => boolean;
  stopIdle: () => void;
  getPaintProgress: () => () => Promise<void>;
  frameTiming: (renderMs: number) => {
    processedInputTime: number | undefined;
    receivedInputTime: number | undefined;
    oldestInputTime: number | undefined;
    renderMs: number;
  };
  didPresent: () => void;
  animateSelection: (renderer: PaintRenderer | undefined, lost: boolean) => void;
  attachSelection: (renderer: PaintRenderer) => void;
  attachEdit: (renderer: PaintRenderer) => void;
  dropStalePreview: () => void | Promise<void>;
  shownLayers: () => Layer[];
  hooks?: ViewportHooks;
};

/** Owns the renderer and its targets, frame queue and state events. */
export function createViewportService(
  context: RuntimeContext,
  deps: ViewportDependencies
) {
  const { document, modules, post, enqueue, failure, lifetime, onCleanup, transactions, clock } = context;
  const { lifecycle } = transactions;
  const { hooks } = deps;
  let renderer: PaintRenderer | undefined;
  let rendererEpoch = 0;
  let primarySubmission: { canvas: CanvasTargetValue['canvas']; notify: () => void } | undefined;
  let canvas: CanvasTargetValue['canvas'];
  const targets = new Map<string, CanvasTargetValue>();
  // Camera/size updates cannot revive a failed canvas. A replacement canvas may attach.
  const failedTargets = new WeakSet<CanvasTargetValue['canvas']>();
  let primaryAttached = true;
  let camera = defaultCamera();
  let size = { width: 1, height: 1 };
  let dpr = 1;
  let debug = false;
  let debugAt = 0;
  let rendererLinear = false;
  let pixelView = { smooth: true, grid: false };
  let maskOverlay = false;
  let maskPaint: 'reveal' | 'hide' = 'reveal';
  let lost = false;
  let renderMs = 0;
  let redraw = false;
  let renderTimer: ReturnType<typeof clock.setTimeout> | undefined;
  let previousFrame: Promise<Result<void>> | undefined;
  let diagnostics = false;
  let telemetry = false;
  let telemetryPending = false;
  let documentState = document.state();
  let inView = { signature: '', ids: [] as string[] };
  let watched: { regions: Record<string, DocumentRect>; revision: number; layers: Record<string, string[]> } = {
    regions: {},
    revision: -1,
    layers: {}
  };
  const warmup = createViewportWarmup(context, drawIdleFrame);

  onCleanup(() => {
    clock.clearTimeout(renderTimer);
    telemetryPending = false;
  });

  return {
    get renderer() { return renderer; },
    get camera() { return camera; },
    get size() { return size; },
    get dpr() { return dpr; },
    get canvas() { return canvas; },
    get lost() { return lost; },
    get redraw() { return redraw; },
    get primaryAttached() { return primaryAttached; },
    get maskPaint() { return maskPaint; },
    get warming() { return warmup.warming; },
    initialize, setTarget, view, immediateView, draw, scheduleDraw, status, syncBlending,
    /** Reads the display controls used by a new renderer. */
    snapshotControls: () => ({ pixelView, maskOverlay, maskPaint }),
    /** Restores display controls before attaching the renderer. */
    restoreControls(next: { pixelView: typeof pixelView; maskOverlay: boolean; maskPaint: typeof maskPaint }) {
      ({ pixelView, maskOverlay, maskPaint } = next);
    },
    setMaskOverlay, setMaskPaint, watchRegions, setDiagnostics, setTelemetry, setDebug, setPixelView, warmGpu: warmup.warmGpu,
    pickColor, recover, startRenderer,
    /** Restores the stored camera during drawing replacement without saving it as navigation input. */
    restoreCamera(next: Camera) { camera = next; },
    /** A new mask shows its overlay as part of the layer change notification. */
    showMaskOverlay() { maskOverlay = true; },
    /** Releases GPU resources after the stroke session has returned its pins. */
    destroy() { renderer?.destroy(); },
    /** Lets a queue-owned fence flush a pending frame whose timer is waiting behind it. */
    frameFence: {
      get redraw() { return redraw; },
      get previous() { return previousFrame; },
      flush() {
        redraw = false;
        return draw();
      }
    }
  };

  function initialize(command: Command<'init'>) {
    diagnostics = command.diagnostics ?? false;
    telemetry = command.telemetry ?? false;
    canvas = command.canvas;
    size = command.size;
    dpr = command.dpr;
  }

  /** A running renderer takes view updates immediately, even while the command queue is busy. */
  function immediateView(command: Command<'view'>) {
    if (!renderer) {
      return false;
    }

    view(command);
    return true;
  }

  function view(command: Command<'view'>) {
    const { camera: next } = command;
    const moved =
      camera.x !== next.x || camera.y !== next.y || camera.zoom !== next.zoom ||
      camera.angle !== next.angle || camera.mirrored !== next.mirrored;
    camera = next;
    size = command.size;
    dpr = command.dpr;
    if (moved) {
      deps.viewChanged();
    }

    scheduleDraw();
  }

  function setMaskOverlay(command: Command<'mask-overlay'>) {
    maskOverlay = command.enabled;
    status();
    scheduleDraw();
  }

  function setMaskPaint(command: Command<'mask-paint'>) {
    maskPaint = command.paint;
    status();
  }

  function watchRegions(command: Command<'watch-regions'>) {
    watched = { regions: command.regions, revision: -1, layers: {} };
    status();
  }

  function setDiagnostics(command: Command<'diagnostics'>) {
    diagnostics = command.enabled;
  }

  /**
   * Enables or disables on-demand telemetry; turning it on publishes a coalesced snapshot once ready. The render graph
   * costs a snapshot per frame, so it is built only while the command's `renderGraph` flag, which stays as last set
   * when omitted, has armed it in a debug build.
   */
  function setTelemetry(command: Command<'telemetry'>) {
    const graphChanged = hooks?.onTelemetryControl?.(command);
    if (telemetry === command.enabled && !graphChanged) {
      return;
    }

    telemetry = command.enabled;
    configurePassTiming();
    if (telemetry && (renderer || deps.getStore())) {
      scheduleTelemetry();
      if (renderer && primaryAttached && !lost) {
        scheduleDraw();
      }
    }
  }

  function configurePassTiming() {
    const onGraph = hooks?.configureGraph?.();
    renderer?.setPassTiming(
      telemetry ? {
        target: () => (primaryAttached ? canvas : undefined),
        onSample: scheduleTelemetry,
        ...(onGraph && {
          onGraph(snapshot: RenderGraphSnapshot) {
            onGraph(snapshot);
            scheduleTelemetry();
          }
        })
      } : undefined
    );
  }

  function setDebug(command: Command<'debug'>) {
    debug = command.enabled;
    debugAt = 0;
    status();
  }

  function setPixelView(command: Command<'pixel-view'>) {
    pixelView = { smooth: command.smooth, grid: command.grid };
    renderer?.setPixelView(pixelView);
    scheduleDraw();
  }

  async function recover() {
    await transactions.interrupt('recover');
    if (await startRenderer()) {
      await draw();
      if (!lost) {
        post({ type: 'ready' });
      }
    }
  }

  /** Serializes reactive attachment with input/GPU work. Removing a target releases only its view resources. */
  function setTarget(id: string, value: CanvasTargetValue | undefined) {
    const target = value ? { ...value, camera: { ...value.camera }, size: { ...value.size } } : undefined;
    enqueue(async () => {
      if (
        target &&
        ((id !== 'main' && primaryAttached && target.canvas === canvas) ||
          [...targets].some(([otherId, other]) => otherId !== id && other.canvas === target.canvas))
      ) {
        throw new Error('A canvas cannot be attached to two targets.');
      }
      if (id === 'main') {
        if (canvas && canvas !== target?.canvas) {
          renderer?.releaseTarget(canvas);
        }
        primaryAttached = !!target;
        if (target) {
          const moved = JSON.stringify(camera) !== JSON.stringify(target.camera);
          canvas = target.canvas;
          camera = target.camera;
          size = target.size;
          dpr = target.dpr;
          if (moved && deps.getStore()) {
            deps.viewChanged();
          }
        }
      } else {
        const previous = targets.get(id);
        if (previous && previous.canvas !== target?.canvas) {
          renderer?.releaseTarget(previous.canvas);
        }
        if (target && !failedTargets.has(target.canvas)) {
          targets.set(id, target);
        } else {
          targets.delete(id);
        }
      }
      scheduleDraw();
    });
  }

  /** Has the renderer composite as the document blends, and redraw when that changed. */
  function syncBlending() {
    if (renderer && rendererLinear !== document.linearBlending()) {
      rendererLinear = document.linearBlending();
      renderer.setLinearBlending(rendererLinear);
      scheduleDraw();
    }
  }

  async function draw(exact = false) {
    if (!renderer || lost) {
      lifecycle?.noPresentation(lost ? 'device-lost' : 'no-primary');
      return;
    }
    // An edit preview describes the document it was made for; anything else that changed the document ends it.
    const stalePreview = deps.dropStalePreview();
    if (stalePreview) {
      await stalePreview;
    }
    // The overlay follows the mask being painted, which edits replace with new objects.
    renderer.setMaskOverlay(maskOverlay ? document.activeMask : undefined);
    const layers = deps.shownLayers();
    const start = clock.now();
    const revision = document.revision;
    const epoch = rendererEpoch;
    const frameRenderer = renderer;
    let primaryFence: Promise<void> | undefined;
    if (primaryAttached) {
      if (lifecycle?.needsPresentation) {
        primarySubmission = {
          canvas,
          notify() {
            const presented = lifecycle.frame(revision, epoch);
            if (presented) {
              // Capture the submitted primary work before rendering any optional targets.
              primaryFence = frameRenderer.submitted();
              void primaryFence.then(
                () => presented(lost || epoch !== rendererEpoch ? 'device-lost' : undefined),
                () => presented(lost || epoch !== rendererEpoch ? 'device-lost' : 'failed')
              );
            }
          }
        };
      }

      try {
        await frameRenderer.render(layers, camera, size, dpr, exact, canvas);
      } catch (error) {
        lifecycle?.noPresentation(lost ? 'device-lost' : 'failed', revision);
        throw error;
      } finally {
        primarySubmission = undefined;
      }
    } else {
      lifecycle?.noPresentation('no-primary', revision);
    }

    // Present and report the editing view before optional targets can wait or fail.
    renderMs = clock.now() - start;
    status();
    const primaryOnly = exact || targets.size === 0;
    if (!exact) {
      for (const [id, target] of targets) {
        try {
          await renderer.render(layers, target.camera, target.size, target.dpr, false, target.canvas);
        } catch (error) {
          targets.delete(id);
          failedTargets.add(target.canvas);
          failure(error, false, undefined, true);
          try {
            renderer.releaseTarget(target.canvas);
          } catch {
            // The render failure is already reported; failed cleanup must not stop the editing view either.
          }
        }
      }
    }

    const waitStart = clock.now();
    const timing = deps.frameTiming(renderMs);
    const completion = attempt(async () => {
      await (primaryOnly && primaryFence ? primaryFence : frameRenderer.submitted());
      if (diagnostics && lifetime.active && renderer === frameRenderer) {
        post({ type: 'frame', ...timing, queueWaitMs: clock.now() - waitStart });
      }
    });
    // While drawing, prepare the next frame while this one runs on GPU. Waiting
    // for the preceding fence caps this at two frames; idle/exact draws drain both.
    const ready = deps.isDrawing() && !exact ? previousFrame : completion;
    previousFrame = completion;
    if (ready) {
      const result = await ready;
      if (!result.ok) {
        throw result.error;
      }
    }
    deps.didPresent();
    if (!exact) {
      deps.animateSelection(renderer, lost);
    }
  }

  function scheduleDraw() {
    if (!lifetime.active) {
      return;
    }

    redraw = true;
    if (renderTimer !== undefined) {
      return;
    }

    renderTimer = clock.setTimeout(() => {
      enqueue(async () => {
        try {
          if (redraw) {
            redraw = false;
            await draw();
          }
        } finally {
          renderTimer = undefined;
          if (redraw) {
            scheduleDraw();
          }
        }
      });
    }, 0);
  }

  function drawIdleFrame() {
    if (!deps.isDrawing() && renderer && !lost) {
      renderer.invalidateView();
      return draw();
    }
  }

  async function startRenderer() {
    const epoch = ++rendererEpoch;
    lifecycle?.setRendererEpoch(epoch);
    renderer?.destroy();
    // A failed restart must not leave the destroyed renderer reachable by draw, recover or cleanup.
    renderer = undefined;
    let epochFailed = false;
    try {
      renderer = await modules.renderer(canvas, reportLoss, {
        readTile: deps.requireStore().read,
        overviewStorage: deps.requireStore().overviews,
        virtualTexture: true,
        ...(hooks?.captureFrames?.() ? { debugBridge: true } : {}),
        onRefine: scheduleDraw,
        onPaintProgress: deps.getPaintProgress(),
        shouldNotifyPresent: (target) => primarySubmission?.canvas === target && !lost && epoch === rendererEpoch,
        onPresent(target) {
          if (primarySubmission?.canvas === target && !lost && epoch === rendererEpoch) {
            primarySubmission.notify();
          }
        },
        onError: failure
      });
      if (epochFailed) {
        return false;
      }

      lost = false;
      previousFrame = undefined;
      if (telemetry) {
        configurePassTiming();
      }
      deps.attachSelection(renderer);
      deps.attachEdit(renderer);
      rendererLinear = false;
      syncBlending();
      // A new renderer starts smooth and without a grid.
      if (!pixelView.smooth || pixelView.grid) {
        renderer.setPixelView(pixelView);
      }
      await renderer.prepareOverview(document.layers);
      if (!epochFailed) {
        await deps.writeInitialCheckpoint();
      }
      return !epochFailed;
    } catch (error) {
      if (!epochFailed) {
        throw error;
      }
      return false;
    } finally {
      if (epochFailed) {
        renderer?.destroy();
        renderer = undefined;
      }
    }

    function reportLoss(message: string, error: GpuError) {
      if (epochFailed || !lifetime.active || epoch !== rendererEpoch) {
        return;
      }
      epochFailed = true;
      lost = true;
      lifecycle?.noPresentation('device-lost');
      deps.stopIdle();
      // Cancel after the current paint command returns, so it can release the stroke safely.
      enqueue(() => transactions.interrupt('gpu-loss'));
      const code = error?.code ?? 'lost';
      failure(
        new Error(`${rendererFailureMessage(code, message)} Your completed strokes are preserved. Restore the renderer to continue.`),
        true,
        code
      );
      hooks?.onGpuFault?.();
    }
  }

  async function pickColor(command: Command<'pick-color'>) {
    const sample = command.sample ?? defaultColorSample;
    const result = await attempt(async (): Promise<PickedColor> => {
      if (!primaryAttached || !renderer || lost) {
        throw new Error('The drawing engine is not ready.');
      }
      if (sample.exact) {
        await transactions.interrupt('pick-color');
      }
      if (sample.exact && sample.source === 'view') {
        await draw(true);
      }
      const color =
        sample.source === 'layer'
          ? await sampleLayer(
              // A folder has no paint of its own to pick.
              document.activeLayer ?? { ...document.layers[0]!, tiles: new Map() },
              screenToWorld(command.point, camera, size),
              sample.size,
              (pixels) => (pixels instanceof Uint8Array ? Promise.resolve(pixels) : deps.requireStore().read(pixels))
            )
          : averageOpaque(await renderer.readPresentedArea(command.point, size, sample.size, canvas));
      if (!sample.loupe) {
        return { color };
      }
      const pixels = await renderer.readPresentedArea(command.point, size, sample.loupe, canvas);
      return { color, loupe: { side: Math.round(Math.sqrt(pixels.length / 4)), pixels } };
    });
    post({
      type: 'picked-color',
      requestId: command.requestId,
      result: result.ok ? result : { ok: false, error: result.error.message }
    });
  }

  function status() {
    if (documentState.revision !== document.revision) {
      documentState = document.state();
    }
    const viewSignature = `${document.layerRevision}|${camera.x},${camera.y},${camera.zoom},${camera.angle}|${size.width},${size.height}`;
    if (inView.signature !== viewSignature) {
      inView = { signature: viewSignature, ids: layersInView(document.layers, camera, size) };
    }
    if (watched.revision !== document.layerRevision) {
      watched = {
        ...watched,
        revision: document.layerRevision,
        layers: Object.fromEntries(
          Object.entries(watched.regions).map(([name, rect]) => [name, layersInRect(document.layers, rect)])
        )
      };
    }
    const tileStore = deps.getStore();
    const folder = tileStore?.folder?.status();
    const missingTiles = tileStore?.stats()?.missingTiles ?? 0;
    const transaction = transactions.active;
    post({
      type: 'state',
      document: documentState,
      camera,
      maskOverlay,
      maskPaint,
      layersInView: inView.ids,
      layersInRegions: watched.layers,
      features: deps.reportedFeatures(),
      saved: deps.isSaved(),
      saveState: deps.saveState(),
      ...(folder ? { folder } : {}),
      ...(missingTiles > 0 ? { missingTiles } : {}),
      ...(transaction ? { transaction } : {})
    });

    if (telemetry) {
      scheduleTelemetry();
    }
  }

  /** Coalesces telemetry emissions triggered within the same task so at most one snapshot goes out per turn. */
  function scheduleTelemetry() {
    if (!telemetry || telemetryPending) {
      return;
    }

    telemetryPending = true;
    queueMicrotask(() => {
      telemetryPending = false;
      if (!telemetry || !lifetime.active) {
        return;
      }

      postTelemetry();
    });
  }

  function postTelemetry() {
    const sendDebug = debug && clock.now() >= debugAt;
    if (sendDebug) {
      debugAt = clock.now() + 100;
    }

    const stats = renderer?.stats();
    const tileStore = deps.getStore();
    post({
      type: 'telemetry',
      ...(sendDebug
        ? { debugTiles: renderer?.debugTiles(document.layers) ?? [], debugPages: renderer?.debugPages(canvas) ?? [] }
        : {}),
      virtual: stats?.virtual,
      readback: stats?.readback,
      passTimings: stats?.passTimings,
      rasterDraws: { preview: stats?.previewTileDraws ?? 0, committed: stats?.sourceTileDraws ?? 0 },
      renderMs,
      gpuBytes: stats?.gpuBytes ?? 0,
      storage: tileStore?.stats(),
      residentTiles: stats?.residentTiles ?? 0
    });
  }
}

/** Names the failure class so a validation bug is not reported to the user as a disconnected device. */
function rendererFailureMessage(code: GpuError['code'], message: string) {
  if (code === 'validation') {
    return `The renderer stopped after a graphics validation error: ${message}`;
  }

  return message;
}
