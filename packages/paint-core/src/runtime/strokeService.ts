import { createStrokeFrameBudget } from './strokeFrameBudget';
import { attempt } from '../asyncResult';
import type { Brush } from '../brush';
import { brushStrokeRenderer } from '../composition/brushStrokeRenderer';
import type { BrushSession, PaintModules } from '../composition/contracts';
import { nodeShows, type Layer } from '../document';
import { maskPlane } from '../gpu/maskPlane';
import { maskStrokeBrush, maskStrokeRefusal } from '../maskStroke';
import type { PaintRuntimeCommand } from '../protocol';
import { isSelected } from '../selectionMask';
import { withPrediction } from '../strokePrediction';
import { createReplacementProcessor } from '../strokeProcessors';
import type { Command, RuntimeContext } from './context';
import { paintTarget } from './paintTarget';
import type { EditInterrupt } from '../operations/modalPolicy';
import type { EditTransaction } from './transactions';
import { compileStrokeContact, snapshotStrokeBrush, type StrokeExecutionPlan } from './strokeExecutionPlan';
import { markUnsaved } from './storageService';
import { publishCommit } from './drawingState';
import type { RuntimeInitialState } from './middleware';
import type { RuntimeState, StrokeState } from './runtimeState';

/** Optional inputs and observers at the contact and in-command presentation boundaries. */
export type StrokeHooks = {
  /** Replaces the default seed or renderer-selected LOD before compiling a contact. */
  contactInputs?: (command: Command<'begin'>) => { seed?: number; lod?: number };
  /** Observes a compiled contact or replacement before its first samples. May delay sampling. */
  onPlan?: (plan: StrokeExecutionPlan, transaction: EditTransaction) => void | Promise<void>;
  /** Overrides whether the current sample packet should present an intermediate frame. */
  drawProgress?: (due: boolean) => boolean;
  /** Controls stroke idle timers and the elapsed time supplied to the engine. */
  idle?: Pick<RuntimeContext['clock'], 'setTimeout' | 'clearTimeout'> & { elapsed: (elapsed: number) => number };
};

type PaintProgressRuntime = Pick<RuntimeState, 'clock' | 'drawInline' | 'frame' | 'lifetime' | 'middleware' | 'stroke'>;

/** One pointer segment may contain hundreds of dabs. Present between whole dabs without re-entering the queue. */
export async function paintProgress(runtime: PaintProgressRuntime, work?: number) {
  const { lifetime } = runtime;
  const strokeState = runtime.stroke;
  if (strokeState.strokeSession && !strokeState.replacing && lifetime.active && !runtime.frame.lost && wantsProgress(runtime, work)) {
    await runtime.drawInline('stroke-progress');
  }
}

/** Restores recorded stroke controls and resources before the first contact. */
export function restoreControls({ stroke }: Pick<RuntimeState, 'stroke'>, controls: NonNullable<RuntimeInitialState['controls']>['stroke'], cache: ReturnType<PaintModules['resources']>) {
  stroke.liveTail = controls.liveTail;
  stroke.adaptiveQuality = controls.adaptiveQuality;
  for (const resource of controls.resources) {
    cache.put(resource);
  }
}

/** Selects whether subsequent contacts use the brush's LOD-based quality policy. */
export function setAdaptiveQuality({ stroke }: Pick<RuntimeState, 'stroke'>, command: Command<'adaptive-quality'>) {
  stroke.adaptiveQuality = command.enabled;
}

type ReplaceRuntime = SampleRuntime & Pick<RuntimeState, 'document' | 'emit' | 'failure' | 'save'>;

type StrokeRuntime = ReplaceRuntime & Pick<RuntimeState, 'modules' | 'resources' | 'selection' | 'view'>;

/** Opens a contact and presents its first packet before release or readback can run. */
export function begin(runtime: StrokeRuntime, command: Command<'begin'>) {
  const { transactions } = runtime;
  return transactions.run('stroke', (op) => startStroke(runtime, command, op));
}

