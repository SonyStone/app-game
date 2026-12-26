import { errorMessage } from '@app-game/solid-gpu/errors';
import { attempt, createTaskQueue, unwrapResult } from '../asyncResult';
import { validatePaintModules, type PaintModules } from '../composition/contracts';
import { restoreFeatureData } from '../composition/documentFeature';
import {
  documentOperationDefinition, documentOperationSchema, documentOperations, settleOperationChange, settleOperationFailure,
  type OperationSettlement
} from '../operations/documentOperations';
import { modalEditPolicy } from '../operations/modalPolicy';
import {
  decodePaintInput, encodePaintOutput,
  type EditMilestone, type IngressWarning, type ObserverCommand, type PaintConnectionEvent, type PaintEvent,
  type PaintInputEnvelope, type PaintOutputEnvelope, type PaintRuntimeCommand
} from '../protocol';
import { inputGeneration, invalidOperationRequest } from '../protocol/envelope';
import { filterPaintSamples } from '../protocol/validate';
import type { EngineHandoff } from '../storage';
import { createFailureReporter, systemClock, type Command, type RuntimeClock } from './context';
import { drawBlendPictures } from './blendPictures';
import * as edit from './editService';
import * as effectService from './effectService';
import * as io from './ioService';
import * as live from './liveService';
import { createEditLifecycle } from './lifecycle';
import { dirtyDocumentLayers } from './receiptDocument';
import * as selection from './selectionService';
import * as storage from './storageService';
import * as stroke from './strokeService';
import { createEditTransactions } from './transactions';
import * as viewport from './viewportService';
import type { PaintRuntimeMiddleware, RuntimeInput } from './middleware';
import type { MutationPolicy } from './mutationPolicy';
import { applyFeatureCommand } from './featureCommand';
import { batchCommand, claimCommand } from './commandBatch';
import { publishCommit, replaceDocument } from './drawingState';
import type { ClockWork, InlineFrame, PhaseEffects, PhaseWork } from './phaseWork';
import { createRuntimeTables, requireStore, type RuntimeState } from './runtimeState';

/** Optional host dependencies for an ordered drawing runtime. */
export type PaintRuntimeOptions = {
  /** Uses the host's monotonic clock and timers by default. */
  clock?: RuntimeClock;
  /** Observes ordered milestones directly on the runtime. */
  onMilestone?: (milestone: EditMilestone) => void;
  /** Observes normalized v1 commands before batching. Values belong to the runtime and must be treated as immutable. */
  onAdmission?: (input: { generation: number; seq: number; message: PaintRuntimeCommand }) => void;
};

/**
 * Creates a drawing runtime with explicit document, storage and rendering dependencies. Send `init` to open
 * storage and attach the primary target. A local event callback pairs with `send`. A wire output pairs with
 * `receive`, which requires v1 envelopes and throws if the first invalid input has no generation for an error reply.
 * `dispose` saves and calls `close`. `terminate` queues local teardown.
 */
export function createPaintKernel(
  output: ((event: PaintEvent) => void) | { postEnvelope(event: PaintOutputEnvelope): void },
  close: () => void,
  modules: PaintModules,
  options: PaintRuntimeOptions = {},
  middleware?: PaintRuntimeMiddleware
) {
  return assemblePaintKernel(output, close, modules, options, middleware).kernel;
}

