import { errorMessage } from '@app-game/solid-gpu/errors';
import { attempt, createTaskQueue, unwrapResult } from './asyncResult';
import { validatePaintModules, type DocumentObserver, type PaintModules } from './composition/contracts';
import { restoreFeatureData } from './composition/documentFeature';
import { paintDebugEnabled } from './paintDebugEnabled';
import { createIntentCapture, isIntentProbe } from './intentLog/capture';
import { replayPaintIntents, type IntentReplayHooks } from './intentLog/replay';
import {
  documentOperationDefinition, documentOperationSchema, documentOperations, settleOperationChange, settleOperationFailure,
  type OperationSettlement
} from './operations/documentOperations';
import { modalEditPolicy } from './operations/modalPolicy';
import {
  decodePaintInput, encodePaintOutput,
  type EditMilestone, type IngressWarning, type ObserverCommand, type PaintConnectionEvent, type PaintEvent, type PaintOutputEnvelope,
  type PaintRuntimeCommand
} from './protocol';
import { inputGeneration } from './protocol/envelope';
import { filterPaintSamples, type RecordedMutation } from './protocol/validate';
import { emptySelection } from './selectionMask';
import { snapshotDocument, type EngineHandoff, type restoreDocument } from './storage';
import { createFailureReporter, systemClock, type Command, type RuntimeClock, type RuntimeContext } from './runtime/context';
import { createDebugService } from './runtime/debugService';
import { createEditService } from './runtime/editService';
import { createIoService } from './runtime/ioService';
import { createLiveService } from './runtime/liveService';
import { createEditLifecycle } from './runtime/lifecycle';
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
  /** Observes ordered milestones directly on the runtime. */
  onMilestone?: (milestone: EditMilestone) => void;
  /** Observes normalized v1 commands before batching. Values belong to the runtime and must be treated as immutable. */
  onAdmission?: (input: { generation: number; seq: number; message: PaintRuntimeCommand }) => void;
  /** Set only on the isolated runtime driven by a tape. */
  intentReplay?: IntentReplayHooks;
};

export type { RuntimeClock } from './runtime/context';

/**
 * Creates a drawing runtime with explicit document, storage and rendering dependencies. Send `init` to open
 * storage and attach the primary target. A local event callback pairs with `send`. A wire output pairs with
 * `receive`, which requires v1 envelopes and throws if the first invalid input has no generation for an error reply.
 * `dispose` saves and calls `close`. `terminate` queues local teardown.
 */
