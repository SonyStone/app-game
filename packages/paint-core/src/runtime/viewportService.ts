import { attempt } from '../asyncResult';
import { screenToWorld } from '../camera';
import { averageOpaque, defaultColorSample, sampleLayer, type PickedColor } from '../colorSample';
import { layersAt } from '../layersAt';
import { layersInRect, layersInView } from '../layersInView';
import type { CanvasTargetValue } from '../composition/contracts';
import type { PaintRendererOptions } from '../gpu/renderer';
import type { RenderGraphSnapshot } from '../gpu/renderGraph';
import type { GpuError } from '@app-game/solid-gpu/errors';
import type { Command } from './context';
import { attach as attachEdit, dropStalePreview, shownLayers } from './editService';
import { attach as attachSelection, framePresented } from './selectionService';
import { reportedFeatures } from './drawingState';
import { requireStore, saveStatus, type PrimarySubmission, type RuntimeState } from './runtimeState';
import type { RuntimeInitialState } from './middleware';
import type { PhaseEffects } from './phaseWork';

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

/** Sets startup canvas and diagnostics at ingress, before any immediate controls from the same turn. */
export function initialize(runtime: Pick<RuntimeState, 'view'>, command: Command<'init'>) {
  const viewState = runtime.view;
  viewState.diagnostics = command.diagnostics ?? false;
  viewState.telemetry = command.telemetry ?? false;
  viewState.canvas = command.canvas;
  viewState.size = command.size;
  viewState.dpr = command.dpr;
}

/** Restores the baseline camera and recorded view controls before renderer startup. */
export function restoreView({ view }: Pick<RuntimeState, 'view'>, camera: RuntimeInitialState['camera'], controls?: NonNullable<RuntimeInitialState['controls']>['viewport']) {
  view.camera = camera;
  if (controls) {
    view.pixelView = { smooth: controls.pixelView.smooth, grid: controls.pixelView.grid };
    view.maskOverlay = controls.maskOverlay;
    view.maskPaint = controls.maskPaint;
  }
}

/** A running renderer takes view updates immediately, even while the command queue is busy. */
export function immediateView(runtime: Pick<RuntimeState, 'emit' | 'frame' | 'view'>, command: Command<'view'>) {
  const frameState = runtime.frame;
  if (!frameState.renderer) {
    return false;
  }

  view(runtime, command);
  return true;
}

/** Applies navigation and dirties the frame, also debouncing camera persistence when the camera changed. */
export function view(runtime: Pick<RuntimeState, 'emit' | 'view'>, command: Command<'view'>) {
  const viewState = runtime.view;
  const { camera: next } = command;
  const moved =
    viewState.camera.x !== next.x || viewState.camera.y !== next.y || viewState.camera.zoom !== next.zoom ||
    viewState.camera.angle !== next.angle || viewState.camera.mirrored !== next.mirrored;
  viewState.camera = next;
  viewState.size = command.size;
  viewState.dpr = command.dpr;
  runtime.emit({ frameDirty: true, viewChanged: moved ? true : undefined });
}

/** Toggles the active mask overlay and reports the control immediately. */
export function setMaskOverlay(runtime: Pick<RuntimeState, 'emit' | 'view'>, command: Command<'mask-overlay'>) {
  const viewState = runtime.view;
  viewState.maskOverlay = command.enabled;
  runtime.emit({ statusChanged: true, frameDirty: true });
}

type StatusRuntime = Pick<
  RuntimeState,
  | 'clock' | 'document' | 'frame' | 'lifetime' | 'modules' | 'post' | 'save' | 'stroke'
  | 'transactions' | 'view'
>;

/** Changes the goal captured by the next mask stroke and reports it immediately. */
export function setMaskPaint(runtime: StatusRuntime, command: Command<'mask-paint'>) {
  const viewState = runtime.view;
  viewState.maskPaint = command.paint;
  status(runtime);
}

/** Replaces the watched document rectangles and publishes their layer membership. */
export function watchRegions(runtime: StatusRuntime, command: Command<'watch-regions'>) {
  const viewState = runtime.view;
  viewState.watched = { regions: command.regions, revision: -1, layers: {} };
  status(runtime);
}

/** Controls whether completed GPU fences post frame timing events. */
export function setDiagnostics(runtime: Pick<RuntimeState, 'view'>, command: Command<'diagnostics'>) {
  const viewState = runtime.view;
  viewState.diagnostics = command.enabled;
}

