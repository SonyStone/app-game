import { errorMessage } from '@app-game/solid-gpu/errors';
import { attempt, createTaskQueue, unwrapResult } from '../asyncResult';
import { validatePaintModules, type DocumentObserver, type PaintModules } from '../composition/contracts';
import { restoreFeatureData } from '../composition/documentFeature';
import {
  documentOperationDefinition, documentOperationSchema, documentOperations, settleOperationChange, settleOperationFailure,
  type OperationSettlement
} from '../operations/documentOperations';
import { modalEditPolicy } from '../operations/modalPolicy';
import {
  decodePaintInput, encodePaintOutput,
  type EditMilestone, type IngressWarning, type ObserverCommand, type PaintConnectionEvent, type PaintEvent, type PaintOutputEnvelope,
  type PaintRuntimeCommand
} from '../protocol';
import { inputGeneration } from '../protocol/envelope';
import { filterPaintSamples } from '../protocol/validate';
import { emptySelection } from '../selectionMask';
import { snapshotDocument, type EngineHandoff, type restoreDocument } from '../storage';
import { createFailureReporter, systemClock, type Command, type RuntimeClock, type RuntimeContext } from './context';
import { createEditService } from './editService';
import { createIoService } from './ioService';
import { createLiveService } from './liveService';
import { createEditLifecycle } from './lifecycle';
import { dirtyDocumentLayers } from './receiptDocument';
import { createSelectionService } from './selectionService';
import { createStorageService } from './storageService';
import { createStrokeService } from './strokeService';
import { createEditTransactions, type EditTransaction } from './transactions';
import { createViewportService } from './viewportService';
import type { PaintRuntimeMiddleware, RuntimeInput } from './middleware';
import type { MutationPolicy } from './mutationPolicy';
import { applyFeatureCommand } from './featureCommand';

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
  { clock = systemClock, onMilestone, onAdmission }: PaintRuntimeOptions = {},
  middleware?: PaintRuntimeMiddleware
) {
  validatePaintModules(modules);
  /** The queue runs one correlated command at a time, possibly interrupting an unrelated stroke or preview. */
  let activeOperation: { requestId: string; committed: boolean } | undefined;
  const allocateId = middleware?.allocateId ?? (() => crypto.randomUUID());
  const document = modules.document({ allocateId, features: restoreFeatureData(modules.features) });
  const cache = modules.resources();
  const resources = middleware?.wrapResources?.(cache) ?? cache;
  const initialState = middleware?.initialState;
  const observers = new Map<string, ReturnType<DocumentObserver['open']>>();
  const queue = createTaskQueue();
  const lifetime = { active: true };
  const failure = createFailureReporter(post);
  const reportCommandFailure = createFailureReporter(write);
  let generation = ++nextRuntimeGeneration;
  let inputSeq = 0;
  /** Set by `terminate`; in-process sends after it are ignored so nothing reaches a runtime being torn down. */
  let terminating = false;
  let outputSeq = 0;
  let dispatchSeq = 1;
  const stopTimers: (() => void)[] = [];
  const lifecycle = createEditLifecycle({
    identity: () => ({ generation, ingressSeq: dispatchSeq }),
    enabled: () => typeof output !== 'function' || onMilestone !== undefined,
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
      if (activeOperation && receipt.status === 'committed' && receipt.requestId === activeOperation.requestId) {
        activeOperation.committed = true;
      }
    },
    post: (receipt) => post({ type: 'receipt', receipt })
  });
  const context: RuntimeContext = {
    document, modules, transactions, post, enqueue, background, failure, lifetime, clock, allocateId,
    onCleanup: (cleanup) => { stopTimers.push(cleanup); }
  };

  // The services share a lifetime. Deferred callbacks read their peers after composition completes.
  const viewport = createViewportService(context, {
    getStore: () => storage.store,
    requireStore: () => storage.requireStore(),
    writeInitialCheckpoint: () => storage.writeInitialCheckpoint(),
    viewChanged: () => storage.viewChanged(),
    isSaved: () => storage.saved,
    saveState: () => storage.saveState(),
    reportedFeatures,
    isDrawing: () => stroke.drawing,
    stopIdle: () => stroke.stopIdle(),
    getPaintProgress: () => stroke.paintProgress,
    frameTiming: (renderMs) => stroke.frameTiming(renderMs),
    didPresent: () => stroke.didPresent(),
    animateSelection: (renderer, lost) => selection.framePresented(renderer, lost),
    attachSelection: (renderer) => selection.attach(renderer),
    attachEdit: (renderer) => edit.attach(renderer),
    dropStalePreview: () => edit.dropStalePreview(),
    shownLayers: () => edit.shownLayers(),
    hooks: middleware?.viewport
  });
  const storage = createStorageService(context, {
    openStorage: (name) => modules.storage(name),
    camera: () => viewport.camera,
    snapshot,
    renderer: () => viewport.renderer,
    isDrawing: () => stroke.drawing,
    isEditingSelection: () => selection.editing,
    *extraLiveTiles() {
      yield* edit.stagedTiles();
      yield* selection.clipboardTiles();
      if (middleware?.pinnedTiles) {
        yield* middleware.pinnedTiles();
      }
    },
    replaceDrawing,
    status: viewport.status,
    scheduleDraw: viewport.scheduleDraw,
    notifyChanged() {
      for (const observer of observers.values()) {
        observer.changed();
      }
    },
    onWriteStarted: middleware?.onWriteStarted
  });
  const selection = createSelectionService(context, { viewport, storage });
  const edit = createEditService(context, {
    viewport,
    storage,
    selection: () => selection.mask,
    changeSelection: selection.changeSelection
  });
  const stroke = createStrokeService(context, {
    viewport, storage, selection: () => selection.mask, resources, hooks: middleware?.stroke
  });
  const io = createIoService(context, { viewport, storage, edit, snapshot, replaceDrawing });
  const live = createLiveService(context, { viewport, storage });

  const queued = {
    init,
    'mask-paint': viewport.setMaskPaint,
    'debug-probe': undefined,
    receipts: undefined,
    'brush-resources': stroke.brushResources,
    'brush-command': stroke.brushCommand,
    feature: async (command, policy) => { await changeFeature(command, undefined, policy); },
    'history-source': (command, policy) => edit.setHistorySource(command, undefined, policy),
    debug: viewport.setDebug,
    'adaptive-quality': stroke.setAdaptiveQuality,
    blending: (command, policy) => edit.setBlending(command, undefined, policy),
    'pixel-view': viewport.setPixelView,
    'live-tail': stroke.setLiveTail,
    view: viewport.view,
    begin: stroke.begin,
    samples: stroke.samples,
    'replace-stroke': stroke.replace,
    end: () => transactions.interrupt('end'),
    cancel: () => transactions.interrupt('cancel'),
    undo: undoRedo,
    redo: undoRedo,
    layer: async (command, policy) => { await edit.changeLayer(command, undefined, policy); },
    operation: operate,
    selection: (command, policy) => selection.edit(command, undefined, policy),
    checkpoint: storage.checkpoint,
    save: storage.saveCommand,
    download: io.download,
    'live-list': live.list,
    'live-read': live.read,
    'live-apply': live.apply,
    'pick-color': viewport.pickColor,
    png: io.png,
    psd: io.psd,
    edit: edit.edit,
    import: (command, policy) => io.open(command, policy?.throwImportFailure),
    folder: async (command) => { await storage.folder(command); },
    recover: viewport.recover,
    dispose: disposeRuntime
  } satisfies QueuedHandlers;

  try {
    middleware?.connect?.({
      context, viewport, storage, stroke, selection, snapshot, shownLayers: edit.shownLayers,
      observersIdle: () => Promise.all([...observers.values()].map((observer) => observer.whenIdle?.()))
    });
    for (const observer of modules.observers ?? []) {
      observers.set(observer.id, observer.open({
        clock,
        document,
        storage: () => storage.requireStore(),
        idle: () => lifetime.active && !!storage.store && !stroke.drawing && !storage.importing && !selection.editing && !viewport.warming,
        post,
        onError: (error) => failure(error, false, undefined, true)
      }));
    }
  } catch (error) {
    try {
      releaseResources();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Paint runtime setup and cleanup failed.');
    }
    throw error;
  }

  return { send, receive, receiveValidated, setTarget: viewport.setTarget, terminate };

  /** Reads the transport's first init before accepting more messages, including queued input during startup. */
  function receive(value: unknown) {
    if (!lifetime.active) {
      return;
    }

    if (typeof output === 'function') {
      throw new Error('Use send() for an in-process Paint runtime.');
    }

    const decoded = decodePaintInput(value, hasObserver);
    if (!decoded) {
      const sender = inputGeneration(value);
      // A stale client's malformed message is dropped like its valid ones, not fatal to the current connection.
      if (inputSeq > 0 && sender !== undefined && sender !== generation) {
        if (middleware?.traceIngress?.()) {
          post({ type: 'ingress-warning', reason: 'wrong-generation', generation: sender, seq: 0 });
        }
        return;
      }

      const message = sender === undefined ? 'Expected a v1 Paint protocol envelope.' : 'Invalid Paint protocol message.';
      rejectInput(message, sender);
      return;
    }

    admit(decoded.payload, decoded.generation, decoded.seq);
  }

  /** Admits a payload already validated by the host, preserving wire generation and sequence checks. */
  function receiveValidated(command: PaintRuntimeCommand, sender: number, seq: number) {
    admit(command, sender, seq, true);
  }

  function admit(command: PaintRuntimeCommand, sender: number, seq: number, validated = false) {
    if (!lifetime.active) {
      return;
    }

    if (inputSeq === 0) {
      if (command.type !== 'init') {
        rejectInput('The Paint connection must start with a supported init message.', sender);
        return;
      }
      generation = sender;
    } else {
      const reason = command.type === 'init' ? 'second-init'
        : sender !== generation ? 'wrong-generation'
        : seq <= inputSeq ? 'out-of-order'
        : undefined;
      if (reason) {
        if (middleware?.traceIngress?.()) {
          post({ type: 'ingress-warning', reason, generation: sender, seq });
        }
        return;
      }
    }

    inputSeq = seq;
    const normalized = filterPaintSamples(command, reportDiscardedSamples);
    onAdmission?.({ generation, seq, message: normalized });
    dispatchInput(normalized, seq, validated);
  }

  function rejectInput(message: string, sender: number | undefined) {
    if (inputSeq > 0) {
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

    if (terminating) {
      return;
    }

    inputSeq++;
    dispatchInput(filterPaintSamples(command, reportDiscardedSamples), inputSeq);
  }

  function reportDiscardedSamples(discarded: number) {
    if (middleware?.traceIngress?.()) {
      const warning: IngressWarning = { type: 'ingress-warning', reason: 'invalid-samples', generation, seq: inputSeq, discarded };
      post(warning);
    }
  }

  function hasObserver(type: ObserverCommand['type']) {
    return observers.has(type);
  }

  function dispatchInput(command: PaintRuntimeCommand, seq: number, validated = false) {
    if (!lifetime.active) {
      return;
    }

    if (middleware?.admit) {
      return middleware.admit({ command, generation, seq, validated }, applyInput);
    }
    applyInput();

    function applyInput() {
      if (!lifetime.active) {
        return;
      }

      switch (command.type) {
        case 'init':
          // Main-thread startup may deliver init and the first immediate controls in the same turn.
          viewport.initialize(command);
          break;
        case 'selection-view': return selection.setView(command);
        case 'warm': return viewport.warmGpu();
        case 'mask-overlay': return viewport.setMaskOverlay(command);
        case 'watch-regions': return viewport.watchRegions(command);
        case 'diagnostics': return viewport.setDiagnostics(command);
        case 'telemetry': return viewport.setTelemetry(command);
        case 'view': {
          const queueView = middleware?.queueView?.(seq);
          if (queueView === false) {
            return viewport.view(command);
          }
          if (queueView === undefined && viewport.immediateView(command)) {
            return;
          }
          break;
        }
      }

      const batch = stroke.batch(command);
      if (batch) {
        enqueue(() => {
          dispatchSeq = seq;
          if (middleware?.dispatch) {
            const input: RuntimeInput = { command: batch, generation, seq, validated };
            return middleware.dispatch(input, (policy) => dispatch(batch, policy));
          }
          return dispatch(batch);
        });
      }
    }
  }

  function dispatch(command: PaintRuntimeCommand, policy?: MutationPolicy) {
    if (Object.hasOwn(queued, command.type)) {
      // QueuedHandlers checks the discriminant-to-payload pairing at the table declaration.
      const handle = queued[command.type as keyof QueuedHandlers] as
        ((command: PaintRuntimeCommand, policy?: MutationPolicy) => void | Promise<void>) | undefined;
      return handle?.(command, policy);
    }

    const observer = observers.get(command.type);
    if (!observer) {
      throw new Error(`No document observer handles "${command.type}".`);
    }

    observer.receive(command as ObserverCommand);
  }

  async function undoRedo(command: Command<'undo' | 'redo'>, policy?: MutationPolicy) {
    if (policy?.directHistory) {
      await edit.changeHistory(command.type, undefined, policy);
    } else {
      await edit.undoRedo(command);
    }
  }

  /** Runs a validated document operation and replies after state publication. */
  async function operate({ operation: input, requestId }: Command<'operation'>) {
    const execution = { requestId, committed: false };
    activeOperation = execution;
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
      activeOperation = undefined;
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
          return edit.changeHistory('undo', requestId);
        case documentOperations.redo.id:
          return edit.changeHistory('redo', requestId);
        case documentOperations.layer.id:
          return edit.changeLayer({ type: 'layer', action: operation.params }, requestId);
        case documentOperations.opacity.id: {
          const { id, opacity } = operation.params;
          return edit.changeLayer({ type: 'layer', action: { type: 'update', id, patch: { opacity } } }, requestId);
        }
        case documentOperations.maskOverlay.id:
          viewport.setMaskOverlay({ type: 'mask-overlay', ...operation.params });
          return { status: 'committed' };
        case documentOperations.maskPaint.id:
          viewport.setMaskPaint({ type: 'mask-paint', ...operation.params });
          return { status: 'committed' };
        case documentOperations.blending.id:
          await edit.setBlending({ type: 'blending', ...operation.params }, requestId);
          return settleOperationChange(execution.committed, 'The blending mode is unchanged.');
        case documentOperations.selectionPixels.id:
          await selection.edit({ type: 'selection', ...operation.params }, requestId);
          return settleOperationChange(
            execution.committed,
            operation.params.action === 'copy' ? 'Copied selection to the clipboard.' : 'No document pixels changed.'
          );
        case documentOperations.import.id:
          await transactions.run('import', (op) => io.importDrawing({ type: 'import', ...operation.params }, op), requestId);
          return { status: 'committed' };
        case documentOperations.download.id:
          await io.download({ type: 'download' });
          return { status: 'committed' };
        case documentOperations.png.id:
          await io.png({ type: 'png', ...operation.params });
          return { status: 'committed' };
        case documentOperations.psd.id:
          await io.psd({ type: 'psd', ...operation.params });
          return { status: 'committed' };
        case documentOperations.historySource.id:
          await edit.setHistorySource({ type: 'history-source', id: operation.params.id }, requestId);
          return settleOperationChange(execution.committed, 'The history source is unchanged.');
        case documentOperations.feature.id:
          return settleOperationChange(
            await changeFeature({ type: 'feature', ...operation.params }, requestId), 'The feature settings are unchanged.'
          );
        case documentOperations.folder.id: {
          const changed = await storage.folder({ type: 'folder', ...operation.params }, requestId);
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
      }
    }
  }

  async function init(command: Command<'init'>) {
    const opened = await storage.open(command);
    if (!opened) {
      return;
    }

    const { previous } = opened;
    if (previous) {
      await transactions.run('import', (op) => {
        const before = document.nodes;
        replaceDocument(previous);
        viewport.restoreCamera(previous.camera);
        document.persist(storage.requireStore().capture);
        continueHistory(previous.handoff);
        op.complete('committed', dirtyDocumentLayers(before, document.nodes, [], true));
      });
    }

    const tools = command.tools ?? previous?.handoff?.tools;
    if (initialState) {
      const { camera, controls } = initialState;
      viewport.restoreCamera(camera);
      if (controls) {
        viewport.restoreControls(controls.viewport);
        selection.restoreControls(controls.selection);
        stroke.restoreControls(controls.stroke);
        for (const resource of controls.stroke.resources) {
          cache.put(resource);
        }
      }
    }

    if (!(await viewport.startRenderer())) {
      return;
    }
    const { historySource } = command;
    if (historySource) {
      await transactions.run('history', () => document.restoreHistorySource(historySource));
    }

    if (tools !== undefined) {
      viewport.renderer!.restoreTools(tools);
    }
    const revisions = initialState?.revisions;
    if (revisions) {
      document.restoreRevisions(revisions);
    }

    await viewport.draw();
    if (!viewport.lost) {
      const lastOpId = initialState?.lastOpId;
      if (lastOpId !== undefined) {
        transactions.restoreWatermark(lastOpId);
      }

      post({ type: 'ready' });
    }
  }

  /** Commits a persisted setting without adding a pixel undo step. */
  async function changeFeature(command: Command<'feature'>, requestId?: string, policy?: MutationPolicy) {
    if (middleware?.interruptOnFeature !== false) {
      await transactions.interrupt('feature', undefined, undefined, policy?.editModal);
    }

    return transactions.run('feature', (op) => {
      if (!document.setFeature(command.feature, applyFeatureCommand(context, command))) {
        op.skip();
        return false;
      }
      op.complete('committed');
      storage.changed();
      return true;
    }, requestId);
  }

  async function disposeRuntime(command: Command<'dispose'>) {
    await transactions.interrupt('dispose');
    // An engine that never opened storage has nothing to save.
    if (storage.store) {
      storage.clearScheduledSave();
      await storage.save(command.handoff ? async () => ({
        version: 1,
        history: document.history(),
        ...(viewport.renderer ? { tools: await viewport.renderer.snapshotTools() } : {})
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
    terminating = true;
    middleware?.stop?.();
    enqueue(shutdown);
    return queue.drain();
  }

  async function shutdown() {
    try {
      releaseResources();
    } finally {
      if (storage.store) {
        unwrapResult(await storage.requireStore().close());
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
    release(storage.releaseLock);
    for (const stop of stopTimers.reverse()) {
      release(stop);
    }

    for (const observer of observers.values()) {
      release(() => observer.dispose());
    }

    // Termination always rolls back synchronously.
    release(() => transactions.interrupt('terminate'));
    release(() => lifecycle.close());
    release(viewport.destroy);
    release(stroke.disposeResources);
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

  /** Replaces the drawing after an import or folder open, with its tiles already in storage. */
  async function replaceDrawing(next: ReturnType<typeof restoreDocument>, op: EditTransaction) {
    await transactions.interrupt('replace-drawing');
    selection.changeSelection(emptySelection);
    const before = document.nodes;
    replaceDocument(next);
    op.complete('committed', dirtyDocumentLayers(before, document.nodes, [], true));
    viewport.syncBlending();
    viewport.restoreCamera(next.camera);
    edit.reset();
    storage.changed();
    viewport.renderer?.reset();
    await viewport.renderer?.prepareOverview(document.layers);
    post({ type: 'restored', camera: viewport.camera, features: reportedFeatures() });
  }

  function replaceDocument(next: ReturnType<typeof restoreDocument>) {
    document.replace(next.nodes, next.activeId, next.linearBlending, next.psdIdentity, next.maskTarget,
      restoreFeatureData(modules.features, next.features));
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

  function snapshot() {
    return snapshotDocument(
      document.nodes, document.activeId, viewport.camera, document.features, document.linearBlending(),
      document.psdIdentity(), document.activeTarget.type === 'mask'
    );
  }

  function reportedFeatures() {
    return Object.fromEntries(modules.features.map(({ id }) => [id, document.features[id]]));
  }

  function post(event: PaintEvent) {
    if (lifetime.active) {
      write(event);
    }
  }

  function write(event: PaintConnectionEvent, recipient = generation) {
    event = middleware?.publish?.(event) ?? event;
    if (typeof output !== 'function') {
      output.postEnvelope(encodePaintOutput(event, recipient, ++outputSeq));
    } else if (event.type !== 'receipt' || 'receipt' in event) {
      output(event);
    }
  }

  function enqueue(action: () => void | Promise<void>) {
    void queue.run(() => (lifetime.active ? action() : undefined)).then((result) => {
      if (!result.ok) {
        reportCommandFailure(result.error);
      }
    });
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
  [Type in Exclude<QueuedType, ImmediateType>]:
  ((command: Command<Type>, policy?: MutationPolicy) => void | Promise<void>) |
  (Type extends 'debug-probe' | 'receipts' ? undefined : never);
};
