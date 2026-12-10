import { attempt } from '../asyncResult';
import { screenToWorld } from '../camera';
import { averageOpaque, defaultColorSample, sampleLayer, type PickedColor } from '../colorSample';
import { layersInRect, layersInView } from '../layersInView';
import type { CanvasTargetValue } from '../composition/contracts';
import type { RenderGraphSnapshot } from '../gpu/renderGraph';
import type { GpuError } from '@app-game/solid-gpu/errors';
import type { Command } from './context';
import { attach as attachEdit, dropStalePreview, shownLayers } from './editService';
import { attach as attachSelection, framePresented } from './selectionService';
import { requireStore, saveStatus, viewChanged, writeInitialCheckpoint } from './storageService';
import { frameTiming, paintProgress, stopIdle } from './strokeService';
import { reportedFeatures } from './drawingState';
import type { PrimarySubmission, RuntimeState } from './runtimeState';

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

export function initialize(runtime: RuntimeState, command: Command<'init'>) {
  const viewState = runtime.view;
  viewState.diagnostics = command.diagnostics ?? false;
  viewState.telemetry = command.telemetry ?? false;
  viewState.canvas = command.canvas;
  viewState.size = command.size;
  viewState.dpr = command.dpr;
}

/** A running renderer takes view updates immediately, even while the command queue is busy. */
export function immediateView(runtime: RuntimeState, command: Command<'view'>) {
  const frameState = runtime.frame;
  if (!frameState.renderer) {
    return false;
  }

  view(runtime, command);
  return true;
}

export function view(runtime: RuntimeState, command: Command<'view'>) {
  const viewState = runtime.view;
  const { camera: next } = command;
  const moved =
    viewState.camera.x !== next.x || viewState.camera.y !== next.y || viewState.camera.zoom !== next.zoom ||
    viewState.camera.angle !== next.angle || viewState.camera.mirrored !== next.mirrored;
  viewState.camera = next;
  viewState.size = command.size;
  viewState.dpr = command.dpr;
  if (moved) {
    viewChanged(runtime);
  }

  scheduleDraw(runtime);
}

export function setMaskOverlay(runtime: RuntimeState, command: Command<'mask-overlay'>) {
  const viewState = runtime.view;
  viewState.maskOverlay = command.enabled;
  status(runtime);
  scheduleDraw(runtime);
}

export function setMaskPaint(runtime: RuntimeState, command: Command<'mask-paint'>) {
  const viewState = runtime.view;
  viewState.maskPaint = command.paint;
  status(runtime);
}

export function watchRegions(runtime: RuntimeState, command: Command<'watch-regions'>) {
  const viewState = runtime.view;
  viewState.watched = { regions: command.regions, revision: -1, layers: {} };
  status(runtime);
}

export function setDiagnostics(runtime: RuntimeState, command: Command<'diagnostics'>) {
  const viewState = runtime.view;
  viewState.diagnostics = command.enabled;
}

/**
 * Enables or disables on-demand telemetry; turning it on publishes a coalesced snapshot once ready. The render graph
 * costs a snapshot per frame, so it is built only while the command's `renderGraph` flag, which stays as last set
 * when omitted, has armed it in a debug build.
 */
export function setTelemetry(runtime: RuntimeState, command: Command<'telemetry'>) {
  const hooks = runtime.middleware?.viewport;
  const viewState = runtime.view;
  const frameState = runtime.frame;
  const graphChanged = hooks?.onTelemetryControl?.(command);
  if (viewState.telemetry === command.enabled && !graphChanged) {
    return;
  }

  viewState.telemetry = command.enabled;
  configurePassTiming(runtime);
  if (viewState.telemetry && (frameState.renderer || runtime.save.tileStore)) {
    scheduleTelemetry(runtime);
    if (frameState.renderer && viewState.primaryAttached && !frameState.lost) {
      scheduleDraw(runtime);
    }
  }
}

function configurePassTiming(runtime: RuntimeState) {
  const hooks = runtime.middleware?.viewport;
  const frameState = runtime.frame;
  const viewState = runtime.view;
  const onGraph = hooks?.configureGraph?.();
  frameState.renderer?.setPassTiming(
    viewState.telemetry ? {
      target: () => (viewState.primaryAttached ? viewState.canvas : undefined),
      onSample: () => scheduleTelemetry(runtime),
      ...(onGraph && {
        onGraph(snapshot: RenderGraphSnapshot) {
          onGraph(snapshot);
          scheduleTelemetry(runtime);
        }
      })
    } : undefined
  );
}