export function createPaintRuntime(
  output: ((event: PaintEvent) => void) | { postEnvelope(event: PaintOutputEnvelope): void },
  close: () => void,
  modules: PaintModules,
  { clock = systemClock, onMilestone, onAdmission, intentReplay }: PaintRuntimeOptions = {}
) {
  validatePaintModules(modules);
  let intentCapture: ReturnType<typeof createIntentCapture> | undefined;
  let stoppedCapture: typeof intentCapture;
  let deferredInputs: { command: PaintRuntimeCommand; seq: number }[] | undefined;
  const replays = new Set<AbortController>();
  let disposing = false;
  let nextStrokeIdle = 0;
  /** The queue runs one correlated command at a time, possibly interrupting an unrelated stroke or preview. */
  let activeOperation: { requestId: string; committed: boolean } | undefined;
  const allocateId = intentReplay?.allocateId ?? (() => {
    const id = crypto.randomUUID();
    intentCapture?.allocateId(id);
    return id;
  });
  const document = modules.document({ allocateId, features: restoreFeatureData(modules.features) });
  const legacyIntents = intentReplay?.engineVersion === 1;
  const resources = modules.resources();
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
  let traceIngress = false;
  const stopTimers: (() => void)[] = [];
  const receiptHashes = paintDebugEnabled && (!intentReplay || legacyIntents)
    ? createReceiptHashes(document, () => storage.store, lifetime, clock, legacyIntents ? 1 : 2)
    : undefined;
  const lifecycle = createEditLifecycle({
    identity: () => ({ generation, ingressSeq: dispatchSeq }),
    enabled: () => typeof output !== 'function' || onMilestone !== undefined,
    detailed: () => onMilestone !== undefined || (paintDebugEnabled && debug?.enabled === true && !intentReplay),
    post(lifecycle) {
      onMilestone?.(lifecycle);
      if (typeof output !== 'function') {
        write({ type: 'receipt', lifecycle });
      }
    }
  });
  const transactions = createEditTransactions({
    revision: () => document.revision,
    captureHash: receiptHashes?.capture,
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
    ...(paintDebugEnabled && {
      strokeIdle: intentReplay?.idle ?? {
        setTimeout(run, delay) {
          const capture = intentCapture;
          if (!capture) {
            return clock.setTimeout(run, delay);
          }

          const timer = ++nextStrokeIdle;
          return clock.setTimeout(() => {
            if (intentCapture === capture) {
              capture.idleTimer(timer);
            }
            run();
          }, delay);
        },
        clearTimeout: clock.clearTimeout,
        elapsed(value) {
          intentCapture?.idleElapsed(value);
          return value;
        }
      }
    }),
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
    viewport, storage, selection: () => selection.mask, resources, debugEnabled,
    ...(paintDebugEnabled && {
      replayContact: intentReplay && (legacyIntents
        ? ({ seed, lod }) => ({ seed, lod })
        : () => intentReplay.strokeInputs(dispatchSeq)),
      observePlan: (plan) => {
        if (intentReplay && !legacyIntents) {
          return intentReplay.verifyStroke(dispatchSeq, plan);
        }
        intentCapture?.stroke(dispatchSeq, plan);
      },
      drawProgress(draw: boolean) {
        intentCapture?.progress(draw);
        return intentReplay?.progress(draw) ?? draw;
      }
    })
  });
  const io = createIoService(context, { viewport, storage, edit, snapshot, replaceDrawing });
  const live = createLiveService(context, { viewport, storage });
  const debug = paintDebugEnabled
    ? createDebugService(context, {
        viewport, storage, shownLayers: edit.shownLayers, isDrawing: () => stroke.drawing,
        isEditingSelection: () => selection.editing,
        observersIdle: () => Promise.all([...observers.values()].map((observer) => observer.whenIdle?.())),
        replaySignal: intentReplay?.signal,
        legacyHash: legacyIntents,
        ...(intentReplay ? {} : { intents: runIntentProbe })
      })
    : undefined;

  const queued = {
    init,
    'mask-paint': viewport.setMaskPaint,
    'debug-probe': debug?.probe,
    receipts: (command) => receiptHashes?.enable(command.hash),
    'brush-resources': stroke.brushResources,
    'brush-command': stroke.brushCommand,
    feature: async (command, recordedMutation) => { await changeFeature(command, undefined, recordedMutation); },
    'history-source': (command, recordedMutation) => edit.setHistorySource(command, undefined, recordedMutation),
    debug: viewport.setDebug,
    'adaptive-quality': stroke.setAdaptiveQuality,
    blending: (command, recordedMutation) => edit.setBlending(command, undefined, recordedMutation),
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
    layer: async (command, recordedMutation) => { await edit.changeLayer(command, undefined, recordedMutation); },
    operation: operate,
    selection: (command, recordedMutation) => selection.edit(command, undefined, recordedMutation),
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
    folder: async (command) => { await storage.folder(command); },
    recover: viewport.recover,
    dispose: disposeRuntime
  } satisfies QueuedHandlers;

  try {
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

  return { send, receive, receiveRecordedMutation, setTarget: viewport.setTarget, terminate };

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
        if (traceIngress) {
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

  /** Feeds a validated raw mutation from a tape into its isolated replay queue. */
  function receiveRecordedMutation(command: RecordedMutation, sender: number, seq: number) {
    if (!intentReplay) {
      throw new Error('Recorded Paint mutations require a replay runtime.');
    }

    admit(command, sender, seq, true);
  }

  function admit(command: PaintRuntimeCommand, sender: number, seq: number, recordedMutation = false) {
    if (inputSeq === 0) {
      if (command.type !== 'init') {
        rejectInput('The Paint connection must start with a supported init message.', sender);
        return;
      }
      generation = sender;
      traceIngress = paintDebugEnabled && command.debugBridge === true;
    } else {
      const reason = command.type === 'init' ? 'second-init'
        : sender !== generation ? 'wrong-generation'
        : seq <= inputSeq ? 'out-of-order'
        : undefined;
      if (reason) {
        if (traceIngress) {
          post({ type: 'ingress-warning', reason, generation: sender, seq });
        }
        return;
      }
    }

    inputSeq = seq;
    const normalized = filterPaintSamples(command, reportDiscardedSamples);
    onAdmission?.({ generation, seq, message: normalized });
    dispatchInput(normalized, seq, recordedMutation);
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
    if (traceIngress) {
      const warning: IngressWarning = { type: 'ingress-warning', reason: 'invalid-samples', generation, seq: inputSeq, discarded };
      post(warning);
    }
  }

  function hasObserver(type: ObserverCommand['type']) {
    return observers.has(type);
  }

  function dispatchInput(command: PaintRuntimeCommand, seq: number, recordedMutation = false) {
    if (!lifetime.active) {
      return;
    }

    if (paintDebugEnabled && command.type === 'dispose') {
      cancelReplays();
    }
    if (paintDebugEnabled && deferredInputs) {
      deferredInputs.push({ command, seq });
      return;
    }

    const intentProbe = paintDebugEnabled && debug?.enabled && command.type === 'debug-probe' &&
      isIntentProbe(command.probe.kind) ? command : undefined;
    if (intentProbe?.probe.kind === 'replay-intents') {
      // An isolated runtime owns its GPU and memory store. A pending replay must never hold up this engine's saves.
      void debug?.probe(intentProbe);
      return;
    }
    if (intentProbe) {
      // Defer all ingress across the baseline/stop watermark, including controls that normally run inline.
      deferredInputs = [];
    }

    intentCapture?.admit(seq, command);
    switch (command.type) {
      case 'init':
        // Main-thread startup may deliver init and the first immediate controls in the same turn.
        viewport.initialize(command);
        if (paintDebugEnabled) {
          debug?.enable(command.debugBridge === true);
          receiptHashes?.enable(command.debugBridge === true);
        }
        break;
      case 'selection-view': return selection.setView(command);
      case 'warm': return viewport.warmGpu();
      case 'mask-overlay': return viewport.setMaskOverlay(command);
      case 'watch-regions': return viewport.watchRegions(command);
      case 'diagnostics': return viewport.setDiagnostics(command);
      case 'telemetry': return viewport.setTelemetry(command);
      case 'view':
        if (intentReplay ? !intentReplay.queuedView(seq) : viewport.immediateView(command)) {
          if (intentReplay) {
            viewport.view(command);
          }
          return;
        }
        break;
    }

    const batch = stroke.batch(command);
    if (batch) {
      enqueue(() => {
        dispatchSeq = seq;
        if (intentReplay) {
          return dispatchReplay(batch, seq, recordedMutation);
        }
        if (intentProbe) {
          return dispatchIntentBoundary(intentProbe);
        }
        if (intentCapture && batch.type !== 'dispose' && batch.type !== 'init') {
          return dispatchCaptured(batch, seq, intentCapture);
        }

        return dispatch(batch);
      });
    }
  }

  async function dispatchReplay(command: PaintRuntimeCommand, seq: number, recordedMutation: boolean) {
    const permit = intentReplay?.beforeDispatch(seq);
    if (permit) {
      await permit;
    }

    try {
      // Recorded diagnostic reads keep their queue fence. A probe issued by the replay itself runs normally.
      if (permit && command.type === 'debug-probe' &&
          command.probe.kind !== 'settle' && command.probe.kind !== 'inject-fault') {
        return;
      }
      await dispatch(command, recordedMutation);
    } catch (cause) {
      if (recordedMutation) {
        intentReplay?.recordedMutationFailed(seq, command.type, cause);
      }
      throw cause;
    } finally {
      intentReplay?.afterDispatch(seq);
    }
  }

  async function dispatchCaptured(command: PaintRuntimeCommand, seq: number, capture: NonNullable<typeof intentCapture>) {
    capture.dispatch(seq);
    try {
      const pending = dispatch(command);
      if (pending) {
        await pending;
      }
    } finally {
      capture.complete(seq);
    }
  }

  async function dispatchIntentBoundary(command: Command<'debug-probe'>) {
    try {
      await debug?.probe(command);
    } finally {
      const deferred = deferredInputs;
      deferredInputs = undefined;
      for (const { command, seq } of deferred ?? []) {
        dispatchInput(command, seq);
      }
    }
  }

  function dispatch(command: PaintRuntimeCommand, recordedMutation = false) {
    if (Object.hasOwn(queued, command.type)) {
      // QueuedHandlers checks the discriminant-to-payload pairing at the table declaration.
      const handle = queued[command.type as keyof QueuedHandlers] as
        ((command: PaintRuntimeCommand, recordedMutation: boolean) => void | Promise<void>) | undefined;
      return handle?.(command, recordedMutation);
    }

    const observer = observers.get(command.type);
    if (!observer) {
      throw new Error(`No document observer handles "${command.type}".`);
    }

    observer.receive(command as ObserverCommand);
  }

  async function undoRedo(command: Command<'undo' | 'redo'>, recordedMutation: boolean) {
    if (recordedMutation) {
      await edit.changeHistory(command.type, undefined, recordedMutation);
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
    if (intentReplay?.baseline) {
      const { camera, controls } = intentReplay.baseline;
      viewport.restoreCamera(camera);
      if (controls) {
        viewport.restoreIntentControls(controls.viewport);
        selection.restoreIntentControls(controls.selection);
        stroke.restoreIntentControls(controls.stroke);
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
    const revisions = intentReplay?.baseline.revisions;
    if (revisions) {
      document.restoreRevisions(revisions);
    }

    await viewport.draw();
    if (!viewport.lost) {
      const lastOpId = intentReplay?.baseline.lastOpId;
      if (lastOpId !== undefined) {
        transactions.restoreWatermark(lastOpId);
      }

      post({ type: 'ready' });
    }
  }

  async function runIntentProbe(probe: Extract<import('./debugProtocol').DebugProbe, { kind: `${string}-intents` }>) {
    switch (probe.kind) {
      case 'start-intents': {
        if (typeof output === 'function' || !viewport.renderer || viewport.lost) {
          throw new Error('Paint intent capture needs a ready v1 debug connection.');
        }
        if (intentCapture) {
          throw new Error('Paint intent recording is already active.');
        }
        ensureIntentBoundary();
        const capture = createIntentCapture(clock, { generation, seq: dispatchSeq, lastOpId: transactions.lastOpId }, probe.seed);
        await capture.seal({
          snapshot: snapshot(), read: storage.requireStore().read,
          view: { camera: viewport.camera, size: viewport.size, dpr: viewport.dpr },
          history: probe.history ? document.history() : undefined,
          tools: await viewport.renderer.snapshotTools(),
          controls: { viewport: viewport.intentControls(), selection: selection.intentControls(), stroke: stroke.intentControls() },
          revisions: { document: document.revision, layer: document.layerRevision },
          deviceLimits: viewport.renderer.deviceLimits
        });
        nextStrokeIdle = 0;
        stoppedCapture = undefined;
        intentCapture = capture;
        return { kind: probe.kind } as const;
      }
      case 'stop-intents':
        stopIntentCapture();
        return { kind: probe.kind } as const;
      case 'export-intents':
        stopIntentCapture();
        return { kind: probe.kind, tape: await stoppedCapture!.exportTape() } as const;
      case 'replay-intents': {
        if (disposing) {
          throw new Error('The drawing engine is closing.');
        }
        const canvas = 'ownerDocument' in viewport.canvas
          ? viewport.canvas.ownerDocument.createElement('canvas')
          : new OffscreenCanvas(1, 1);
        const replay = new AbortController();
        replays.add(replay);
        try {
          return { kind: probe.kind, replay: await replayPaintIntents(probe.tape, modules, canvas, {
            ...probe, signal: replay.signal
          }) } as const;
        } finally {
          replays.delete(replay);
        }
      }
    }
  }

  function ensureIntentBoundary() {
    if (transactions.active || selection.editing) {
      throw new Error('Finish the current stroke or edit before changing Paint intent recording.');
    }
  }

  function stopIntentCapture() {
    if (intentCapture) {
      ensureIntentBoundary();
      intentCapture.stop();
      stoppedCapture = intentCapture;
      intentCapture = undefined;
    } else if (!stoppedCapture) {
      throw new Error('Start a Paint intent recording before exporting it.');
    }
  }

  function cancelReplays() {
    disposing = true;
    for (const replay of replays) {
      replay.abort(new Error('Paint intent replay cancelled because the drawing engine is closing.'));
    }
    replays.clear();
  }

  /** Commits a persisted setting without adding a pixel undo step. */
  async function changeFeature(command: Command<'feature'>, requestId?: string, recordedMutation = false) {
    if (recordedMutation && legacyIntents) {
      const next = apply();
      const { feature } = command;
      const current = document.features;
      if (Object.hasOwn(current, feature) && JSON.stringify(current[feature]) === JSON.stringify(next)) {
        return false;
      }

      await transactions.interrupt('feature', undefined, undefined, recordedMutation);
      document.setFeature(feature, next, true);
      storage.changed();
      return true;
    }

    if (!intentReplay || legacyIntents || intentReplay.featureInterruptsStroke) {
      await transactions.interrupt('feature', undefined, undefined, recordedMutation);
    }

    return transactions.run('feature', (op) => {
      if (!document.setFeature(command.feature, apply())) {
        op.skip();
        return false;
      }
      op.complete('committed');
      storage.changed();
      return true;
    }, requestId);

    function apply() {
      const feature = modules.features.find((candidate) => candidate.id === command.feature);
      if (!feature?.apply) {
        throw new Error(`Document feature "${command.feature}" does not accept commands.`);
      }
      return feature.apply(document.features[feature.id], command.command);
    }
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
    write({ type: 'disposed' });
    close();
  }

  /**
   * Releases local resources after in-flight commands finish, including failed initialization. Later in-process sends
   * are ignored.
   */
  function terminate() {
    terminating = true;
    if (paintDebugEnabled) {
      cancelReplays();
    }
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
    intentCapture = stoppedCapture = undefined;
    deferredInputs = undefined;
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

  function debugEnabled() {
    return paintDebugEnabled && debug?.enabled === true;
  }

  function post(event: PaintEvent) {
    if (lifetime.active) {
      write(event);
    }
  }

  function write(event: PaintConnectionEvent, recipient = generation) {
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
  ((command: Command<Type>, recordedMutation: boolean) => void | Promise<void>) | (Type extends 'debug-probe' ? undefined : never);
};