/** Assembles the kernel and its internal service dependencies. The connection exposes only the transport. */
export function assemblePaintKernel(
  output: Parameters<typeof createPaintKernel>[0],
  close: () => void,
  modules: PaintModules,
  { clock = systemClock, onMilestone, onAdmission }: PaintRuntimeOptions = {},
  middleware?: PaintRuntimeMiddleware
) {
  validatePaintModules(modules);
  const allocateId = middleware?.allocateId ?? (() => crypto.randomUUID());
  const document = modules.document({ allocateId, features: restoreFeatureData(modules.features) });
  const cache = modules.resources();
  const resources = middleware?.wrapResources?.(cache) ?? cache;
  const initialState = middleware?.initialState;
  const tables = createRuntimeTables(++nextRuntimeGeneration, document, clock);
  const { admission, frame, observers, operation, view } = tables;
  const queue = createTaskQueue();
  const lifetime = { active: true };
  const failure = createFailureReporter(post);
  const reportCommandFailure = createFailureReporter(write);
  const lifecycle = createEditLifecycle({
    admission,
    enabled: typeof output !== 'function' || onMilestone !== undefined,
    detailed: () => onMilestone !== undefined || middleware?.detailedMilestones?.() === true,
    post(lifecycle) {
      onMilestone?.(lifecycle);
      if (typeof output !== 'function') {
        write({ type: 'receipt', lifecycle });
      }
    }
  });
  const transactions = createEditTransactions({
    revision: () => document.revision,
    prepareReceipt: middleware?.prepareReceipt,
    lifecycle,
    onComplete(receipt) {
      const activeOperation = operation.active;
      if (activeOperation && receipt.status === 'committed' && receipt.requestId === activeOperation.requestId) {
        activeOperation.committed = true;
      }
    },
    post: (receipt) => post({ type: 'receipt', receipt })
  });
  const runtime: RuntimeState = {
    ...tables, document, modules, transactions, post, enqueue, runClock, emit, drawInline, background, failure, lifetime, clock, allocateId,
    resources, middleware
  };

  const queued = {
    'brush-resources': stroke.brushResources,
    'brush-command': stroke.brushCommand,
    'adaptive-quality': stroke.setAdaptiveQuality,
    'live-tail': stroke.setLiveTail,
    begin: stroke.begin,
    samples: stroke.samples,
    'replace-stroke': stroke.replace,
    end: () => transactions.interrupt('end'),
    cancel: () => transactions.interrupt('cancel'),
    feature: (_runtime, command, policy) => policy?.legacyFeature
      ? changeLegacyFeature(command, policy)
      : changeQueuedFeature(command, policy),
    'history-source': (runtime, command, policy) => edit.setHistorySource(runtime, command, undefined, policy),
    blending: (runtime, command, policy) => edit.setBlending(runtime, command, undefined, policy),
    undo: undoRedo,
    redo: undoRedo,
    layer: async (runtime, command, policy) => { await edit.changeLayer(runtime, command, undefined, policy); },
    operation: (_runtime, command) => operate(command),
    selection: (runtime, command, policy) => selection.edit(runtime, command, undefined, policy),
    'live-apply': live.apply,
    edit: edit.edit,
    import: (runtime, command, policy) => io.open(runtime, command, policy?.throwImportFailure),
    init: (_runtime, command) => init(command),
    'mask-paint': viewport.setMaskPaint,
    debug: viewport.setDebug,
    'pixel-view': viewport.setPixelView,
    view: viewport.view,
    'pick-color': viewport.pickColor,
    'layers-at': viewport.findLayers,
    'blend-pictures': drawBlendPictures,
    png: io.png,
    recover,
    checkpoint: storage.checkpoint,
    save: storage.saveCommand,
    download: io.download,
    'live-list': live.list,
    'live-read': live.read,
    psd: io.psd,
    folder: async (runtime, command) => { await io.folder(runtime, command); },
    dispose: (_runtime, command) => disposeRuntime(command)
  } satisfies QueuedHandlers;

  try {
    middleware?.connect?.({
      document, modules, frame, view, save: runtime.save, stroke: runtime.stroke, selection: runtime.selection,
      transactions, clock, lifetime, post, failure,
      whenObserversIdle: () => Promise.all([
        effectService.finishEffects(runtime),
        ...[...observers.values()].map((observer) => observer.whenIdle?.())
      ]),
      shownLayers: () => edit.shownLayers(runtime),
      flushFrame: () => viewport.flushDraw(runtime),
      saveView: () => storage.startWrite(runtime, storage.saveView(runtime)),
      saveCheckpoint(injectFailure) {
        storage.clearScheduledSave(runtime);
        if (injectFailure) {
          injectFailure();
          storage.invalidateCheckpoint(runtime);
        }
        return storage.save(runtime);
      },
      publishStatus: () => emit({ statusChanged: true })
    });
    for (const observer of modules.observers ?? []) {
      observers.set(observer.id, observer.open({
        clock,
        document,
        storage: () => requireStore(runtime),
        idle: () => lifetime.active && !!runtime.save.tileStore && !runtime.stroke.strokeSession && !runtime.save.importing &&
          !runtime.selection.editingSelection && clock.now() >= frame.warmUntil,
        post,
        onError: (error) => failure(error, false, undefined, true)
      }));
    }
  } catch (error) {
    try {
      releaseResources();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Paint runtime setup and cleanup failed.', { cause: cleanupError });
    }
    throw error;
  }

  return {
    kernel: { send, receive, receiveTransportSamples, receiveValidated, setTarget: viewport.setTarget.bind(undefined, runtime), terminate },
    runtime
  };

  /** Returns true for an admitted v1 envelope. The transport can relinquish a sample packet for in-place batching. */
  function receive(value: unknown, ownedSamples = false) {
    if (!lifetime.active) {
      return false;
    }

    if (typeof output === 'function') {
      throw new Error('Use send() for an in-process Paint runtime.');
    }

    const decoded = decodePaintInput(value, hasObserver);
    if (!decoded) {
      const invalid = invalidOperationRequest(value);
      if (invalid) {
        if (checkIngress('operation', invalid.generation, invalid.seq)) {
          admission.inputSeq = invalid.seq;
          post({ type: 'operated', requestId: invalid.requestId, result: { ok: true, value: {
            status: 'refused', code: 'invalid-params', reason: 'Invalid operation parameters.'
          } } });
        }
        return false;
      }

      const sender = inputGeneration(value);
      // A stale client's malformed message is dropped like its valid ones, not fatal to the current connection.
      if (admission.inputSeq > 0 && sender !== undefined && sender !== admission.generation) {
        warnIngress('wrong-generation', sender, 0);
        return false;
      }

      const message = sender === undefined ? 'Expected a v1 Paint protocol envelope.' : 'Invalid Paint protocol message.';
      rejectInput(message, sender);
      return false;
    }

    return admit(decoded.payload, decoded.generation, decoded.seq, false, ownedSamples);
  }

  /**
   * Admits an owned sample packet from a worker transport. The decoder runs only after checking the header, so replayed
   * ranges cannot release slots. Throws if the transport cannot supply a packet for the current connection.
   */
  function receiveTransportSamples(
    { generation: sender, seq }: Pick<PaintInputEnvelope, 'generation' | 'seq'>,
    decode: () => Command<'samples'> | undefined
  ) {
    if (!lifetime.active || admission.terminating) {
      return;
    }

    if (admission.inputSeq === 0) {
      throw new Error('Paint sample range arrived before init.');
    }

    if (!checkIngress('samples', sender, seq)) {
      if (sender !== admission.generation) {
        throw new Error('Paint sample range belongs to a different connection generation.');
      }
      return;
    }

    const command = decode();
    if (!command) {
      throw new Error('Paint sample range could not be read from the shared buffer.');
    }

    accept(command, seq, false, true);
  }

  /** Admits a payload already validated by the host, preserving wire generation and sequence checks. */
  function receiveValidated(command: PaintRuntimeCommand, sender: number, seq: number) {
    admit(command, sender, seq, true);
  }

  function admit(command: PaintRuntimeCommand, sender: number, seq: number, validated = false, ownedSamples = false) {
    if (!lifetime.active || !checkIngress(command.type, sender, seq)) {
      return false;
    }

    accept(command, seq, validated, ownedSamples);
    return true;
  }

  function checkIngress(type: PaintRuntimeCommand['type'], sender: number, seq: number) {
    if (admission.inputSeq === 0) {
      if (type !== 'init') {
        rejectInput('The Paint connection must start with a supported init message.', sender);
        return false;
      }
      admission.generation = sender;
      return true;
    }

    const reason = type === 'init' ? 'second-init'
      : sender !== admission.generation ? 'wrong-generation'
      : seq <= admission.inputSeq ? 'out-of-order'
      : undefined;
    if (reason) {
      warnIngress(reason, sender, seq);
      return false;
    }

    return true;
  }

  function warnIngress(reason: Exclude<IngressWarning['reason'], 'invalid-samples'>, generation: number, seq: number) {
    if (middleware?.traceIngress?.()) {
      post({ type: 'ingress-warning', reason, generation, seq });
    }
  }

  function accept(command: PaintRuntimeCommand, seq: number, validated: boolean, ownedSamples: boolean) {
    admission.inputSeq = seq;
    const normalized = filterPaintSamples(command, reportDiscardedSamples);
    onAdmission?.({ generation: admission.generation, seq, message: normalized });
    dispatchInput(normalized, seq, validated, ownedSamples && !onAdmission);
  }

  function rejectInput(message: string, sender: number | undefined) {
    if (admission.inputSeq > 0) {
      failure(new Error(message), false, undefined, true);
      return;
    }

    if (sender === undefined) {
      // Before init there is no generation to address. A worker error reaches the client waiting for ready.
      throw new Error(message);
    }
    write({ type: 'error', message, recoverable: false }, sender);
  }

  /** In-process callers already own typed payloads and the canvas. */
  function send(command: PaintRuntimeCommand) {
    if (typeof output !== 'function') {
      throw new Error('Use receive() for a versioned Paint connection.');
    }

    if (admission.terminating) {
      return;
    }

    admission.inputSeq++;
    dispatchInput(filterPaintSamples(command, reportDiscardedSamples), admission.inputSeq);
  }

  function reportDiscardedSamples(discarded: number) {
    if (middleware?.traceIngress?.()) {
      const warning: IngressWarning = { type: 'ingress-warning', reason: 'invalid-samples', generation: admission.generation, seq: admission.inputSeq, discarded };
      post(warning);
    }
  }

  function hasObserver(type: ObserverCommand['type']) {
    return observers.has(type);
  }

  function dispatchInput(command: PaintRuntimeCommand, seq: number, validated = false, ownedSamples = false) {
    if (!lifetime.active) {
      return;
    }

    if (middleware?.admit) {
      return middleware.admit({ command, generation: admission.generation, seq, validated }, applyInput);
    }
    applyInput();

    function applyInput() {
      if (!lifetime.active) {
        return;
      }

      // These controls can change a view while an older command waits for a fence or storage.
      switch (command.type) {
        case 'init':
          // Main-thread startup may deliver init and the first immediate controls in the same turn.
          viewport.initialize(runtime, command);
          break;
        case 'selection-view': return selection.setView(runtime, command);
        case 'warm': return viewport.warmGpu(runtime);
        case 'mask-overlay': return viewport.setMaskOverlay(runtime, command);
        case 'watch-regions': return viewport.watchRegions(runtime, command);
        case 'diagnostics': return viewport.setDiagnostics(runtime, command);
        case 'telemetry': return viewport.setTelemetry(runtime, command);
        case 'view': {
          const queueView = middleware?.queueView?.(seq);
          if (queueView === false) {
            return viewport.view(runtime, command);
          }
          if (queueView === undefined && viewport.immediateView(runtime, command)) {
            return;
          }
          break;
        }
      }

      const batch = batchCommand(runtime, command, ownedSamples);
      if (batch) {
        enqueue({ kind: 'command', batch: { command: batch, generation: admission.generation, seq, validated } });
      }
    }
  }

  function dispatch(command: PaintRuntimeCommand, policy?: MutationPolicy) {
    if (command.type === 'debug-probe' || command.type === 'receipts') {
      return;
    }

    if (Object.hasOwn(queued, command.type)) {
      // QueuedHandlers checks the discriminant-to-payload pairing at the table declaration.
      const handle = queued[command.type as keyof QueuedHandlers] as
        (runtime: RuntimeState, command: PaintRuntimeCommand, policy?: MutationPolicy) => void | Promise<void>;
      claimCommand(runtime, command);
      return handle(runtime, command, policy);
    }

    const observer = observers.get(command.type);
    if (!observer) {
      throw new Error(`No document observer handles "${command.type}".`);
    }

    observer.receive(command as ObserverCommand);
  }

  async function undoRedo(_runtime: RuntimeState, command: Command<'undo' | 'redo'>, policy?: MutationPolicy) {
    if (policy?.directHistory) {
      await edit.changeHistory(runtime, command.type, undefined, policy);
    } else {
      await edit.undoRedo(runtime, command);
    }
  }

  /** Runs a validated document operation and replies after state publication. */
  async function operate({ operation: input, requestId }: Command<'operation'>) {
    const execution = { requestId, committed: false };
    operation.active = execution;
    function reply(value: OperationSettlement) {
      post({ type: 'operated', requestId, result: { ok: true, value } });
    }

    try {
      reply(await run());
    } catch (cause) {
      reply(settleOperationFailure(errorMessage(cause), execution.committed ? 'committed' : 'rolled-back'));
      if (execution.committed) {
        throw cause;
      }
    } finally {
      operation.active = undefined;
    }

    async function run(): Promise<OperationSettlement> {
      const parsed = documentOperationSchema.safeParse(input);
      if (!parsed.success) {
        return { status: 'refused', code: 'invalid-params', reason: parsed.error.issues[0]?.message ?? 'Invalid parameters.' };
      }

      const operation = parsed.data;
      const modal = modalEditPolicy(documentOperationDefinition(operation), new Set([transactions.modal]));
      if (modal.action === 'cancel') {
        await transactions.interrupt('undo', undefined, requestId);
        return { status: 'rolled-back', reason: modal.reason, canceledModal: true };
      }

      if (modal.action === 'refuse') {
        return { status: 'refused', code: 'modal', reason: modal.reason };
      }

      switch (operation.id) {
        case documentOperations.undo.id:
          return edit.changeHistory(runtime, 'undo', requestId);
        case documentOperations.redo.id:
          return edit.changeHistory(runtime, 'redo', requestId);
        case documentOperations.layer.id:
          return edit.changeLayer(runtime, { type: 'layer', action: operation.params }, requestId);
        case documentOperations.opacity.id: {
          const { id, opacity } = operation.params;
          return edit.changeLayer(runtime, { type: 'layer', action: { type: 'update', id, patch: { opacity } } }, requestId);
        }
        case documentOperations.maskOverlay.id:
          viewport.setMaskOverlay(runtime, { type: 'mask-overlay', ...operation.params });
          return { status: 'committed' };
        case documentOperations.previewEffects.id:
          edit.previewEffects(runtime, operation.params);
          return { status: 'committed' };
        case documentOperations.previewAdjustment.id:
          edit.previewAdjustment(runtime, operation.params);
          return { status: 'committed' };
        case documentOperations.maskPaint.id:
          viewport.setMaskPaint(runtime, { type: 'mask-paint', ...operation.params });
          return { status: 'committed' };
        case documentOperations.blending.id:
          await edit.setBlending(runtime, { type: 'blending', ...operation.params }, requestId);
          return settleOperationChange(execution.committed, 'The blending mode is unchanged.');
        case documentOperations.selectionPixels.id:
          await selection.edit(runtime, { type: 'selection', ...operation.params }, requestId);
          return settleOperationChange(
            execution.committed,
            operation.params.action === 'copy' ? 'Copied selection to the clipboard.' : 'No document pixels changed.'
          );
        case documentOperations.import.id:
          await transactions.run('import', (op) => io.importDrawing(runtime, { type: 'import', ...operation.params }, op), requestId);
          return { status: 'committed' };
        case documentOperations.download.id:
          await io.download(runtime, { type: 'download' });
          return { status: 'committed' };
        case documentOperations.png.id:
          await io.png(runtime, { type: 'png', ...operation.params });
          return { status: 'committed' };
        case documentOperations.psd.id:
          await io.psd(runtime, { type: 'psd', ...operation.params });
          return { status: 'committed' };
        case documentOperations.historySource.id:
          await edit.setHistorySource(runtime, { type: 'history-source', id: operation.params.id }, requestId);
          return settleOperationChange(execution.committed, 'The history source is unchanged.');
        case documentOperations.feature.id:
          return settleOperationChange(
            await changeFeature({ type: 'feature', ...operation.params }, requestId), 'The feature settings are unchanged.'
          );
        case documentOperations.folder.id: {
          const changed = await io.folder(runtime, { type: 'folder', ...operation.params }, requestId);
          execution.committed ||= changed;
          return settleOperationChange(execution.committed, 'The drawing folder is unchanged.');
        }
        case documentOperations.cancelStroke.id: {
          const active = !!transactions.current('stroke');
          await transactions.interrupt('cancel', undefined, requestId);
          return active
            ? { status: 'rolled-back', reason: 'Stroke canceled.', canceledModal: true }
            : { status: 'noop', reason: 'There is no stroke to cancel.' };
        }
        case documentOperations.redrawStroke.id:
          return stroke.redraw(runtime, operation.params, requestId);
      }
    }
  }

  async function init(command: Command<'init'>) {
    const opened = await storage.open(runtime, command);
    if (!opened) {
      return;
    }

    const { previous } = opened;
    if (previous) {
      await transactions.run('import', (op) => {
        const before = document.nodes;
        replaceDocument(runtime, previous);
        viewport.restoreView(runtime, previous.camera);
        document.persist(requireStore(runtime).capture);
        continueHistory(previous.handoff);
        op.complete('committed', dirtyDocumentLayers(before, document.nodes, [], true));
      });
    }

    const tools = command.tools ?? previous?.handoff?.tools;
    if (initialState) {
      const { camera, controls } = initialState;
      viewport.restoreView(runtime, camera, controls?.viewport);
      if (controls) {
        selection.restoreControls(runtime, controls.selection);
        stroke.restoreControls(runtime, controls.stroke, cache);
      }
    }

    if (!(await startRenderer())) {
      return;
    }
    const { historySource } = command;
    if (historySource) {
      await transactions.run('history', () => document.restoreHistorySource(historySource));
    }

    if (tools !== undefined) {
      frame.renderer!.restoreTools(tools);
    }
    const revisions = initialState?.revisions;
    if (revisions) {
      document.restoreRevisions(revisions);
    }

    await viewport.draw(runtime);
    if (!frame.lost) {
      const lastOpId = initialState?.lastOpId;
      if (lastOpId !== undefined) {
        transactions.restoreWatermark(lastOpId);
      }

      post({ type: 'ready' });
    }
  }

  async function recover() {
    await transactions.interrupt('recover');
    if (await startRenderer()) {
      await viewport.draw(runtime);
      if (!frame.lost) {
        post({ type: 'ready' });
      }
    }
  }

  function startRenderer() {
    return viewport.startRenderer(runtime, {
      paintProgress: (work) => stroke.paintProgress(runtime, work),
      beforeLossReport() {
        stroke.stopIdle(runtime);
        // Cancel once the current GPU command releases the session. Invalidate its idle timer immediately.
        enqueue({ kind: 'gpu-loss' });
      },
      // Startup and recovery wait for the initial checkpoint after the renderer prepares its overview.
      checkpointPrepared: () => storage.writeInitialCheckpoint(runtime)
    });
  }

  /** Commits a persisted setting without adding a pixel undo step. */
  async function changeQueuedFeature(command: Command<'feature'>, policy?: MutationPolicy) {
    await changeFeature(command, undefined, policy);
  }

  async function changeFeature(command: Command<'feature'>, requestId?: string, policy?: MutationPolicy) {
    if (middleware?.interruptOnFeature !== false) {
      await transactions.interrupt('feature', undefined, undefined, policy?.editModal);
    }

    return transactions.run('feature', (op) => {
      if (!document.setFeature(command.feature, applyFeatureCommand(runtime, command))) {
        op.skip();
        return false;
      }
      op.complete('committed');
      publishCommit(runtime);
      return true;
    }, requestId);
  }

  /** Engine 1 checked equality before interrupting a preview and did not allocate a receipt. */
  async function changeLegacyFeature(command: Command<'feature'>, policy: MutationPolicy) {
    const next = applyFeatureCommand(runtime, command);
    const { feature } = command;
    const current = document.features;
    if (Object.hasOwn(current, feature) && JSON.stringify(current[feature]) === JSON.stringify(next)) {
      return;
    }

    await transactions.interrupt('feature', undefined, undefined, policy.editModal);
    document.setFeature(feature, next, true);
    publishCommit(runtime);
  }

  async function disposeRuntime(command: Command<'dispose'>) {
    await transactions.interrupt('dispose');
    // An engine that never opened storage has nothing to save.
    if (runtime.save.tileStore) {
      storage.clearScheduledSave(runtime);
      await storage.save(runtime, command.handoff ? async () => ({
        version: 1,
        history: document.history(),
        ...(frame.renderer ? { tools: await frame.renderer.snapshotTools() } : {})
      }) : undefined);
    }

    if (middleware?.beforeClose) {
      await middleware.beforeClose();
    }
    await shutdown();
    write({ type: 'disposed' });
    close();
  }

  /**
   * Releases local resources after in-flight commands finish, including failed initialization. Later in-process sends
   * are ignored.
   */
  function terminate() {
    admission.terminating = true;
    middleware?.stop?.();
    enqueue({ kind: 'shutdown' });
    return queue.drain();
  }

  async function shutdown() {
    try {
      releaseResources();
    } finally {
      if (runtime.save.tileStore) {
        unwrapResult(await requireStore(runtime).close());
      }
    }
  }

  /** Stops callbacks before rolling back interactions and releasing their renderer and brush resources. */
  function releaseResources() {
    if (!lifetime.active) {
      return;
    }

    lifetime.active = false;
    const errors: unknown[] = [];
    release(() => middleware?.dispose?.());
    release(() => storage.releaseLock(runtime));
    release(() => stroke.stopIdle(runtime));
    release(() => selection.stopAnimation(runtime));
    release(() => storage.stop(runtime));
    release(() => viewport.stopFrames(runtime));

    for (const observer of observers.values()) {
      release(() => observer.dispose());
    }

    // Termination always rolls back synchronously.
    release(() => transactions.interrupt('terminate'));
    release(() => lifecycle.close());
    release(() => frame.renderer?.destroy());
    release(() => resources.dispose());
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, 'Paint runtime cleanup failed.');
    }

    function release(cleanup: () => void) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
  }

  /** Continues the previous runtime's history when the handoff belongs to the loaded drawing. */
  function continueHistory(handoff: EngineHandoff | undefined) {
    if (!handoff) {
      return;
    }

    try {
      document.restoreHistory(handoff.history);
      return true;
    } catch {
      // A different drawing opens with its own empty history.
    }
  }

  function post(event: PaintEvent) {
    if (lifetime.active) {
      write(event);
    }
  }

  function write(event: PaintConnectionEvent, recipient = admission.generation) {
    event = middleware?.publish?.(event) ?? event;
    if (typeof output !== 'function') {
      output.postEnvelope(encodePaintOutput(event, recipient, ++admission.outputSeq));
    } else if (event.type !== 'receipt' || 'receipt' in event) {
      output(event);
    }
  }

  function runClock(work: ClockWork) {
    if (!lifetime.active) {
      return;
    }

    // These clocks publish status or mark a frame dirty while a command awaits GPU or storage work.
    switch (work.kind) {
      case 'selection-frame': return emit({ frameDirty: true });
      case 'collect': return storage.collect(runtime);
      case 'folder-progress': return storage.folderProgress(runtime, work.poll, work.done);
    }
  }

  function enqueue(work: PhaseWork) {
    if (!lifetime.active) {
      return;
    }

    void queue.run(() => (lifetime.active ? runTick(work) : undefined)).then((result) => {
      if (!result.ok) {
        reportCommandFailure(result.error);
      }
    });
  }

  /** Runs the next FIFO entry. Its effects drain at publication points within that tick. */
  function runTick(work: PhaseWork) {
    switch (work.kind) {
      case 'command': return runCommand(work.batch);
      case 'stroke-idle': return stroke.idleStroke(runtime, work.generation, work.previousTime);
      case 'gpu-loss': return transactions.interrupt('gpu-loss');
      case 'target': return viewport.applyTarget(runtime, work.id, work.target);
      case 'redraw': return viewport.redraw(runtime);
      case 'warm-frame': return viewport.warmFrame(runtime);
      case 'autosave': return storage.autosave(runtime);
      case 'effects': return effectService.updateEffects(runtime);
      case 'save-view': return storage.persistView(runtime, work.timer);
      case 'shutdown': return shutdown();
    }
  }

  /** Drains composition, persistence and observers before the handler replies or releases a fence. */
  function emit(effects: PhaseEffects) {
    if (effects.captureCommit) {
      // State callbacks and observers can inspect the commit immediately. Pin the pixels before either runs.
      storage.markUnsaved(runtime);
      document.persist(requireStore(runtime).capture);
    }

    viewport.applyCompositionEffects(runtime, effects);

    if (effects.saveDue) {
      storage.scheduleSave(runtime);
    }
    if (effects.viewChanged) {
      storage.viewChanged(runtime);
    }
    if (effects.frameDirty) {
      // Keep the legacy clock registration order. A due redraw still enters the same FIFO as a due save.
      viewport.armRedraw(runtime);
      effectService.scheduleEffects(runtime);
    }

    if (effects.observersChanged) {
      for (const observer of observers.values()) {
        observer.changed();
      }
    }
  }

  function drawInline(reason: InlineFrame) {
    return viewport.draw(runtime, reason === 'exact-export');
  }

  function runCommand(input: RuntimeInput) {
    admission.dispatchSeq = input.seq;
    if (middleware?.dispatch) {
      return middleware.dispatch(input, (policy) => dispatch(input.command, policy));
    }

    return dispatch(input.command);
  }

  function background(action: () => Promise<unknown>) {
    return attempt(action).then((result) => {
      if (!result.ok) {
        failure(result.error, false, undefined, true);
      }
    });
  }
}

let nextRuntimeGeneration = 0;

type ImmediateType = 'selection-view' | 'warm' | 'mask-overlay' | 'watch-regions' | 'diagnostics' | 'telemetry';
type QueuedType = Exclude<PaintRuntimeCommand, ObserverCommand>['type'];
type QueuedHandlers = {
  [Type in Exclude<QueuedType, ImmediateType | 'debug-probe' | 'receipts'>]: (runtime: RuntimeState, command: Command<Type>, policy?: MutationPolicy) => void | Promise<void>;
};
