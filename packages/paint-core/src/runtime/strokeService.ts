import { attempt } from '../asyncResult';
import type { Brush, Sample } from '../brush';
import { brushStrokeRenderer } from '../composition/brushStrokeRenderer';
import type { BrushEngine, BrushSession, PaintModules } from '../composition/contracts';
import { createResourceSession } from '../composition/resourceSession';
import { nodeShows, type Layer } from '../document';
import { maskPlane } from '../gpu/maskPlane';
import { maskStrokeBrush, maskStrokeRefusal } from '../maskStroke';
import { paintDebugEnabled } from '../paintDebugEnabled';
import type { PaintRuntimeCommand, StrokeResolution } from '../protocol';
import { isSelected, type SelectionMask } from '../selectionMask';
import { withPrediction } from '../strokePrediction';
import { createReplacementProcessor } from '../strokeProcessors';
import type { Command, RuntimeContext } from './context';
import { paintTarget } from './paintTarget';
import type { createStorageService } from './storageService';
import type { createViewportService } from './viewportService';
import type { EditInterrupt } from '../operations/modalPolicy';
import type { EditTransaction } from './transactions';

type StrokeDependencies = {
  viewport: Pick<ReturnType<typeof createViewportService>,
    'renderer' | 'lost' | 'camera' | 'size' | 'dpr' | 'maskPaint' | 'draw' | 'scheduleDraw'>;
  storage: Pick<ReturnType<typeof createStorageService>, 'requireStore' | 'markUnsaved' | 'changed' | 'saved' | 'scheduleSave'>;
  selection: () => SelectionMask;
  resources: ReturnType<PaintModules['resources']>;
  featureData: () => Readonly<Record<string, unknown>>;
  debugEnabled?: () => boolean;
  intentReplay?: boolean;
  recordStroke?: (seed: number, lod: number) => void;
  drawProgress?: (draw: boolean) => boolean;
};