async function startStroke(runtime: StrokeRuntime, command: Command<'begin'>, op: EditTransaction) {
  const { document, modules, transactions } = runtime;
  const strokeState = runtime.stroke;
  const hooks = runtime.middleware?.stroke;
  const resources = runtime.resources;
  strokeState.processedInputTime = undefined;
  strokeState.prediction = [];
  // A stroke needs a target that shows, a raster layer's pixels or a mask; otherwise it is ignored, and the
  // editor reads why from `activePaintable`. A tool that cannot paint a mask throws, telling the user.
  const resolved = runtime.frame.renderer && !runtime.frame.lost ? strokeTarget(runtime, command.brush, command.modifiers) : undefined;
  if (!runtime.frame.renderer || !resolved) {
    op.complete('rejected', [], 'There is no visible paint target on a ready renderer.');
    return;
  }
  const { layer, brush, target } = resolved;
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
  const mask = runtime.selection.selection;
  const { camera, size, dpr } = runtime.view;
  const { renderer } = runtime.frame;
  const view = Object.freeze({ ...camera, zoom: command.zoom ?? camera.zoom });
  const inputs = hooks?.contactInputs?.(command);
  const brushLod = inputs?.lod ?? renderer.brushLod?.(document.layers, layer, camera, size, dpr) ?? 0;
  const seed = inputs?.seed ?? command.seed ?? crypto.getRandomValues(new Uint32Array(1))[0]!;
  const features: [string, unknown][] = [];
  let decorated = brushStrokeRenderer(renderer);
  for (const feature of modules.features) {
    if (feature.decorateStroke) {
      const data = document.features[feature.id];
      features.push([feature.id, data]);
      decorated = feature.decorateStroke({ data, brush, renderer: decorated });
    }
  }
  const initialProcessor = withPrediction(processor(brush, view.zoom), () => strokeState.prediction);
  const { contact, session } = compileStrokeContact({
    target: Object.freeze(target), documentRevision: document.revision,
    brush: snapshotStrokeBrush(brush), engineId, processorId, seed, brushLod, adaptiveQuality: strokeState.adaptiveQuality, view,
    clip: isSelected(mask) ? mask : undefined,
    modifiers: command.modifiers && Object.freeze({ ...command.modifiers }),
    features: Object.freeze(Object.fromEntries(features))
  }, { layer, layers: document.layers, historySource: document.historySourceLayer(layer.id) },
  engine, initialProcessor, decorated, (clip) => renderer.clipStroke(clip),
  resources.open());
  strokeState.strokeContact = contact;
  strokeState.frameBudget = createStrokeFrameBudget();
  strokeState.strokeSession = session;
  strokeState.strokeReplaced = false;
  activateStroke(runtime, op);
  markUnsaved(runtime);
  try {
    const verification = hooks?.onPlan?.(contact.plan, op);
    if (verification) {
      await verification;
    }
    await addSamples(runtime, command.samples);
    // Present contact before a queued release can start readback/overview preparation.
    await runtime.drawInline('stroke-packet');
  } catch (error) {
    await transactions.interrupt('cancel');
    throw error;
  }
}

type SampleRuntime = Pick<
  RuntimeState,
  | 'clock' | 'drawInline' | 'enqueue' | 'frame' | 'lifetime' | 'middleware' | 'stroke'
  | 'transactions'
>;

/** Paints a coalesced packet and presents its final preview before a queued release. */
export async function samples(runtime: SampleRuntime, command: Command<'samples'>) {
  const strokeState = runtime.stroke;

  if (command.predicted !== undefined) {
    strokeState.prediction = command.predicted;
  }

  if (strokeState.strokeSession && runtime.frame.renderer && !runtime.frame.lost) {
    await addSamples(runtime, command.samples);
    await runtime.drawInline('stroke-packet');
  }
}