export function setDebug(runtime: RuntimeState, command: Command<'debug'>) {
  const viewState = runtime.view;
  viewState.debug = command.enabled;
  viewState.debugAt = 0;
  status(runtime);
}

export function setPixelView(runtime: RuntimeState, command: Command<'pixel-view'>) {
  const viewState = runtime.view;
  const frameState = runtime.frame;
  viewState.pixelView = { smooth: command.smooth, grid: command.grid };
  frameState.renderer?.setPixelView(viewState.pixelView);
  scheduleDraw(runtime);
}

export async function recover(runtime: RuntimeState) {
  const { post, transactions } = runtime;
  const frameState = runtime.frame;
  await transactions.interrupt('recover');
  if (await startRenderer(runtime)) {
    await draw(runtime);
    if (!frameState.lost) {
      post({ type: 'ready' });
    }
  }
}

/** Serializes reactive attachment with input/GPU work. Removing a target releases only its view resources. */
export function setTarget(runtime: RuntimeState, id: string, value: CanvasTargetValue | undefined) {
  const target = value ? { ...value, camera: { ...value.camera }, size: { ...value.size } } : undefined;
  runtime.enqueue({ kind: 'target', id, target });
}

/** Applies one queued target attachment or removal. */
export function applyTarget(runtime: RuntimeState, id: string, target: CanvasTargetValue | undefined) {
  const viewState = runtime.view;
  const frameState = runtime.frame;
  if (
    target &&
    ((id !== 'main' && viewState.primaryAttached && target.canvas === viewState.canvas) ||
      [...viewState.targets].some(([otherId, other]) => otherId !== id && other.canvas === target.canvas))
  ) {
    throw new Error('A canvas cannot be attached to two targets.');
  }
  if (id === 'main') {
    if (viewState.canvas && viewState.canvas !== target?.canvas) {
      frameState.renderer?.releaseTarget(viewState.canvas);
    }
    viewState.primaryAttached = !!target;
    if (target) {
      const moved = JSON.stringify(viewState.camera) !== JSON.stringify(target.camera);
      viewState.canvas = target.canvas;
      viewState.camera = target.camera;
      viewState.size = target.size;
      viewState.dpr = target.dpr;
      if (moved && runtime.save.tileStore) {
        viewChanged(runtime);
      }
    }
  } else {
    const previous = viewState.targets.get(id);
    if (previous && previous.canvas !== target?.canvas) {
      frameState.renderer?.releaseTarget(previous.canvas);
    }
    if (target && !viewState.failedTargets.has(target.canvas)) {
      viewState.targets.set(id, target);
    } else {
      viewState.targets.delete(id);
    }
  }
  scheduleDraw(runtime);
}

/** Has the renderer composite as the document blends, and redraw when that changed. */
export function syncBlending(runtime: RuntimeState) {
  const { document } = runtime;
  const frameState = runtime.frame;
  const viewState = runtime.view;
  if (frameState.renderer && viewState.rendererLinear !== document.linearBlending()) {
    viewState.rendererLinear = document.linearBlending();
    frameState.renderer.setLinearBlending(viewState.rendererLinear);
    scheduleDraw(runtime);
  }
}

