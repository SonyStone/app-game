import { attempt, createTaskQueue, unwrapResult } from './asyncResult';
import { validatePaintModules, type DocumentObserver, type PaintModules } from './composition/contracts';
import { restoreFeatureData } from './composition/documentFeature';
import { paintDebugEnabled } from './paintDebugEnabled';
import type { ObserverCommand, PaintEvent, PaintRuntimeCommand } from './protocol';
import { emptySelection } from './selectionMask';
import { snapshotDocument, type EngineHandoff, type restoreDocument } from './storage';
import { createFailureReporter, systemClock, type Command, type RuntimeClock, type RuntimeContext } from './runtime/context';
import { createDebugService } from './runtime/debugService';
import { createEditService } from './runtime/editService';
import { createIoService } from './runtime/ioService';
import { createLiveService } from './runtime/liveService';
import { createReceiptHashes, dirtyDocumentLayers } from './runtime/receiptDocument';
import { createSelectionService } from './runtime/selectionService';
import { createStorageService } from './runtime/storageService';
import { createStrokeService } from './runtime/strokeService';
import { createEditTransactions, type EditTransaction } from './runtime/transactions';
import { createViewportService } from './runtime/viewportService';

/** Optional host dependencies for an ordered drawing runtime. */
export type PaintRuntimeOptions = {
  /** Uses the host's monotonic clock and timers by default. */
  clock?: RuntimeClock;
};

export type { RuntimeClock } from './runtime/context';

/**
 * Creates a drawing runtime with explicit document, storage and rendering dependencies. Send `init` to open
 * storage and attach the primary target. `dispose` saves and calls `close`; `terminate` queues local teardown.
 */