/** Replays replacement samples using the contact's pinned engine, target and resources. */
export async function replace(runtime: ReplaceRuntime, command: Command<'replace-stroke'>) {
  const { transactions } = runtime;
  const strokeState = runtime.stroke;

  if (strokeState.strokeSession && strokeState.strokeContact && runtime.frame.renderer && !runtime.frame.lost) {
    const contact = strokeState.strokeContact;
    await transactions.run('stroke', async (op) => {
      try {
        await transactions.interrupt('replace-stroke');
        await replaceStroke(runtime, contact, command.samples, op);
        await runtime.drawInline('stroke-packet');
      } catch (error) {
        try {
          await transactions.interrupt('cancel');
        } finally {
          releaseContact(runtime);
        }
        throw error;
      }
    });
  }
}

type FinishRuntime = Pick<RuntimeState, 'clock' | 'document' | 'emit' | 'failure' | 'frame' | 'middleware' | 'stroke'>;

type ActivationRuntime = FinishRuntime & Pick<RuntimeState, 'save' | 'transactions'>;

function activateStroke(runtime: ActivationRuntime, op: EditTransaction) {
  const { transactions } = runtime;
  transactions.activate(op, { commit: (reason) => finishStroke(runtime, op, reason), rollback: (reason) => rollbackStroke(runtime, reason) });
}

/** Finishes the stroke and commits its immutable tiles before notifying the rest of the runtime. */
async function finishStroke(runtime: FinishRuntime, op: EditTransaction, reason: EditInterrupt) {
  const { document, failure } = runtime;
  const strokeState = runtime.stroke;
  stopIdle(runtime);
  if (!strokeState.strokeSession || !runtime.frame.renderer) {
    return;
  }
  let captured = false;
  try {
    // Readback can fail before commit. Discard that preview and release the strokeSession too,
    // otherwise every later begin/save retries the same rejected stroke.
    const changes = await strokeState.strokeSession.finish();
    document.commit(changes);
    try {
      runtime.emit({ captureCommit: true });
      captured = true;
    } finally {
      if (changes.length) {
        op.complete('committed', [...new Set(changes.map(({ layerId }) => layerId))], reason);
      } else {
        op.skip();
      }
    }
    await runtime.frame.renderer.prepareOverview(document.layers);
  } catch (error) {
    const cancellation = await attempt(() => strokeState.strokeSession?.cancel());
    if (!cancellation.ok) {
      failure(cancellation.error);
    }
    runtime.frame.renderer.reset();
    publishCommit(runtime, captured);
    throw error;
  } finally {
    strokeState.strokeSession = undefined;
    releaseContact(runtime);
  }
  publishCommit(runtime, captured);
}

type RollbackStrokeRuntime = Pick<RuntimeState, 'clock' | 'emit' | 'frame' | 'middleware' | 'save' | 'stroke'>;

/** Releases the pinned session. Only an ordinary cancellation wakes saves and the renderer. */
function rollbackStroke(runtime: RollbackStrokeRuntime, reason: EditInterrupt) {
  const strokeState = runtime.stroke;
  stopIdle(runtime);
  const abandoned = strokeState.strokeSession;
  strokeState.strokeSession = undefined;
  try {
    abandoned?.cancel();
  } finally {
    if (reason !== 'replace-stroke') {
      releaseContact(runtime);
    }
  }
  if (reason === 'stroke-failed') {
    runtime.frame.renderer?.reset();
    publishCommit(runtime);
    return;
  }

  if (reason === 'gpu-loss' || reason === 'terminate' || reason === 'replace-stroke') {
    return;
  }

  runtime.emit({ frameDirty: true, saveDue: runtime.save.saved ? undefined : true });
}

function releaseContact(runtime: Pick<RuntimeState, 'stroke'>) {
  const strokeState = runtime.stroke;
  const contact = strokeState.strokeContact;
  strokeState.strokeContact = undefined;
  contact?.release();
}