export async function draw(runtime: RuntimeState, exact = false) {
  const { clock, document, failure, lifetime, post } = runtime;
  const frameState = runtime.frame;
  const lifecycle = runtime.transactions.lifecycle;
  const viewState = runtime.view;
  if (!frameState.renderer || frameState.lost) {
    lifecycle?.noPresentation(frameState.lost ? 'device-lost' : 'no-primary');
    return;
  }
  // An edit preview describes the document it was made for; anything else that changed the document ends it.
  const stalePreview = dropStalePreview(runtime);
  if (stalePreview) {
    await stalePreview;
  }
  // The overlay follows the mask being painted, which edits replace with new objects.
  frameState.renderer.setMaskOverlay(viewState.maskOverlay ? document.activeMask : undefined);
  const layers = shownLayers(runtime);
  const start = clock.now();
  const revision = document.revision;
  const epoch = frameState.rendererEpoch;
  const frameRenderer = frameState.renderer;
  const primary: PrimarySubmission | undefined = viewState.primaryAttached && lifecycle?.needsPresentation
    ? { canvas: viewState.canvas!, revision, epoch }
    : undefined;
  if (viewState.primaryAttached) {
    frameState.primarySubmission = primary;
    try {
      await frameRenderer.render(layers, viewState.camera, viewState.size, viewState.dpr, exact, viewState.canvas);
    } catch (error) {
      lifecycle?.noPresentation(frameState.lost ? 'device-lost' : 'failed', revision);
      throw error;
    } finally {
      frameState.primarySubmission = undefined;
    }
  } else {
    lifecycle?.noPresentation('no-primary', revision);
  }

  // Present and report the editing view before optional targets can wait or fail.
  frameState.renderMs = clock.now() - start;
  status(runtime);
  const primaryOnly = exact || viewState.targets.size === 0;
  if (!exact) {
    for (const [id, target] of viewState.targets) {
      try {
        await frameState.renderer.render(layers, target.camera, target.size, target.dpr, false, target.canvas);
      } catch (error) {
        viewState.targets.delete(id);
        viewState.failedTargets.add(target.canvas);
        failure(error, false, undefined, true);
        try {
          frameState.renderer.releaseTarget(target.canvas);
        } catch {
          // The render failure is already reported; failed cleanup must not stop the editing view either.
        }
      }
    }
  }

  const waitStart = clock.now();
  const timing = frameTiming(runtime, frameState.renderMs);
  const completion = attempt(async () => {
    await (primaryOnly && primary?.fence ? primary.fence : frameRenderer.submitted());
    if (viewState.diagnostics && lifetime.active && frameState.rendererEpoch === epoch && frameState.renderer === frameRenderer) {
      post({ type: 'frame', ...timing, queueWaitMs: clock.now() - waitStart });
    }
  });
  // While drawing, prepare the next frame while this one runs on GPU. Waiting
  // for the preceding fence caps this at two frames; idle/exact draws drain both.
  const ready = runtime.stroke.strokeSession !== undefined && !exact ? frameState.previousFrame : completion;
  frameState.previousFrame = completion;
  if (ready) {
    const result = await ready;
    if (!result.ok) {
      throw result.error;
    }
  }
  runtime.stroke.presentedAt = clock.now();
  if (!exact) {
    framePresented(runtime, frameState.renderer, frameState.lost);
  }
}

export function scheduleDraw(runtime: RuntimeState) {
  const { clock, enqueue, lifetime } = runtime;
  const frameState = runtime.frame;
  if (!lifetime.active) {
    return;
  }

  frameState.redraw = true;
  if (frameState.renderTimer !== undefined) {
    return;
  }

  frameState.renderTimer = clock.setTimeout(() => enqueue({ kind: 'redraw' }), 0);
}

/** Drains the dirty frame and rearms its timer if a newer view arrived during submission. */
export async function redraw(runtime: RuntimeState) {
  const { frame } = runtime;
  try {
    if (frame.redraw) {
      await flushDraw(runtime);
    }
  } finally {
    frame.renderTimer = undefined;
    if (frame.redraw) {
      scheduleDraw(runtime);
    }
  }
}

/** Runs the frame phase inside a command that already owns the queue. */
export function flushDraw(runtime: RuntimeState) {
  runtime.frame.redraw = false;
  return draw(runtime);
}

/** Extends hover warmup immediately, even when a frame is waiting in the queue. */
export function warmGpu(runtime: RuntimeState) {
  const { clock, frame } = runtime;
  frame.warmUntil = clock.now() + 400;
  if (!frame.warming) {
    frame.warming = true;
    warmDue(runtime);
  }
}

/** Draws one idle warmup frame and keeps at most one warmup tick outstanding. */
export async function warmFrame(runtime: RuntimeState) {
  const { clock, frame, stroke } = runtime;
  try {
    if (!stroke.strokeSession && frame.renderer && !frame.lost) {
      frame.renderer.invalidateView();
      await draw(runtime);
    }
  } finally {
    frame.warmTimer = clock.setTimeout(() => warmDue(runtime), 16);
  }
}

function warmDue(runtime: RuntimeState) {
  const { clock, frame, lifetime } = runtime;
  frame.warmTimer = undefined;
  if (!lifetime.active || clock.now() >= frame.warmUntil) {
    frame.warming = false;
    return;
  }

  runtime.enqueue({ kind: 'warm-frame' });
}

/** Stops viewport clocks before releasing the renderer. */
export function stopFrames({ clock, frame, view }: RuntimeState) {
  clock.clearTimeout(frame.renderTimer);
  clock.clearTimeout(frame.warmTimer);
  view.telemetryPending = false;
}