export function createPaintRuntime(
  emit: (event: PaintEvent) => void,
  close: () => void,
  modules: PaintModules,
  { clock = systemClock }: PaintRuntimeOptions = {}
) {
  validatePaintModules(modules);
  const document = modules.document();
  let featureData = restoreFeatureData(modules.features);
  const resources = modules.resources();
  const observers = new Map<string, ReturnType<DocumentObserver['open']>>();
  const queue = createTaskQueue();
  const lifetime = { active: true };
  const failure = createFailureReporter(post);
  const reportCommandFailure = createFailureReporter(emit);
  const stopTimers: (() => void)[] = [];
  const receiptHashes = paintDebugEnabled ? createReceiptHashes(document, () => storage.store, lifetime, clock) : undefined;
  const transactions = createEditTransactions({
    revision: () => document.revision,
    captureHash: receiptHashes?.capture,
    post: (receipt) => post({ type: 'receipt', receipt })
  });
  const context: RuntimeContext = {
    document, modules, transactions, post, enqueue, background, failure, lifetime, clock,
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
    pendingSaves: () => storage.pendingSaves,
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
    debugEnabled,
    reportGpuFault: () => debug?.notifyGpuFault()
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
      if (receiptHashes) {
        yield* receiptHashes.tiles();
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
    debugEnabled
  });
  const selection = createSelectionService(context, { viewport, storage });
  const edit = createEditService(context, {
    viewport,
    storage,
    selection: () => selection.mask,
    changeSelection: selection.changeSelection
  });
  const stroke = createStrokeService(context, {
    viewport, storage, selection: () => selection.mask, featureData: () => featureData, resources, debugEnabled
  });
  const io = createIoService(context, { viewport, storage, edit, snapshot, replaceDrawing });
  const live = createLiveService(context, { viewport, storage });
  const debug = paintDebugEnabled
    ? createDebugService(context, {
        viewport, storage, shownLayers: edit.shownLayers, isDrawing: () => stroke.drawing,
        isEditingSelection: () => selection.editing,
        observersIdle: () => Promise.all([...observers.values()].map((observer) => observer.whenIdle?.()))
      })
    : undefined;

  const queued = {
    init,
    'mask-paint': viewport.setMaskPaint,
    'debug-probe': debug?.probe,
    receipts: (command) => receiptHashes?.enable(command.hash),
    'brush-resources': stroke.brushResources,
    'brush-command': stroke.brushCommand,
    feature: changeFeature,
    'history-source': edit.setHistorySource,
    debug: viewport.setDebug,
    'adaptive-quality': stroke.setAdaptiveQuality,
    blending: edit.setBlending,
    'pixel-view': viewport.setPixelView,
    'live-tail': stroke.setLiveTail,
    view: viewport.view,
    begin: stroke.begin,
    samples: stroke.samples,
    'replace-stroke': stroke.replace,
    end: () => transactions.interrupt('end'),
    cancel: () => transactions.interrupt('cancel'),
    undo: edit.undoRedo,
    redo: edit.undoRedo,
    layer: edit.layer,
    selection: selection.edit,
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
    import: io.open,
    folder: storage.folder,
    recover: viewport.recover,
    dispose: disposeRuntime
  } satisfies QueuedHandlers;

  try {
    for (const observer of modules.observers ?? []) {
      observers.set(observer.id, observer.open({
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

  return { send, setTarget: viewport.setTarget, terminate };

  function send(command: PaintRuntimeCommand) {
    if (!lifetime.active) {
      return;
    }

    switch (command.type) {
      case 'selection-view': return selection.setView(command);
      case 'warm': return viewport.warmGpu();
      case 'mask-overlay': return viewport.setMaskOverlay(command);
      case 'watch-regions': return viewport.watchRegions(command);
      case 'diagnostics': return viewport.setDiagnostics(command);
      case 'telemetry': return viewport.setTelemetry(command);
      case 'view':
        if (viewport.immediateView(command)) {
          return;
        }
        break;
    }

    const batch = stroke.batch(command);
    if (batch) {
      enqueue(() => dispatch(batch));
    }
  }

  function dispatch(command: PaintRuntimeCommand) {
    if (Object.hasOwn(queued, command.type)) {
      // QueuedHandlers checks the discriminant-to-payload pairing at the table declaration.
      const handle = queued[command.type as keyof QueuedHandlers] as ((command: PaintRuntimeCommand) => void | Promise<void>) | undefined;
      return handle?.(command);
    }

    const observer = observers.get(command.type);
    if (!observer) {
      throw new Error(`No document observer handles "${command.type}".`);
    }

    observer.receive(command as ObserverCommand);
  }

  async function init(command: Command<'init'>) {
    viewport.initialize(command);
    if (paintDebugEnabled) {
      debug?.enable(command.debugBridge === true);
      receiptHashes?.enable(command.debugBridge === true);
    }

    const opened = await storage.open(command);
    if (!opened) {
      return;
    }

    const { previous } = opened;
    if (previous) {
      await transactions.run('import', (op) => {
        const before = document.nodes;
        replaceDocument(previous);
        restoreViewAndFeatures(previous);
        document.persist(storage.requireStore().capture);
        continueHistory(previous.handoff);
        op.complete('committed', dirtyDocumentLayers(before, document.nodes, [], true));
      });
    }

    await viewport.startRenderer();
    const { historySource } = command;
    if (historySource) {
      await transactions.run('history', () => document.restoreHistorySource(historySource));
    }

    const tools = command.tools ?? previous?.handoff?.tools;
    if (tools !== undefined) {
      viewport.renderer!.restoreTools(tools);
    }

    await viewport.draw();
    post({ type: 'ready' });
  }

  /** Feature data has no revision, hash or receipt; changing it commits an active stroke first. */
  async function changeFeature(command: Command<'feature'>) {
    const feature = modules.features.find((candidate) => candidate.id === command.feature);
    if (!feature?.apply) {
      throw new Error(`Document feature "${command.feature}" does not accept commands.`);
    }

    await transactions.interrupt('feature');
    const next = feature.apply(featureData[feature.id], command.command);
    featureData = { ...featureData, [feature.id]: next };
    storage.changed();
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

    if (receiptHashes) {
      await transactions.whenHashed();
    }
    await shutdown();
    emit({ type: 'disposed' });
    close();
  }

  /** Releases local resources after in-flight commands finish, including failed initialization. */
  function terminate() {
    enqueue(shutdown);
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
    release(() => receiptHashes?.cancel());
    release(storage.releaseLock);
    for (const stop of stopTimers.reverse()) {
      release(stop);
    }

    for (const observer of observers.values()) {
      release(() => observer.dispose());
    }

    // Termination always rolls back synchronously.
    release(() => transactions.interrupt('terminate'));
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
    restoreViewAndFeatures(next);
    edit.reset();
    storage.changed();
    viewport.renderer?.reset();
    await viewport.renderer?.prepareOverview(document.layers);
    post({ type: 'restored', camera: viewport.camera, features: reportedFeatures() });
  }

  function replaceDocument(next: ReturnType<typeof restoreDocument>) {
    document.replace(next.nodes, next.activeId, next.linearBlending, next.psdIdentity, next.maskTarget);
  }

  function restoreViewAndFeatures(next: ReturnType<typeof restoreDocument>) {
    viewport.restoreCamera(next.camera);
    featureData = restoreFeatureData(modules.features, next.features);
  }

  /** Continues the previous runtime's history when the handoff belongs to the loaded drawing. */
  function continueHistory(handoff: EngineHandoff | undefined) {
    if (!handoff) {
      return;
    }

    try {
      document.restoreHistory(handoff.history);
    } catch {
      // A different drawing opens with its own empty history.
    }
  }

  function snapshot() {
    return snapshotDocument(
      document.nodes, document.activeId, viewport.camera, featureData, document.linearBlending(),
      document.psdIdentity(), document.activeTarget.type === 'mask'
    );
  }

  function reportedFeatures() {
    return Object.fromEntries(modules.features.map((feature) => [feature.id, featureData[feature.id]]));
  }

  function debugEnabled() {
    return paintDebugEnabled && debug?.enabled === true;
  }

  function post(event: PaintEvent) {
    if (lifetime.active) {
      emit(event);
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

type ImmediateType = 'selection-view' | 'warm' | 'mask-overlay' | 'watch-regions' | 'diagnostics' | 'telemetry';
type QueuedType = Exclude<PaintRuntimeCommand, ObserverCommand>['type'];
type QueuedHandlers = {
  [Type in Exclude<QueuedType, ImmediateType>]:
  ((command: Command<Type>) => void | Promise<void>) | (Type extends 'debug-probe' ? undefined : never);
};