/** Owns input batching and the pinned engine, processor and resources for each active stroke. */
export function createStrokeService(
  { document, modules, post, enqueue, lifetime, failure, onCleanup, transactions, clock, strokeIdle }: RuntimeContext,
  { viewport, storage, selection, featureData, resources, debugEnabled, intentReplay, recordStroke, drawProgress }: StrokeDependencies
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
    resolution?: StrokeResolution;
  } | undefined;
  let strokeReplaced = false;
  let replacing = false;
  let pendingReplace: Command<'replace-stroke'> | undefined;
  let pendingSamples: Command<'samples'> | undefined;
  let prediction: readonly Sample[] = [];
  const idleClock = strokeIdle ?? clock;
  let idleTimer: ReturnType<typeof clock.setTimeout> | undefined;
  let idleGeneration = 0;
  let presentedAt = clock.now();
  let oldestInputTime: number | undefined;
  let processedInputTime: number | undefined;
  let receivedInputTime: number | undefined;
  const resourceOrder = paintDebugEnabled ? new Set<string>() : undefined;
  const trackedResources = paintDebugEnabled ? { ...resources, open: openTrackedResources } : resources;

  onCleanup(stopIdle);

  return {
    /** Whether a stroke currently owns an engine session. */
    get drawing() { return strokeSession !== undefined; },
    batch, begin, samples, replace, stopIdle,
    brushResources, brushCommand, setLiveTail, frameTiming, paintProgress,
    /** Releases the decoded brush cache after the stroke and renderer have released their pins. */
    disposeResources() { resources.dispose(); },
    setAdaptiveQuality(command: Command<'adaptive-quality'>) { adaptiveQuality = command.enabled; },
    didPresent() { presentedAt = clock.now(); },
    intentControls,
    restoreIntentControls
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
    if (strokeSession && !replacing && lifetime.active && !viewport.lost && wantsProgress()) {
      await draw();
    }
  }

  function begin(command: Command<'begin'>) {
    return transactions.run('stroke', (op) => startStroke(command, op));
  }

  async function startStroke(command: Command<'begin'>, op: EditTransaction) {
    processedInputTime = undefined;
    prediction = [];
    // A stroke needs a target that shows, a raster layer's pixels or a mask; otherwise it is ignored, and the
    // editor reads why from `activePaintable`. A tool that cannot paint a mask throws, telling the user.
    const resolved = viewport.renderer && !viewport.lost ? strokeTarget(command.brush, command.modifiers) : undefined;
    if (!viewport.renderer || !resolved) {
      op.complete('rejected', [], 'There is no visible paint target on a ready renderer.');
      return;
    }
    const { layer: target, brush } = resolved;
    await transactions.interrupt('begin');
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
      brushStrokeRenderer(viewport.renderer)
    );
    let resolvedStroke: StrokeResolution | undefined;
    const observedRenderer =
      paintDebugEnabled && debugEnabled?.()
        ? {
            ...brushStrokeRenderer(strokeRenderer),
            begin(
              layer: Parameters<typeof strokeRenderer.begin>[0],
              beginBrush: Parameters<typeof strokeRenderer.begin>[1],
              solverId?: Parameters<typeof strokeRenderer.begin>[2],
              settings?: Parameters<typeof strokeRenderer.begin>[3],
              firstUse?: Parameters<typeof strokeRenderer.begin>[4]
            ) {
              // Annotated only once the renderer accepted the solver: a begin that throws never entered the registry.
              const started = strokeRenderer.begin(layer, beginBrush, solverId, settings, firstUse);
              const resourceId = extractStrokeResourceId(settings);
              resolvedStroke = {
                engineId,
                solverId: solverId ?? 'round',
                ...(resourceId !== undefined ? { resourceId } : {})
              };
              op.annotate?.({ stroke: resolvedStroke });
              return started;
            }
          }
        : strokeRenderer;
    const { camera, size, dpr } = viewport;
    const zoom = command.zoom ?? camera.zoom;
    const lod = (intentReplay ? command.lod : undefined) ??
      viewport.renderer.brushLod?.(document.layers, target, camera, size, dpr) ?? 0;
    const seed = command.seed ?? crypto.getRandomValues(new Uint32Array(1))[0]!;
    recordStroke?.(seed, lod);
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
        lod,
        seed,
        renderer: strokeRenderer
      }
    };
    strokeReplaced = false;
    const start = strokeStart;
    strokeSession = createResourceSession(debugEnabled?.() ? trackedResources : resources, (resources) =>
      start.engine({
        ...start.context,
        renderer: observedRenderer,
        resources,
        processor: withPrediction(processor(brush, zoom), () => prediction)
      })
    );
    if (paintDebugEnabled && resolvedStroke) {
      start.resolution = resolvedStroke;
    }
    activateStroke(op);
    storage.markUnsaved();
    try {
      await addSamples(command.samples);
      // Present contact before a queued release can start readback/overview preparation.
      await draw();
    } catch (error) {
      await transactions.interrupt('cancel');
      throw error;
    }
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
      const start = strokeStart;
      await transactions.run('stroke', async (op) => {
        await transactions.interrupt('replace-stroke');
        await replaceStroke(start, command.samples, op);
        try {
          await draw();
        } catch (error) {
          await transactions.interrupt('cancel');
          throw error;
        }
      });
    }
  }

  function activateStroke(op: EditTransaction) {
    transactions.activate(op, { commit: (reason) => finishStroke(op, reason), rollback: rollbackStroke });
  }

  /** Finishes the stroke and commits its immutable tiles before notifying the rest of the runtime. */
  async function finishStroke(op: EditTransaction, reason: EditInterrupt) {
    stopIdle();
    if (!strokeSession || !viewport.renderer) {
      return;
    }
    try {
      // Readback can fail before commit. Discard that preview and release the strokeSession too,
      // otherwise every later begin/save retries the same rejected stroke.
      const changes = await strokeSession.finish();
      document.commit(changes);
      try {
        document.persist(storage.requireStore().capture);
      } finally {
        if (changes.length) {
          op.complete('committed', [...new Set(changes.map(({ layerId }) => layerId))], reason);
        } else {
          op.skip();
        }
      }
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

  /** Releases the pinned session. Only an ordinary cancellation wakes saves and the renderer. */
  function rollbackStroke(reason: EditInterrupt) {
    stopIdle();
    const abandoned = strokeSession;
    strokeSession = undefined;
    abandoned?.cancel();
    if (reason === 'stroke-failed') {
      viewport.renderer?.reset();
      changed();
      return;
    }

    if (reason === 'gpu-loss' || reason === 'terminate' || reason === 'replace-stroke') {
      return;
    }

    if (!storage.saved) {
      storage.scheduleSave();
    }
    scheduleDraw();
  }

  async function setLiveTail(command: Command<'live-tail'>) {
    liveTail = command.enabled;
    try {
      strokeSession?.preview(liveTail);
    } catch (error) {
      await transactions.interrupt('stroke-failed');
      throw error;
    }
    scheduleDraw();
  }

  async function brushResources(command: Command<'brush-resources'>) {
    const result = await attempt(() => {
      const evicted = command.action === 'put' ? resources.put(command.resource) : [];
      if (command.action === 'delete') {
        resources.delete(command.id);
        resourceOrder?.delete(command.id);
      } else if (command.action === 'put' && debugEnabled?.()) {
        for (const id of evicted) {
          resourceOrder?.delete(id);
        }
        resourceOrder?.add(command.resource.id);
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
    const result = await attempt(() => transactions.run('edit', async (op) => {
      const { renderer, lost } = viewport;
      if (!renderer || lost) {
        throw new Error('The drawing engine is not ready.');
      }
      await transactions.interrupt('brush-command');
      const id = command.brush.engine?.id ?? modules.selectEngine(command.brush);
      const engine = Object.hasOwn(modules.engines, id) ? modules.engines[id] : undefined;
      if (!engine?.command) {
        throw new Error(`Brush engine "${id}" does not support commands.`);
      }
      const layer = paintTarget(document);
      const scope = debugEnabled?.() ? openTrackedResources() : resources.open();
      try {
        await engine.command({
          resources: scope,
          renderer: brushStrokeRenderer(renderer),
          brush: command.brush,
          settings: command.brush.engine?.settings,
          layer,
          layers: document.layers,
          command: command.command
        });
      } finally {
        scope.release();
      }
      op.skip();
    }, command.requestId));
    post({
      type: 'brush-command',
      requestId: command.requestId,
      result: result.ok ? result : { ok: false, error: result.error.message }
    });
  }

  function stopIdle() {
    idleGeneration++;
    idleClock.clearTimeout(idleTimer);
    idleTimer = undefined;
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

  async function addSamples(samples: Parameters<BrushSession['add']>[0]) {
    stopIdle();
    try {
      // Backpressure can merge many pointer packets. Present progress between
      // bounded chunks instead of hiding the whole stroke until that backlog ends.
      presentedAt = clock.now();
      for (let offset = 0; offset < samples.length; offset += 16) {
        oldestInputTime ??= samples[offset]?.time;
        await strokeSession?.add(samples.slice(offset, offset + 16));
        processedInputTime = samples[Math.min(samples.length, offset + 16) - 1]?.time;
        if (!replacing && offset + 16 < samples.length && wantsProgress()) {
          strokeSession?.preview(liveTail);
          await draw();
          presentedAt = clock.now();
        }
      }
      strokeSession?.preview(liveTail);
      scheduleIdle();
    } catch (error) {
      await transactions.interrupt('stroke-failed');
      throw error;
    }
  }

  function wantsProgress() {
    const due = clock.now() - presentedAt >= progressFrameInterval;
    return drawProgress?.(due) ?? due;
  }

  /** Keeps the cache's LRU order available to an explicit baseline without copying coverage. */
  function openTrackedResources() {
    const scope = resources.open();
    return {
      release: scope.release,
      get(id: string) {
        const resource = scope.get(id);
        resourceOrder?.delete(id);
        resourceOrder?.add(id);
        return resource;
      }
    };
  }

  function intentControls() {
    const scope = resources.open();
    try {
      return { liveTail, adaptiveQuality, resources: Array.from(resourceOrder ?? [], scope.get) };
    } finally {
      scope.release();
    }
  }

  function restoreIntentControls(state: ReturnType<typeof intentControls>) {
    liveTail = state.liveTail;
    adaptiveQuality = state.adaptiveQuality;
    for (const resource of state.resources) {
      resources.put(resource);
    }
  }

  /** At most one idle operation is queued. Input/end invalidates even a timer already waiting in the GPU queue. */
  function scheduleIdle(previousTime = clock.now()) {
    const session = strokeSession;
    if (!session?.idle || strokeReplaced || !lifetime.active || viewport.lost) {
      return;
    }
    const generation = idleGeneration;
    idleTimer = idleClock.setTimeout(() => {
      idleTimer = undefined;
      enqueue(async () => {
        if (generation !== idleGeneration || strokeSession !== session || viewport.lost) {
          return;
        }
        const now = clock.now();
        try {
          const elapsed = now - previousTime;
          if (!(await session.idle!(strokeIdle?.elapsed(elapsed) ?? elapsed))) {
            return;
          }
          if (generation !== idleGeneration || strokeSession !== session || viewport.lost) {
            return;
          }
          session.preview(liveTail);
          await draw();
          scheduleIdle(now);
        } catch (error) {
          await transactions.interrupt('stroke-failed');
          throw error;
        }
      });
    }, 16);
  }

  /**
   * Discards the current stroke's pixels and paints `samples` with a new session of the same engine and context,
   * bypassing smoothing; see the `replace-stroke` command. The prediction shown ahead of the old stroke goes with it.
   * Nothing is presented in between, so the old stroke does not flash away.
   */
  async function replaceStroke(start: NonNullable<typeof strokeStart>, samples: Parameters<BrushSession['add']>[0], op: EditTransaction) {
    prediction = [];
    strokeReplaced = true;
    replacing = true;
    try {
      strokeSession = createResourceSession(debugEnabled?.() ? trackedResources : resources, (resources) =>
        start.engine({ ...start.context, resources, processor: createReplacementProcessor() })
      );
      if (paintDebugEnabled && start.resolution) {
        op.annotate?.({ stroke: start.resolution });
      }
      activateStroke(op);
      await addSamples(samples);
    } finally {
      replacing = false;
    }
  }
}

/** Extracts the resolved tip resource ID from ABR raster settings when available (dev bridge only). */
function extractStrokeResourceId(settings: unknown): string | undefined {
  if (typeof settings !== 'object' || settings === null) {
    return undefined;
  }

  const tip = (settings as { tip?: unknown }).tip;
  if (typeof tip !== 'object' || tip === null) {
    return undefined;
  }

  const id = (tip as { id?: unknown }).id;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

/** At most 60 intermediate redraws per second; first contact and packet completion still present immediately. */
const progressFrameInterval = 16;