export async function startRenderer(runtime: RuntimeState) {
  const { document, enqueue, failure, lifetime, modules } = runtime;
  const frameState = runtime.frame;
  const lifecycle = runtime.transactions.lifecycle;
  const viewState = runtime.view;
  const hooks = runtime.middleware?.viewport;
  const epoch = ++frameState.rendererEpoch;
  lifecycle?.setRendererEpoch(epoch);
  frameState.renderer?.destroy();
  // A failed restart must not leave the destroyed renderer reachable by draw, recover or cleanup.
  frameState.renderer = undefined;
  let epochFailed = false;
  try {
    frameState.renderer = await modules.renderer(viewState.canvas!, reportLoss, {
      readTile: requireStore(runtime).read,
      overviewStorage: requireStore(runtime).overviews,
      virtualTexture: true,
      ...(hooks?.captureFrames?.() ? { debugBridge: true } : {}),
      onRefine: () => scheduleDraw(runtime),
      onPaintProgress: () => paintProgress(runtime),
      shouldNotifyPresent: (target) => frameState.primarySubmission?.canvas === target && !frameState.lost && epoch === frameState.rendererEpoch,
      onPresent(target) {
        const submission = frameState.primarySubmission;
        if (submission?.canvas === target && !frameState.lost && epoch === frameState.rendererEpoch) {
          primaryPresented(runtime, submission);
        }
      },
      onError: failure
    });
    if (epochFailed) {
      return false;
    }

    frameState.lost = false;
    frameState.previousFrame = undefined;
    if (viewState.telemetry) {
      configurePassTiming(runtime);
    }
    attachSelection(runtime, frameState.renderer);
    attachEdit(runtime, frameState.renderer);
    viewState.rendererLinear = false;
    syncBlending(runtime);
    // A new renderer starts smooth and without a grid.
    if (!viewState.pixelView.smooth || viewState.pixelView.grid) {
      frameState.renderer.setPixelView(viewState.pixelView);
    }
    await frameState.renderer.prepareOverview(document.layers);
    if (!epochFailed) {
      await writeInitialCheckpoint(runtime);
    }
    return !epochFailed;
  } catch (error) {
    if (!epochFailed) {
      throw error;
    }
    return false;
  } finally {
    if (epochFailed) {
      frameState.renderer?.destroy();
      frameState.renderer = undefined;
    }
  }

  function reportLoss(message: string, error: GpuError) {
    if (epochFailed || !lifetime.active || epoch !== frameState.rendererEpoch) {
      return;
    }
    epochFailed = true;
    frameState.lost = true;
    lifecycle?.noPresentation('device-lost');
    stopIdle(runtime);
    // Cancel after the current paint command returns, so it can release the stroke safely.
    enqueue({ kind: 'gpu-loss' });
    const code = error?.code ?? 'lost';
    failure(
      new Error(`${rendererFailureMessage(code, message)} Your completed strokes are preserved. Restore the renderer to continue.`),
      true,
      code
    );
    hooks?.onGpuFault?.();
  }
}

/** Pins the revision's presentation milestones to the primary submission before secondary targets submit. */
function primaryPresented({ frame, transactions }: RuntimeState, submission: PrimarySubmission) {
  const { epoch, revision } = submission;
  const { lifecycle } = transactions;
  const captured = lifecycle?.captureFrame(revision, epoch);
  if (!captured || !frame.renderer) {
    return;
  }

  const fence = frame.renderer.submitted();
  submission.fence = fence;
  void fence.then(() => complete(false), () => complete(true));

  function complete(failed: boolean) {
    const lost = frame.lost || epoch !== frame.rendererEpoch;
    lifecycle?.completeFrame(captured!, lost ? 'device-lost' : failed ? 'failed' : undefined);
  }
}

export async function pickColor(runtime: RuntimeState, command: Command<'pick-color'>) {
  const { document, post, transactions } = runtime;
  const viewState = runtime.view;
  const frameState = runtime.frame;
  const sample = command.sample ?? defaultColorSample;
  const result = await attempt(async (): Promise<PickedColor> => {
    if (!viewState.primaryAttached || !frameState.renderer || frameState.lost) {
      throw new Error('The drawing engine is not ready.');
    }
    if (sample.exact) {
      await transactions.interrupt('pick-color');
    }
    if (sample.exact && sample.source === 'view') {
      await draw(runtime, true);
    }
    const color =
      sample.source === 'layer'
        ? await sampleLayer(
            // A folder has no paint of its own to pick.
            document.activeLayer ?? { ...document.layers[0]!, tiles: new Map() },
            screenToWorld(command.point, viewState.camera, viewState.size),
            sample.size,
            (pixels) => (pixels instanceof Uint8Array ? Promise.resolve(pixels) : requireStore(runtime).read(pixels))
          )
        : averageOpaque(await frameState.renderer.readPresentedArea(command.point, viewState.size, sample.size, viewState.canvas));
    if (!sample.loupe) {
      return { color };
    }
    const pixels = await frameState.renderer.readPresentedArea(command.point, viewState.size, sample.loupe, viewState.canvas);
    return { color, loupe: { side: Math.round(Math.sqrt(pixels.length / 4)), pixels } };
  });
  post({
    type: 'picked-color',
    requestId: command.requestId,
    result: result.ok ? result : { ok: false, error: result.error.message }
  });
}

