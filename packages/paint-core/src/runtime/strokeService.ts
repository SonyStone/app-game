import { makeTimer } from '@solid-primitives/timer';
import { attempt } from '../asyncResult';
import type { Brush, Sample } from '../brush';
import type { BrushEngine, BrushSession, PaintModules } from '../composition/contracts';
import { createResourceSession } from '../composition/resourceSession';
import { nodeShows, type Layer } from '../document';
import { maskPlane } from '../gpu/maskPlane';
import { maskStrokeBrush, maskStrokeRefusal } from '../maskStroke';
import type { PaintRuntimeCommand } from '../protocol';
import { isSelected, type SelectionMask } from '../selectionMask';
import { withPrediction } from '../strokePrediction';
import { createReplacementProcessor } from '../strokeProcessors';
import type { Command, RuntimeContext } from './context';
import { paintTarget } from './paintTarget';
import type { createStorageService } from './storageService';
import type { createViewportService } from './viewportService';

type StrokeDependencies = {
  viewport: Pick<ReturnType<typeof createViewportService>,
    'renderer' | 'lost' | 'camera' | 'size' | 'dpr' | 'maskPaint' | 'draw' | 'scheduleDraw'>;
  storage: Pick<ReturnType<typeof createStorageService>, 'requireStore' | 'markUnsaved' | 'changed' | 'saved' | 'scheduleSave'>;
  selection: () => SelectionMask;
  dropPreview: () => void;
  resources: ReturnType<PaintModules['resources']>;
  featureData: () => Readonly<Record<string, unknown>>;
};