type TelemetryRuntime = Pick<RuntimeState, 'clock' | 'document' | 'frame' | 'post' | 'save' | 'view'>;

/**
 * Enables or disables on-demand telemetry; turning it on publishes a coalesced snapshot once ready. The render graph
 * costs a snapshot per frame, so it is built only while the command's `renderGraph` flag, which stays as last set
 * when omitted, has armed it in a debug build.
 */
export function setTelemetry(runtime: TelemetryRuntime & Pick<RuntimeState, 'emit' | 'middleware' | 'lifetime'>, command: Command<'telemetry'>) {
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
      runtime.emit({ frameDirty: true });
    }
  }
}

function configurePassTiming(runtime: TelemetryRuntime & Pick<RuntimeState, 'middleware' | 'lifetime'>) {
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

/** Changes tile diagnostics and resets the throttle for the next telemetry snapshot. */
export function setDebug(runtime: StatusRuntime, command: Command<'debug'>) {
  const viewState = runtime.view;
  viewState.debug = command.enabled;
  viewState.debugAt = 0;
  status(runtime);
}

/** Applies pixel sampling and grid controls to the renderer and invalidates the frame. */
export function setPixelView(runtime: Pick<RuntimeState, 'emit' | 'frame' | 'view'>, command: Command<'pixel-view'>) {
  const viewState = runtime.view;
  const frameState = runtime.frame;
  viewState.pixelView = { smooth: command.smooth, grid: command.grid };
  frameState.renderer?.setPixelView(viewState.pixelView);
  runtime.emit({ frameDirty: true });
}

/** Serializes reactive attachment with input/GPU work. Removing a target releases only its view resources. */
export function setTarget(runtime: Pick<RuntimeState, 'enqueue'>, id: string, value: CanvasTargetValue | undefined) {
  const target = value ? { ...value, camera: { ...value.camera }, size: { ...value.size } } : undefined;
  runtime.enqueue({ kind: 'target', id, target });
}

/** Applies one queued target attachment or removal. */
export function applyTarget(runtime: Pick<RuntimeState, 'emit' | 'frame' | 'save' | 'view'>, id: string, target: CanvasTargetValue | undefined) {
  const viewState = runtime.view;
  const frameState = runtime.frame;
  if (
    target &&
    ((id !== 'main' && viewState.primaryAttached && target.canvas === viewState.canvas) ||
      [...viewState.targets].some(([otherId, other]) => otherId !== id && other.canvas === target.canvas))
  ) {
    throw new Error('A canvas cannot be attached to two targets.');
  }
  let moved = false;
  if (id === 'main') {
    if (viewState.canvas && viewState.canvas !== target?.canvas) {
      frameState.renderer?.releaseTarget(viewState.canvas);
    }
    viewState.primaryAttached = !!target;
    if (target) {
      moved = JSON.stringify(viewState.camera) !== JSON.stringify(target.camera);
      viewState.canvas = target.canvas;
      viewState.camera = target.camera;
      viewState.size = target.size;
      viewState.dpr = target.dpr;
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
  runtime.emit({ frameDirty: true, viewChanged: moved && runtime.save.tileStore ? true : undefined });
}

type ApplyCompositionEffectsRuntime = StatusRuntime & Pick<RuntimeState, 'emit'>;

/** Applies viewport changes and publishes state before persistence clocks or document observers run. */
export function applyCompositionEffects(runtime: ApplyCompositionEffectsRuntime, effects: PhaseEffects) {
  if (effects.blendingChanged) {
    syncBlending(runtime);
  }
  if (effects.camera !== undefined) {
    runtime.view.camera = effects.camera;
  }
  if (effects.maskOverlay !== undefined) {
    runtime.view.maskOverlay = effects.maskOverlay;
  }
  if (effects.statusChanged) {
    status(runtime);
  }
  if (effects.frameDirty) {
    markFrameDirty(runtime);
  }
}

/** Applies the blending mode before a commit's status event, preserving its early redraw registration. */
function syncBlending(runtime: Pick<RuntimeState, 'document' | 'emit' | 'frame' | 'view'>) {
  const { document } = runtime;
  const frameState = runtime.frame;
  const viewState = runtime.view;
  if (frameState.renderer && viewState.rendererLinear !== document.linearBlending()) {
    viewState.rendererLinear = document.linearBlending();
    frameState.renderer.setLinearBlending(viewState.rendererLinear);
    runtime.emit({ frameDirty: true });
  }
}

type DrawRuntime = StatusRuntime & Pick<RuntimeState, 'batch' | 'edit' | 'failure' | 'runClock' | 'selection'>;

/**
 * Presents the primary frame before secondary targets and keeps at most two frames on their way. A frame cut short by
 * device loss ends quietly, since the loss itself was reported; an exact frame still fails, as its caller reads it back.
 */
export async function draw(runtime: DrawRuntime, exact = false) {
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
  const lossReported = () => frameState.lost || epoch !== frameState.rendererEpoch;
  const primary: PrimarySubmission | undefined = viewState.primaryAttached && lifecycle?.needsPresentation
    ? { canvas: viewState.canvas!, revision, epoch }
    : undefined;
  if (viewState.primaryAttached) {
    frameState.primarySubmission = primary;
    try {
      await frameRenderer.render(layers, viewState.camera, viewState.size, viewState.dpr, exact, viewState.canvas);
    } catch (error) {
      lifecycle?.noPresentation(frameState.lost ? 'device-lost' : 'failed', revision);
      if (!exact && lossReported()) {
        return;
      }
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
  const timing = {
    processedInputTime: runtime.stroke.processedInputTime,
    receivedInputTime: runtime.batch.receivedInputTime,
    oldestInputTime: frameState.oldestInputTime,
    renderMs: frameState.renderMs
  };
  frameState.oldestInputTime = undefined;
  const completion = attempt(async () => {
    await (primaryOnly && primary?.fence ? primary.fence : frameRenderer.submitted());
    if (viewState.diagnostics && lifetime.active && frameState.rendererEpoch === epoch && frameState.renderer === frameRenderer) {
      post({ type: 'frame', ...timing, queueWaitMs: clock.now() - waitStart });
    }
  });
  // While drawing, and while frames follow each other as in a pan or a slider's drag, prepare the next frame while
  // this one runs on GPU. Waiting for the preceding fence caps this at two frames; a lone or exact draw drains both.
  // Besides the time saved, a tablet slows its processors down when the CPU and the GPU take turns idling.
  const drawing = runtime.stroke.strokeSession !== undefined;
  const pipelined = !exact && (drawing || start - frameState.presentedAt < successiveFrameMs);
  const ready = pipelined ? frameState.previousFrame : completion;
  frameState.previousFrame = completion;
  if (pipelined) {
    // The next frame reports this one's failure as it waits for it; the last frame of a movement has no next.
    void completion.then((result) => {
      if (!result.ok && frameState.previousFrame === completion) {
        frameState.previousFrame = undefined;
        if (!lossReported()) {
          failure(result.error, false, undefined, true);
        }
      }
    });
  }

  if (ready) {
    const result = await ready;
    if (!result.ok) {
      if (!exact && lossReported()) {
        return;
      }
      throw result.error;
    }
  }
  frameState.presentedAt = clock.now();
  if (drawing && pipelined) {
    runtime.stroke.frameBudget?.presented(frameState.presentedAt - waitStart);
  }

  if (!exact) {
    framePresented(runtime, frameState.renderer, frameState.lost);
  }
}

/** A frame starting this soon after the one before belongs to the same movement. */
const successiveFrameMs = 100;

type FrameSchedule = Pick<RuntimeState, 'clock' | 'enqueue' | 'frame' | 'lifetime'>;

function scheduleDraw(runtime: FrameSchedule) {
  markFrameDirty(runtime);
  armRedraw(runtime);
}

/** Invalidates composition in the current tick. The queue will coalesce changes into one frame. */
function markFrameDirty({ frame, lifetime }: Pick<RuntimeState, 'frame' | 'lifetime'>) {
  if (lifetime.active) {
    frame.redraw = true;
  }
}

/** Arms the render clock after persistence has kept its original timer registration point. */
export function armRedraw({ clock, enqueue, frame, lifetime }: FrameSchedule) {
  if (!lifetime.active || !frame.redraw || frame.renderTimer !== undefined) {
    return;
  }

  frame.renderTimer = clock.setTimeout(() => enqueue({ kind: 'redraw' }), 0);
}

type RedrawRuntime = DrawRuntime & Pick<RuntimeState, 'enqueue'>;

/** Drains the dirty frame and rearms its timer if a newer view arrived during submission. */
export async function redraw(runtime: RedrawRuntime) {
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
export function flushDraw(runtime: DrawRuntime) {
  runtime.frame.redraw = false;
  return draw(runtime);
}

/**
 * Extends hover warmup immediately, even when a frame is waiting in the queue. Mobile GPUs such as the
 * MovinkPad's Adreno clock down after about 200 ms idle. Keeping frames in flight avoids a slow first dab.
 */
export function warmGpu(runtime: FrameSchedule) {
  const { clock, frame } = runtime;
  frame.warmUntil = clock.now() + warmWindowMs;
  if (!frame.warming) {
    frame.warming = true;
    warmDue(runtime);
  }
}

/** Draws one idle warmup frame and keeps at most one warmup tick outstanding. */
export async function warmFrame(runtime: RedrawRuntime) {
  const { clock, frame, stroke } = runtime;
  try {
    if (!stroke.strokeSession && frame.renderer && !frame.lost) {
      frame.renderer.invalidateView();
      await draw(runtime);
    }
  } finally {
    frame.warmTimer = clock.setTimeout(() => warmDue(runtime), warmIntervalMs);
  }
}

function warmDue(runtime: FrameSchedule) {
  const { clock, frame, lifetime } = runtime;
  frame.warmTimer = undefined;
  if (!lifetime.active || clock.now() >= frame.warmUntil) {
    frame.warming = false;
    return;
  }

  runtime.enqueue({ kind: 'warm-frame' });
}

/** Stops viewport clocks before releasing the renderer. */
export function stopFrames({ clock, frame, view }: Pick<RuntimeState, 'clock' | 'frame' | 'view'>) {
  clock.clearTimeout(frame.renderTimer);
  clock.clearTimeout(frame.warmTimer);
  view.telemetryPending = false;
}

type RendererRuntime = Pick<
  RuntimeState,
  | 'clock' | 'document' | 'edit' | 'emit' | 'enqueue' | 'failure' | 'frame' | 'lifetime'
  | 'middleware' | 'modules' | 'post' | 'save' | 'selection' | 'transactions' | 'view'
>;

/** Creates a new renderer epoch, prepares its overview and fences the initial checkpoint before reporting readiness. */
export async function startRenderer(runtime: RendererRuntime, boundaries: {
  paintProgress: NonNullable<PaintRendererOptions['onPaintProgress']>;
  beforeLossReport: () => void;
  checkpointPrepared: () => Promise<void>;
}) {
  const { document, failure, lifetime, modules } = runtime;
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
      onPaintProgress: boundaries.paintProgress,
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
      await boundaries.checkpointPrepared();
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
    boundaries.beforeLossReport();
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
function primaryPresented({ frame, transactions }: Pick<RuntimeState, 'frame' | 'transactions'>, submission: PrimarySubmission) {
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

/** Samples the current layer or primary presentation, waiting for an exact frame when requested. */
export async function pickColor(runtime: DrawRuntime, command: Command<'pick-color'>) {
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

/** Lists the layers painted within a pen's reach of a point of the canvas, as the drawing was last committed. */
export async function findLayers(runtime: DrawRuntime, command: Command<'layers-at'>) {
  const { camera, size } = runtime.view;
  const result = await attempt(() => {
    const { x, y } = screenToWorld(command.point, camera, size);
    const reach = penReach / camera.zoom;
    return layersAt(
      runtime.document.nodes,
      { left: x - reach, top: y - reach, width: 2 * reach, height: 2 * reach },
      requireStore(runtime).read
    );
  });
  runtime.post({
    type: 'layers-found',
    requestId: command.requestId,
    result: result.ok ? result : { ok: false, error: result.error.message }
  });
}

/** CSS pixels around a point that count as the point: a thin line is hard to hit exactly. */
const penReach = 3;

/** Publishes a state snapshot before a dependent reply or secondary target submission. */
export function status(runtime: StatusRuntime) {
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
function scheduleTelemetry(runtime: TelemetryRuntime & Pick<RuntimeState, 'lifetime'>) {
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

function postTelemetry(runtime: TelemetryRuntime) {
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

const warmWindowMs = 400;
const warmIntervalMs = 16;

/** Names the failure class so a validation bug is not reported to the user as a disconnected device. */
function rendererFailureMessage(code: GpuError['code'], message: string) {
  if (code === 'validation') {
    return `The renderer stopped after a graphics validation error: ${message}`;
  }

  return message;
}