export function status(runtime: RuntimeState) {
  const { document, post, transactions } = runtime;
  const viewState = runtime.view;
  if (viewState.documentState.revision !== document.revision) {
    viewState.documentState = document.state();
  }
  const viewSignature = `${document.layerRevision}|${viewState.camera.x},${viewState.camera.y},${viewState.camera.zoom},${viewState.camera.angle}|${viewState.size.width},${viewState.size.height}`;
  if (viewState.inView.signature !== viewSignature) {
    viewState.inView = { signature: viewSignature, ids: layersInView(document.layers, viewState.camera, viewState.size) };
  }
  if (viewState.watched.revision !== document.layerRevision) {
    viewState.watched = {
      ...viewState.watched,
      revision: document.layerRevision,
      layers: Object.fromEntries(
        Object.entries(viewState.watched.regions).map(([name, rect]) => [name, layersInRect(document.layers, rect)])
      )
    };
  }
  const tileStore = runtime.save.tileStore;
  const folder = tileStore?.folder?.status();
  const missingTiles = tileStore?.stats()?.missingTiles ?? 0;
  const transaction = transactions.active;
  post({
    type: 'state',
    document: viewState.documentState,
    camera: viewState.camera,
    maskOverlay: viewState.maskOverlay,
    maskPaint: viewState.maskPaint,
    layersInView: viewState.inView.ids,
    layersInRegions: viewState.watched.layers,
    features: reportedFeatures(runtime),
    saved: runtime.save.saved,
    saveState: saveStatus(runtime),
    ...(folder ? { folder } : {}),
    ...(missingTiles > 0 ? { missingTiles } : {}),
    ...(transaction ? { transaction } : {})
  });

  if (viewState.telemetry) {
    scheduleTelemetry(runtime);
  }
}

/** Coalesces telemetry emissions triggered within the same task so at most one snapshot goes out per turn. */
function scheduleTelemetry(runtime: RuntimeState) {
  const { lifetime } = runtime;
  const viewState = runtime.view;
  if (!viewState.telemetry || viewState.telemetryPending) {
    return;
  }

  viewState.telemetryPending = true;
  queueMicrotask(() => {
    viewState.telemetryPending = false;
    if (!viewState.telemetry || !lifetime.active) {
      return;
    }

    postTelemetry(runtime);
  });
}

function postTelemetry(runtime: RuntimeState) {
  const { clock, document, post } = runtime;
  const viewState = runtime.view;
  const frameState = runtime.frame;
  const sendDebug = viewState.debug && clock.now() >= viewState.debugAt;
  if (sendDebug) {
    viewState.debugAt = clock.now() + 100;
  }

  const stats = frameState.renderer?.stats();
  const tileStore = runtime.save.tileStore;
  post({
    type: 'telemetry',
    ...(sendDebug
      ? { debugTiles: frameState.renderer?.debugTiles(document.layers) ?? [], debugPages: frameState.renderer?.debugPages(viewState.canvas) ?? [] }
      : {}),
    virtual: stats?.virtual,
    readback: stats?.readback,
    passTimings: stats?.passTimings,
    rasterDraws: { preview: stats?.previewTileDraws ?? 0, committed: stats?.sourceTileDraws ?? 0 },
    renderMs: frameState.renderMs,
    gpuBytes: stats?.gpuBytes ?? 0,
    storage: tileStore?.stats(),
    residentTiles: stats?.residentTiles ?? 0
  });
}

/** Names the failure class so a validation bug is not reported to the user as a disconnected device. */
function rendererFailureMessage(code: GpuError['code'], message: string) {
  if (code === 'validation') {
    return `The renderer stopped after a graphics validation error: ${message}`;
  }

  return message;
}