/** Owns input batching and the pinned engine, processor and resources for each active stroke. */
export function createStrokeService(
  { document, modules, post, enqueue, lifetime, failure, onCleanup }: RuntimeContext,
  { viewport, storage, selection, dropPreview, featureData, resources }: StrokeDependencies
) {
  const { draw, scheduleDraw } = viewport;
  const { changed } = storage;
  let liveTail = true;
  let adaptiveQuality = true;
  let strokeSession: BrushSession | undefined;
  /** Contact-time context, retained for deterministic stroke replacement. */
  let strokeStart: {
    engine: BrushEngine;
    context: Omit<Parameters<BrushEngine>[0], 'resources' | 'processor'>;
  } | undefined;
  let strokeReplaced = false;
  let replacing = false;
  let pendingReplace: Command<'replace-stroke'> | undefined;
  let pendingSamples: Command<'samples'> | undefined;
  let prediction: readonly Sample[] = [];
  let clearIdle: (() => void) | undefined;
  let idleGeneration = 0;
  let presentedAt = performance.now();
  let oldestInputTime: number | undefined;
  let processedInputTime: number | undefined;
  let receivedInputTime: number | undefined;

  onCleanup(stopIdle);

  return {
    /** Whether a stroke currently owns an engine session. */
    get drawing() { return strokeSession !== undefined; },
    batch, begin, samples, replace, end, cancel, abandonLostStroke, stopIdle, disposeSession,
    brushResources, brushCommand, setLiveTail, frameTiming, paintProgress,
    /** Releases the decoded brush cache after the stroke and renderer have released their pins. */
    disposeResources() { resources.dispose(); },
    setAdaptiveQuality(command: Command<'adaptive-quality'>) { adaptiveQuality = command.enabled; },
    didPresent() { presentedAt = performance.now(); }
  }

  /** Coalesces consecutive waiting input packets without dropping real samples or crossing a queued command. */
  function batch(command: PaintRuntimeCommand): PaintRuntimeCommand | undefined {
    if ((command.type === 'begin' || command.type === 'samples') && command.samples.length) {
      receivedInputTime = command.samples.at(-1)?.time;
    }

    if (command.type === 'samples' && pendingSamples) {
      for (const sample of command.samples) {
        pendingSamples.samples.push(sample);
      }

      if (command.predicted) {
        pendingSamples.predicted = command.predicted;
      }

      return;
    }

    // Only the latest of consecutive waiting replacements matters.
    if (command.type === 'replace-stroke' && pendingReplace) {
      pendingReplace.samples = command.samples;
      return;
    }

    if (command.type === 'replace-stroke') {
      command = { ...command };
      pendingReplace = command;
    } else {
      pendingReplace = undefined;
    }

    // Later packets append to this batch, so it must not share the caller's array.
    if (command.type === 'samples') {
      command = { ...command, samples: [...command.samples] };
      pendingSamples = command;
    } else {
      pendingSamples = undefined;
    }

    return command;
  }

  /** Takes the same input timestamps the frame would have reported before the next draw. */
  function frameTiming(renderMs: number) {
    const timing = { processedInputTime, receivedInputTime, oldestInputTime, renderMs };
    oldestInputTime = undefined;
    return timing;
  }

  /** One pointer segment may contain hundreds of dabs. Present between whole dabs without re-entering the queue. */
  async function paintProgress() {
    if (strokeSession && !replacing && lifetime.active && !viewport.lost && performance.now() - presentedAt >= progressFrameInterval) {
      await draw();
    }
  }

  async function begin(command: Command<'begin'>) {
    processedInputTime = undefined;
    prediction = [];
    // A stroke needs a target that shows, a raster layer's pixels or a mask; otherwise it is ignored, and the
    // editor reads why from `activePaintable`. A tool that cannot paint a mask throws, telling the user.
    const resolved = viewport.renderer && !viewport.lost ? strokeTarget(command.brush, command.modifiers) : undefined;
    if (!viewport.renderer || !resolved) {
      return;
    }
    const { layer: target, brush } = resolved;
    await end();
    // Strokes paint over the layer's own resident tiles.
    dropPreview();
    const engineId = brush.engine?.id ?? modules.selectEngine(brush);
    const processorId = modules.selectProcessor(brush);
    const engine = Object.hasOwn(modules.engines, engineId) ? modules.engines[engineId] : undefined;
    const processor = Object.hasOwn(modules.processors, processorId)
      ? modules.processors[processorId]
      : undefined;
    if (!engine) {
      throw new Error(`Brush engine "${engineId}" is not registered.`);
    }
    if (!processor) {
      throw new Error(`Stroke processor "${processorId}" is not registered.`);
    }
    // A stroke paints only inside the selection, when there is one.
    const mask = selection();
    viewport.renderer.clipStroke(isSelected(mask) ? mask : undefined);
    const strokeRenderer = modules.features.reduce(
      (decorated, feature) =>
        feature.decorateStroke?.({ data: featureData()[feature.id], brush, renderer: decorated }) ??
        decorated,
      viewport.renderer
    );
    const { camera, size, dpr } = viewport;
    const zoom = command.zoom ?? camera.zoom;
    strokeStart = {
      engine,
      context: {
        settings: brush.engine?.settings,
        brush,
        layer: target,
        layers: document.layers,
        historySource: document.historySourceLayer(target.id),
        modifiers: command.modifiers,
        view: { zoom, angle: camera.angle, mirrored: camera.mirrored },
        adaptiveQuality,
        lod: viewport.renderer.brushLod?.(document.layers, target, camera, size, dpr) ?? 0,
        seed: crypto.getRandomValues(new Uint32Array(1))[0]!,
        renderer: strokeRenderer
      }
    };
    strokeReplaced = false;
    const start = strokeStart;
    strokeSession = createResourceSession(resources, (resources) =>
      start.engine({
        ...start.context,
        resources,
        processor: withPrediction(processor(brush, zoom), () => prediction)
      })
    );
    storage.markUnsaved();
    await addSamples(command.samples);
    // Present contact before a queued release can start readback/overview preparation.
    // Movement also presents directly, with pending packets batched behind GPU completion.
    await draw();
  }

  async function samples(command: Command<'samples'>) {
    if (pendingSamples === command) {
      pendingSamples = undefined;
    }

    if (command.predicted) {
      prediction = command.predicted;
    }

    if (strokeSession && viewport.renderer && !viewport.lost) {
      await addSamples(command.samples);
      await draw();
    }
  }

  async function replace(command: Command<'replace-stroke'>) {
    if (pendingReplace === command) {
      pendingReplace = undefined;
    }

    if (strokeSession && strokeStart && viewport.renderer && !viewport.lost) {
      await replaceStroke(strokeStart, command.samples);
      await draw();
    }
  }

  /** Finishes the stroke and commits its immutable tiles before notifying the rest of the runtime. */
  async function end() {
    stopIdle();
    if (!strokeSession || !viewport.renderer) {
      return;
    }
    try {
      // Readback can fail before commit. Discard that preview and release the strokeSession too,
      // otherwise every later begin/save retries the same rejected stroke.
      const changes = await strokeSession.finish();
      document.commit(changes);
      document.persist(storage.requireStore().capture);
      await viewport.renderer.prepareOverview(document.layers);
    } catch (error) {
      const cancellation = await attempt(() => strokeSession?.cancel());
      if (!cancellation.ok) {
        failure(cancellation.error);
      }
      viewport.renderer.reset();
      changed();
      throw error;
    } finally {
      strokeSession = undefined;
    }
    changed();
  }

  /** Discards the stroke and resumes any checkpoint that was waiting on it. */
  function cancel() {
    stopIdle();
    try {
      strokeSession?.cancel();
    } finally {
      strokeSession = undefined;
    }
    if (!storage.saved) {
      storage.scheduleSave();
    }
    scheduleDraw();
  }

  /** GPU loss cancels after the in-flight command returns, without scheduling work on the lost renderer. */
  function abandonLostStroke() {
    const abandoned = strokeSession;
    strokeSession = undefined;
    abandoned?.cancel();
  }

  /** Releases the active stroke's pins before the renderer is destroyed. */
  function disposeSession() {
    try {
      strokeSession?.cancel();
    } finally {
      strokeSession = undefined;
    }
  }

  function setLiveTail(command: Command<'live-tail'>) {
    liveTail = command.enabled;
    updatePreview();
    scheduleDraw();
  }

  async function brushResources(command: Command<'brush-resources'>) {
    const result = await attempt(() => {
      const evicted = command.action === 'put' ? resources.put(command.resource) : [];
      if (command.action === 'delete') {
        resources.delete(command.id);
      }
      return { evicted, stats: resources.stats() };
    });
    post({
      type: 'brush-resources',
      requestId: command.requestId,
      result: result.ok ? result : { ok: false, error: result.error.message }
    });
  }

  async function brushCommand(command: Command<'brush-command'>) {
    const result = await attempt(async () => {
      const { renderer, lost } = viewport;
      if (!renderer || lost) {
        throw new Error('The drawing engine is not ready.');
      }
      if (strokeSession) {
        throw new Error('Lift the pen before changing the brush load.');
      }
      const id = command.brush.engine?.id ?? modules.selectEngine(command.brush);
      const engine = Object.hasOwn(modules.engines, id) ? modules.engines[id] : undefined;
      if (!engine?.command) {
        throw new Error(`Brush engine "${id}" does not support commands.`);
      }
      const layer = paintTarget(document);
      const scope = resources.open();
      try {
        await engine.command({
          resources: scope,
          renderer,
          brush: command.brush,
          settings: command.brush.engine?.settings,
          layer,
          layers: document.layers,
          command: command.command
        });
      } finally {
        scope.release();
      }
    });
    post({
      type: 'brush-command',
      requestId: command.requestId,
      result: result.ok ? result : { ok: false, error: result.error.message }
    });
  }

  function stopIdle() {
    idleGeneration++;
    clearIdle?.();
    clearIdle = undefined;
  }

  /**
   * What a stroke beginning now paints, pinned for the whole stroke: the active raster layer's pixels with `brush` as
   * it is, or the active mask's plane (`maskPlane`) with `brush` painting the `mask-paint` goal, Reveal or Hide (see
   * `maskStrokeBrush`). Undefined when the target does not show or nothing can be painted; throws, changing nothing,
   * for a tool that cannot paint a mask (`maskStrokeRefusal`).
   */
  function strokeTarget(brush: Brush, modifiers: Extract<PaintRuntimeCommand, { type: 'begin' }>['modifiers']) {
    const target = document.activeTarget;
    if (target.type === 'pixels') {
      const layer = document.activeLayer;
      return layer?.visible ? { layer: layer as Layer, brush } : undefined;
    }

    const mask = document.activeMask;
    if (target.type !== 'mask' || !mask || !nodeShows(document.nodes, document.activeId)) {
      return undefined;
    }
    const refusal = maskStrokeRefusal(brush, modifiers, modules.selectEngine(brush));
    if (refusal) {
      throw new Error(refusal);
    }
    return { layer: maskPlane(mask) as Layer, brush: maskStrokeBrush(brush, mask, viewport.maskPaint === 'reveal' ? 255 : 0) };
  }

  /** Drops a stroke whose engine failed; the session already cancelled itself and released its pins. */
  function abandonStroke() {
    strokeSession = undefined;
    viewport.renderer?.reset();
    changed();
  }

  function updatePreview() {
    try {
      strokeSession?.preview(liveTail);
    } catch (error) {
      abandonStroke();
      throw error;
    }
  }

  async function addSamples(samples: Parameters<BrushSession['add']>[0]) {
    stopIdle();
    try {
      // Backpressure can merge many pointer packets. Present progress between
      // bounded chunks instead of hiding the whole stroke until that backlog ends.
      presentedAt = performance.now();
      for (let offset = 0; offset < samples.length; offset += 16) {
        oldestInputTime ??= samples[offset]?.time;
        await strokeSession?.add(samples.slice(offset, offset + 16));
        processedInputTime = samples[Math.min(samples.length, offset + 16) - 1]?.time;
        if (!replacing && offset + 16 < samples.length && performance.now() - presentedAt >= progressFrameInterval) {
          strokeSession?.preview(liveTail);
          await draw();
          presentedAt = performance.now();
        }
      }
      strokeSession?.preview(liveTail);
      scheduleIdle();
    } catch (error) {
      abandonStroke();
      throw error;
    }
  }

  /** At most one idle operation is queued. Input/end invalidates even a timer already waiting in the GPU queue. */
  function scheduleIdle(previousTime = performance.now()) {
    const session = strokeSession;
    if (!session?.idle || strokeReplaced || !lifetime.active || viewport.lost) {
      return;
    }
    const generation = idleGeneration;
    clearIdle = makeTimer(
      () => {
        clearIdle = undefined;
        enqueue(async () => {
          if (generation !== idleGeneration || strokeSession !== session || viewport.lost) {
            return;
          }
          const now = performance.now();
          try {
            if (!(await session.idle!(now - previousTime))) {
              return;
            }
            if (generation !== idleGeneration || strokeSession !== session || viewport.lost) {
              return;
            }
            session.preview(liveTail);
            await draw();
            scheduleIdle(now);
          } catch (error) {
            stopIdle();
            abandonStroke();
            throw error;
          }
        });
      },
      16,
      setTimeout
    );
  }

  /**
   * Discards the current stroke's pixels and paints `samples` with a new session of the same engine and context,
   * bypassing smoothing; see the `replace-stroke` command. The prediction shown ahead of the old stroke goes with it.
   * Nothing is presented in between, so the old stroke does not flash away.
   */
  async function replaceStroke(start: NonNullable<typeof strokeStart>, samples: Parameters<BrushSession['add']>[0]) {
    stopIdle();
    prediction = [];
    const previous = strokeSession;
    strokeSession = undefined;
    previous?.cancel();
    strokeReplaced = true;
    replacing = true;
    try {
      strokeSession = createResourceSession(resources, (resources) =>
        start.engine({ ...start.context, resources, processor: createReplacementProcessor() })
      );
      await addSamples(samples);
    } finally {
      replacing = false;
    }
  }
}

/** At most 60 intermediate redraws per second; first contact and packet completion still present immediately. */
const progressFrameInterval = 16;