/** Updates the live prediction without ending the current contact. */
export async function setLiveTail(runtime: Pick<RuntimeState, 'emit' | 'stroke' | 'transactions'>, command: Command<'live-tail'>) {
  const { transactions } = runtime;
  const strokeState = runtime.stroke;
  strokeState.liveTail = command.enabled;
  try {
    strokeState.strokeSession?.preview(strokeState.liveTail);
  } catch (error) {
    await transactions.interrupt('stroke-failed');
    throw error;
  }
  runtime.emit({ frameDirty: true });
}

/** Updates the decoded resource cache and replies with evictions and remaining capacity. */
export async function brushResources(runtime: Pick<RuntimeState, 'post' | 'resources'>, command: Command<'brush-resources'>) {
  const { post } = runtime;
  const resources = runtime.resources;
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

type BrushCommandRuntime = Pick<RuntimeState, 'document' | 'frame' | 'modules' | 'post' | 'resources' | 'transactions'>;

/** Lets the selected engine update its tool state after any active interaction is settled. */
export async function brushCommand(runtime: BrushCommandRuntime, command: Command<'brush-command'>) {
  const { document, modules, post, transactions } = runtime;
  const resources = runtime.resources;
  const result = await attempt(() => transactions.run('edit', async (op) => {
    const { renderer, lost } = runtime.frame;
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
    const scope = resources.open();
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

/** Invalidates both the current idle timer and any idle work already queued. */
export function stopIdle(runtime: Pick<RuntimeState, 'clock' | 'middleware' | 'stroke'>) {
  const strokeState = runtime.stroke;
  const idleClock = runtime.middleware?.stroke?.idle ?? runtime.clock;
  strokeState.idleGeneration++;
  idleClock.clearTimeout(strokeState.idleTimer);
  strokeState.idleTimer = undefined;
}

/**
 * What a stroke beginning now paints, pinned for the whole stroke: the active raster layer's pixels with `brush` as
 * it is, or the active mask's plane (`maskPlane`) with `brush` painting the `mask-paint` goal, Reveal or Hide (see
 * `maskStrokeBrush`). Undefined when the target does not show or nothing can be painted; throws, changing nothing,
 * for a tool that cannot paint a mask (`maskStrokeRefusal`).
 */
function strokeTarget(runtime: Pick<RuntimeState, 'document' | 'modules' | 'view'>, brush: Brush, modifiers: Extract<PaintRuntimeCommand, { type: 'begin' }>['modifiers']) {
  const { document, modules } = runtime;
  const target = document.activeTarget;
  if (target.type === 'pixels') {
    const layer = document.activeLayer;
    return layer?.visible ? { layer: layer as Layer, brush, target: { type: 'pixels' as const, id: layer.id } } : undefined;
  }

  const mask = document.activeMask;
  if (target.type !== 'mask' || !mask || !nodeShows(document.nodes, document.activeId)) {
    return undefined;
  }
  const refusal = maskStrokeRefusal(brush, modifiers, modules.selectEngine(brush));
  if (refusal) {
    throw new Error(refusal);
  }
  return { layer: maskPlane(mask) as Layer, brush: maskStrokeBrush(brush, mask, runtime.view.maskPaint === 'reveal' ? 255 : 0), target };
}

async function addSamples(runtime: SampleRuntime, samples: Parameters<BrushSession['add']>[0]) {
  const { clock, transactions } = runtime;
  const strokeState = runtime.stroke;
  stopIdle(runtime);
  try {
    // Backpressure can merge many pointer packets. Present progress between
    // bounded chunks instead of hiding the whole stroke until that backlog ends.
    strokeState.progressSince = clock.now();
    for (let offset = 0; offset < samples.length; offset += 16) {
      runtime.frame.oldestInputTime ??= samples[offset]?.time;
      await strokeState.strokeSession?.add(samples.slice(offset, offset + 16));
      strokeState.processedInputTime = samples[Math.min(samples.length, offset + 16) - 1]?.time;
      if (!strokeState.replacing && offset + 16 < samples.length && wantsProgress(runtime)) {
        strokeState.strokeSession?.preview(strokeState.liveTail);
        await runtime.drawInline('stroke-progress');
        strokeState.progressSince = clock.now();
      }
    }
    strokeState.strokeSession?.preview(strokeState.liveTail);
    scheduleIdle(runtime);
  } catch (error) {
    await transactions.interrupt('stroke-failed');
    throw error;
  }
}

function wantsProgress(runtime: Pick<RuntimeState, 'clock' | 'frame' | 'middleware' | 'stroke'>, work?: number) {
  const { clock } = runtime;
  const strokeState = runtime.stroke;
  const hooks = runtime.middleware?.stroke;
  const elapsed = clock.now() - Math.max(strokeState.progressSince, runtime.frame.presentedAt);
  const due = strokeState.frameBudget?.due(elapsed, work) ?? false;
  return hooks?.drawProgress?.(due) ?? due;
}

type ScheduleIdleRuntime = Pick<RuntimeState, 'clock' | 'enqueue' | 'frame' | 'lifetime' | 'middleware' | 'stroke'>;

/** At most one idle operation is queued. Input/end invalidates even a timer already waiting in the GPU queue. */
function scheduleIdle(runtime: ScheduleIdleRuntime, previousTime = runtime.clock.now()) {
  const { enqueue, lifetime } = runtime;
  const strokeState = runtime.stroke;
  const idleClock = runtime.middleware?.stroke?.idle ?? runtime.clock;
  const session = strokeState.strokeSession;
  if (!session?.idle || strokeState.strokeReplaced || !lifetime.active || runtime.frame.lost) {
    return;
  }
  const generation = strokeState.idleGeneration;
  strokeState.idleTimer = idleClock.setTimeout(() => {
    strokeState.idleTimer = undefined;
    enqueue({ kind: 'stroke-idle', generation, previousTime });
  }, 16);
}

/** Applies one idle update to the contact that scheduled it. */
export async function idleStroke(runtime: SampleRuntime, generation: number, previousTime: number) {
  const { clock, frame, middleware, stroke, transactions } = runtime;
  const session = stroke.strokeSession;
  if (!session?.idle || generation !== stroke.idleGeneration || frame.lost) {
    return;
  }

  const now = clock.now();
  try {
    const elapsed = now - previousTime;
    if (!(await session.idle(middleware?.stroke?.idle?.elapsed(elapsed) ?? elapsed))) {
      return;
    }

    if (generation !== stroke.idleGeneration || stroke.strokeSession !== session || frame.lost) {
      return;
    }

    session.preview(stroke.liveTail);
    await runtime.drawInline('stroke-idle');
    scheduleIdle(runtime, now);
  } catch (error) {
    await transactions.interrupt('stroke-failed');
    throw error;
  }
}

/**
 * Discards the current stroke's pixels and paints `samples` with a new session of the same engine and context,
 * bypassing smoothing; see the `replace-stroke` command. The prediction shown ahead of the old stroke goes with it.
 * Nothing is presented in between, so the old stroke does not flash away.
 */
async function replaceStroke(runtime: ReplaceRuntime, contact: NonNullable<StrokeState['strokeContact']>, samples: Parameters<BrushSession['add']>[0], op: EditTransaction) {
  const strokeState = runtime.stroke;
  const hooks = runtime.middleware?.stroke;
  strokeState.prediction = [];
  strokeState.strokeReplaced = true;
  strokeState.replacing = true;
  try {
    strokeState.strokeSession = contact.replace(createReplacementProcessor());
    activateStroke(runtime, op);
    const verification = hooks?.onPlan?.(contact.plan, op);
    if (verification) {
      await verification;
    }
    await addSamples(runtime, samples);
  } finally {
    strokeState.replacing = false;
  }
}
