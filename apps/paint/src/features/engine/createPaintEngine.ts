import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '@app-game/paint-core/brush';
import type { Camera, Point } from '@app-game/paint-core/camera';
import type { ColorSample, PickedColor } from '@app-game/paint-core/colorSample';
import { createDocument } from '@app-game/paint-core/document';
import type { DebugProbe } from '@app-game/paint-core/debugProtocol';
import type { DocumentRect } from '@app-game/paint-core/layersInView';
import type { LiveListing, LiveTileBytes } from '@app-game/paint-core/liveDrawing';
import type { CheckpointedEvent, EditReceipt, ObserverCommand, ObserverEvent, PaintEvent, SelectionEvent, StateEvent, TelemetryEvent } from '@app-game/paint-core/protocol';
import { emptySummary } from '@app-game/paint-core/selectionMask';
import { gpuError } from '@app-game/solid-gpu/errors';
import type { WorkerFailure } from '@app-game/solid-gpu/worker/workerProtocol';
import { createEventListener } from '@solid-primitives/event-listener';
import { err, ok, type Result } from 'neverthrow';
import { createEffect, createMemo, createSignal, latest, onCleanup, onSettled, untrack, type Accessor } from 'solid-js';
import { createImmediateSignal } from '../../shared/createImmediateSignal';
import { downloadBlob } from '../../shared/downloadBlob';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import { ring } from '../debug/paintTrace';
import { createEngineRpc } from './createEngineRpc';
import {
  openPaintTransport,
  type EngineCommand,
  type EngineInit,
  type ExecutionMode,
  type PaintTransport
} from './openPaintTransport';

/**
 * Runs the drawing engine for one editor: a connection per mounted canvas, the worker/main-thread switch and the
 * document state the engine reports. Editor UI state lives in other features and outlives connections.
 * Must be created within a Solid owner.
 *
 * Switching modes checkpoints the document (with renderer tool state), disposes the engine, and then changes `mode`;
 * the caller keys the canvas on `mode`, so Solid replaces only the canvas, whose `connect` starts the new engine.
 * A switch that gets no reply within `switchTimeoutMs` is abandoned before the checkpoint, or completed after it.
 *
 * Pending changes are saved when the page is hidden or unloaded, and the first change asks the browser to keep the
 * origin's storage persistent so that drawings are not evicted under storage pressure.
 */
export function createPaintEngine(options: {
  /** Developer switches, sent to every connection whenever it becomes ready and whenever they change. */
  settings: { debug: Accessor<boolean>; liveTail: Accessor<boolean>; adaptiveQuality: Accessor<boolean> };
  /** Reports engine failures; `undefined` clears the previous one when a new connection starts. */
  onError: (error: PaintError | undefined) => void;
  /** Receives the engine's selection summary and clipboard state, and an empty selection when an engine is replaced. */
  onSelection: (event: SelectionEvent) => void;
  /**
   * Runs when a connection reports `ready`, before `ready` becomes true: for example re-uploading the selected brush
   * preset. Returns `undefined` when there is nothing to prepare. A failure keeps the engine paused.
   */
  prepare?: () => Promise<Result<void, PaintError>> | undefined;
  /**
   * Per-frame timing for the performance monitor. While `enabled`, every connection sends `frame` events, with its CPU
   * submission time and its wait for submitted GPU work, to `receive` once the frame's GPU work has finished.
   */
  frames?: { enabled: Accessor<boolean>; receive: (event: FrameEvent) => void };
  /** Session-owned observers resubscribe when a replacement connection becomes editable. */
  observers?: readonly EngineObserver[];
  /**
   * Hands over a file the engine made for the user, such as an exported PNG; a browser download by default. The
   * Android shell app saves it natively instead (see `saveFile`).
   */
  save?: (blob: Blob, name: string) => void;
  /** The storage engines open, `paint-studio` by default; a live viewer's starts with `live:`, kept in memory. */
  storageName?: string;
  /**
   * How long the first engine waits for the drawing's storage while another tab holds it, 5 s by default: longer in a
   * tab that the drawing is being moved to (see `moveOut`), while the old tab writes the last changes.
   */
  storageWaitMs?: number;
  /** Observes the primary editor connection when a debug build opts in. */
  debug?: EngineDebugObserver;
}) {
  const debug = paintDebugEnabled ? options.debug : undefined;
  const receipts = debug ? ring<EditReceipt>(100) : undefined;
  /** One mounted engine; a new object, even with the same mode, remounts the canvas and starts a new engine. */
  const [session, setSession] = createSignal<{ mode: ExecutionMode }>({ mode: initialMode() });
  const mode = () => session().mode;
  const [switchTarget, setSwitchTarget, requestedSwitch] = createImmediateSignal<ExecutionMode | undefined>(undefined);
  const [ready, setReady] = createSignal(false);
  const [state, setState] = createSignal(createDocument().state());
  const [saveState, setSaveState] = createSignal<StateEvent['saveState']>('saved');
  const [folder, setFolder] = createSignal<StateEvent['folder']>(undefined, {
    equals: (a, b) =>
      a === b ||
      (!!a &&
        !!b &&
        a.name === b.name &&
        a.access === b.access &&
        a.writing === b.writing &&
        a.pending === b.pending &&
        a.error === b.error)
  });
  const [missingTiles, setMissingTiles] = createSignal(0);
  const [transaction, setTransaction] = createSignal<StateEvent['transaction']>(undefined, {
    equals: (a, b) => a === b || (!!a && !!b && a.opId === b.opId && a.kind === b.kind)
  });
  const [metrics, setMetrics] = createSignal({ tiles: 0, gpu: 0, ms: 0 });
  const [paging, setPaging] = createSignal<EnginePaging>({});
  /** Demand releases run during subtree disposal, including disposal inside an owned computation. */
  const [telemetrySubscribers, setTelemetrySubscribers] = createSignal(0, { ownedWrite: true });
  const telemetryEnabled = createMemo(() => telemetrySubscribers() > 0);
  const [maskView, setMaskView] = createSignal<MaskView>(
    { overlay: false, paint: 'reveal' },
    { equals: (a, b) => a.overlay === b.overlay && a.paint === b.paint }
  );
  /** Whether the drawing's storage belongs to another engine; see the `storage-lock` event and `moveOut`. */
  const [storageLock, setStorageLock] = createSignal<'busy' | 'lost' | 'moved'>();
  /** The next engine takes the drawing's storage from the one holding it; see `takeOver`. */
  let takeOverNext = false;
  /** Tile keys last reported by the engine; toggling the wireframe and `replace` clear them. */
  const [debugTiles, setDebugTiles] = createSignal<string[]>(() => {
    options.settings.debug();
    return [];
  });
  const [restored, setRestored] = createSignal<RestoredView>();
  const [layersInRegions, setLayersInRegions] = createSignal<Readonly<Record<string, readonly string[]>>>(
    {},
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) }
  );
  const [layersInView, setLayersInView] = createSignal<readonly string[]>([], {
    equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index])
  });
  const switching = () => switchTarget() !== undefined;
  const canEdit = () => ready() && !switching();

  const rpc = createEngineRpc<EngineReplies>({
    timeoutMs: requestTimeoutMs,
    failures: {
      resources: (message) => brushError('upload', message),
      command: (message) => brushError('command', message)
    }
  });
  /** Resource ids resident in the current connection's cache; a new engine starts empty. */
  const resident = new Set<string>();
  /** The connection of the mounted canvas, while it accepts commands. */
  let connection: PaintTransport | undefined;
  /** Renderer tools and history source moving from a checkpointed engine to its replacement. */
  let handoff: Pick<EngineInit, 'tools' | 'historySource'> = {};
  /** Ends the current connection's stalled switch; set by `connect`. */
  let expireSwitch: (() => void) | undefined;
  /** Hands the current connection's drawing over; set by `connect`, see `moveOut`. */
  let handOver: (() => Promise<boolean>) | undefined;
  /** Only the first engine waits `storageWaitMs`; later ones replace an engine of this tab. */
  let storageWaitMs = options.storageWaitMs;
  let switchTimer: ReturnType<typeof setTimeout> | undefined;
  let persistenceRequested = false;
  /** Whether a stroke is in progress; read only by synchronous guards, so it needs no signal. */
  let drawing = false;
  const isDrawing = () => drawing;

  syncWhenEditable(options.settings.adaptiveQuality, (enabled) => ({ type: 'adaptive-quality', enabled }));
  syncWhenEditable(options.settings.liveTail, (enabled) => ({ type: 'live-tail', enabled }));
  syncWhenEditable(options.settings.debug, (enabled) => ({ type: 'debug', enabled }));
  syncWhenEditable(telemetryEnabled, (enabled) => ({ type: 'telemetry', enabled }));

  if (options.frames) {
    syncWhenEditable(options.frames.enabled, (enabled) => ({ type: 'diagnostics', enabled }));
  }

  for (const observer of options.observers ?? []) {
    syncWhenEditable(observer.command, (command) => command);
  }

  // Mobile browsers may discard a hidden page without another event, so save as soon as it is hidden.
  createEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveNow();
    }
  });
  createEventListener(window, 'pagehide', saveNow);
  onCleanup(endSwitchWait);

  return {
    /** The mounted engine; key the canvas on it so a switch or restart replaces the canvas. */
    session,
    /** Execution mode of the mounted engine. */
    mode,
    /** True from a switch request until the replacement engine is ready or the switch fails. */
    switching,
    /** The connected engine has initialized and restored the document. */
    ready,
    /** The engine accepts document commands: ready and not switching. */
    canEdit,
    /** Document layers, history and selection state; replaced only when the revision changes. */
    state,
    /** Autosave progress: completed changes are `saving` until written, a stroke in progress is `unsaved`. */
    saveState,
    /** Drawing-folder status reported on `state`, if the drawing is kept in a folder on disk. */
    folder,
    /** Count of tiles the drawing refers to that storage lost; reported on `state` so notices need no telemetry. */
    missingTiles,
    /** Active edit transaction holding a preview (e.g. a stroke or transform); undefined when idle. */
    transaction,
    /** GPU cache bytes, resident tiles and the last frame's CPU submission time; updated while telemetry is subscribed. */
    metrics,
    /** Storage, virtual texture and readback statistics for the canvas wireframe; updated while telemetry is subscribed. */
    paging,
    /**
     * Subscribes the caller's Solid owner to on-demand `telemetry` events (ref-counted across subscribers and re-sent
     * on engine replacement). Returns an idempotent early-release function. Must be called within a Solid owner.
     */
    subscribeTelemetry,
    /**
     * How masks are painted, as the engine last reported: whether the red overlay shows (`mask-overlay`) and whether
     * strokes and fills on a mask reveal or hide (`mask-paint`).
     */
    maskView,
    /** Occupied tile keys while the canvas wireframe is enabled; empty while it is off. */
    debugTiles,
    /** Camera and symmetry of a loaded, imported or replaced document; UI state resets from it. */
    restored,
    /**
     * `busy` while the drawing is open in another tab, so this engine cannot open it; `lost` once another tab took it
     * over, after which this engine no longer saves; `moved` once `moveOut` started handing it to another tab.
     * `takeOver` takes it back.
     */
    storageLock,
    /** Ids of the layers with paint in the view, bottom to top, as the engine last reported. */
    layersInView,
    /** For each region named by a `watch-regions` command, the ids of the layers with paint in it, bottom to top. */
    layersInRegions,
    /** Whether a stroke is in progress, including `begin` sent earlier in the current event. */
    isDrawing,
    /** Whether a brush command is waiting for the engine. */
    commandBusy: () => rpc.busy('command'),
    /** Like `commandBusy`, including a command started earlier in the current event. */
    isCommandBusy: () => rpc.isBusy('command'),
    connect,
    send,
    switchMode,
    restart,
    takeOver,
    moveOut,
    putResources,
    runBrushCommand,
    pickColor,
    runEdit,
    liveList,
    liveRead,
    exportFile,
    importFile,
    debug: receipts && {
      receipts: receipts.items,
      clearReceipts: receipts.clear,
      // Concurrent settlement calls can share the idle condition without waiting on one another's fences.
      pendingRequests: () => rpc.pendingCount() - rpc.pendingCount('settle'),
      probe: (probe: DebugProbe, signal = new AbortController().signal) =>
        rpc.request(
          probe.kind === 'settle' ? 'settle' : 'probe',
          (requestId) => post({ type: 'debug-probe', requestId, probe }),
          { signal }
        )
    }
  };

  /**
   * Opens an engine for the mounted `canvas` in `executionMode`, normally the current `mode`, and returns its
   * disconnect function; call it under the canvas's owner. Disconnecting asks the engine to save and dispose, and
   * closes the transport when it has, or after `disposeGraceMs`.
   */
  function connect(canvas: HTMLCanvasElement, executionMode: ExecutionMode): () => void {
    rpc.disconnect();
    resident.clear();
    drawing = false;
    options.onError(undefined);
    setStorageLock(undefined);
    const takeOver = takeOverNext;
    takeOverNext = false;
    let phase: 'active' | 'closing' | 'closed' = 'active';
    let firstState = true;
    let retiring = false;
    /** Advances on every `ready` and recoverable error, so a slow `prepare` cannot mark a newer state ready. */
    let readiness = 0;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const init: EngineInit = {
      size: { width: canvas.clientWidth, height: canvas.clientHeight },
      dpr: devicePixelRatio,
      ...handoff,
      ...(debug ? { debugBridge: true } : {}),
      ...(options.storageName ? { storageName: options.storageName } : {}),
      ...(takeOver ? { takeOver } : {}),
      ...(storageWaitMs === undefined ? {} : { storageWaitMs })
    };
    const opened = openPaintTransport(executionMode, canvas, init, { message: receive, error: fail });
    if (opened.isErr()) {
      // A replacement engine that cannot start ends the switch, so the editor is not left waiting for it.
      endSwitchWait();
      setSwitchTarget(undefined);
      options.onError(opened.error);
      debug?.error(opened.error);
      return () => {};
    }

    const transport = opened.value;
    connection = transport;
    debug?.command({ type: 'init', ...init });
    expireSwitch = stall;
    storageWaitMs = undefined;
    /** Settles the promise of a `handOver` in progress with whether the engine disposed. */
    let closed: ((disposed: boolean) => void) | undefined;
    handOver = () => {
      if (phase !== 'active' || connection !== transport) {
        return Promise.resolve(false);
      }

      readiness++;
      setReady(false);
      const done = new Promise<boolean>((resolve) => (closed = resolve));
      disconnect(true);
      return done;
    };
    // `connect` runs in the canvas's effect callback, where a read must be explicitly untracked.
    if (untrack(requestedSwitch) !== undefined) {
      // The replacement engine of a switch gets the same budget to become ready.
      switchTimer = setTimeout(stall, switchTimeoutMs);
    }

    return disconnect;

    function receive(event: PaintEvent) {
      if (phase !== 'closed') {
        if (event.type === 'receipt') {
          receipts?.push(event.receipt);
        }
        debug?.event(event);
      }

      if (phase === 'closing') {
        if (event.type === 'disposed' || event.type === 'error') {
          close(event.type === 'disposed');
        }

        return;
      }

      if (phase === 'closed' || connection !== transport) {
        return;
      }

      if (receiveReply(event)) {
        return;
      }

      switch (event.type) {
        case 'receipt':
        case 'debug-progress':
          break;
        case 'checkpointed':
          retire(event);
          break;
        case 'disposed':
          replace();
          break;
        case 'selection':
          options.onSelection(event);
          break;
        case 'storage-lock':
          setStorageLock(event.state);
          if (event.state === 'lost') {
            // Another tab draws now; edits here would not be saved.
            readiness++;
            setReady(false);
          }

          break;
        case 'ready':
          void finishReady();
          break;
        case 'restored':
          setRestored({ camera: event.camera, features: event.features ?? {} });
          break;
        case 'state':
          update(event);
          break;
        case 'telemetry':
          updateTelemetry(event);
          break;
        case 'error':
          options.onError(runtimeError(event));
          if (event.background) {
            // Autosave and cleanup failures leave strokes and switches in progress untouched.
            break;
          }

          drawing = false;
          if (retiring) {
            // The engine checkpointed and failed while disposing; it cannot take edits, so finish the switch.
            replace();
            break;
          }

          endSwitchWait();
          setSwitchTarget(undefined);
          if (event.recoverable) {
            readiness++;
            setReady(false);
          }

          break;
        case 'download':
          (options.save ?? downloadBlob)(event.blob, event.name);
          break;
        case 'frame':
          options.frames?.receive(event);
          break;
        default:
          for (const observer of options.observers ?? []) {
            observer.receive(event);
          }
          break;
      }
    }

    /** A checkpoint requested by `switchMode` succeeded: keep its tools and dispose this engine. */
    function retire(event: CheckpointedEvent) {
      if (requestedSwitch() === undefined || retiring) {
        return;
      }

      handoff = { tools: event.tools, historySource: event.historySource };
      retiring = true;
      postCommand(transport, { type: 'dispose' });
    }

    /** No reply within the switch budget: keep a live engine, or replace one that was already told to dispose. */
    function stall() {
      if (connection !== transport || requestedSwitch() === undefined) {
        return;
      }

      if (retiring) {
        replace();
        return;
      }

      setSwitchTarget(undefined);
      options.onError(engineError('timeout', 'The drawing engine did not prepare the switch. Try again.'));
    }

    /** The retired engine saved and disposed itself; changing `mode` remounts the canvas for the new engine. */
    function replace() {
      const target = requestedSwitch();
      if (target === undefined) {
        return;
      }

      endSwitchWait();
      close();
      connection = undefined;
      setReady(false);
      setFolder(undefined);
      setMissingTiles(0);
      setTransaction(undefined);
      setDebugTiles([]);
      setPaging({});
      setMetrics({ tiles: 0, gpu: 0, ms: 0 });
      options.onSelection(emptySelection);
      setSession({ mode: target });
    }

    async function finishReady() {
      const current = ++readiness;
      const preparing = options.prepare?.();
      if (preparing) {
        setReady(false);
        const prepared = await preparing;
        if (connection !== transport || readiness !== current) {
          return;
        }

        if (prepared.isErr()) {
          setSwitchTarget(undefined);
          options.onError(prepared.error);
          return;
        }
      }

      handoff = {};
      setReady(true);
      endSwitchWait();
      setSwitchTarget(undefined);
      rememberMode(executionMode);
    }

    function update(event: StateEvent) {
      if (firstState) {
        setRestored({ camera: event.camera, features: event.features ?? {} });
      }

      if (firstState || event.document.revision !== latest(state).revision) {
        setState(event.document);
      }

      if (event.layersInView) {
        setLayersInView(event.layersInView);
      }

      if (event.layersInRegions) {
        setLayersInRegions(event.layersInRegions);
      }

      setMaskView({ overlay: event.maskOverlay ?? false, paint: event.maskPaint ?? 'reveal' });
      setSaveState(event.saveState);
      if (event.saveState !== 'saved') {
        requestPersistentStorage();
      }

      setFolder(event.folder);
      setMissingTiles(event.missingTiles ?? 0);
      setTransaction(event.transaction);
      firstState = false;
    }

    function updateTelemetry(event: TelemetryEvent) {
      setPaging((previous) => ({
        storage: event.storage,
        virtual: event.virtual,
        rasterDraws: event.rasterDraws,
        readback: event.readback,
        debugPages: event.debugPages ?? previous.debugPages
      }));
      if (event.debugTiles) {
        setDebugTiles(event.debugTiles);
      }

      setMetrics({ tiles: event.residentTiles, gpu: event.gpuBytes, ms: event.renderMs });
    }

    /**
     * The worker or the main-thread engine failed; input stays disabled until `restart`. The transport stays open:
     * a worker survives an uncaught exception, so it can still save when hidden and on the restart's `dispose`.
     */
    function fail(failure: WorkerFailure) {
      if (phase !== 'active' || connection !== transport) {
        return;
      }

      rpc.disconnect();
      options.onSelection(emptySelection);
      // The failed engine discarded any stroke in progress; the next pen-down must start a new one.
      drawing = false;
      setTransaction(undefined);
      endSwitchWait();
      setSwitchTarget(undefined);
      setReady(false);
      const error = engineError('stopped', transportFailureMessage(failure), failure);
      options.onError(error);
      debug?.error(error);
    }

    /** With `handoff`, the engine saves its undo history for the next engine; see `moveOut`. */
    function disconnect(handoff = false) {
      if (connection === transport) {
        connection = undefined;
        rpc.disconnect();
      }

      if (phase !== 'active') {
        return;
      }

      phase = 'closing';
      postCommand(transport, handoff ? { type: 'dispose', handoff } : { type: 'dispose' });
      graceTimer = setTimeout(close, disposeGraceMs);
    }

    function close(disposed = false) {
      clearTimeout(graceTimer);
      phase = 'closed';
      transport.close();
      closed?.(disposed);
    }
  }

  /**
   * Sends a document or view command to the connected engine, in order. Commands are dropped while the engine is
   * switching or when no engine is connected; `begin`, `end` and `cancel` also track whether a stroke is in progress.
   */
  function send(command: EngineCommand) {
    // View and selection effects also send from effect callbacks, where a read must be explicitly untracked.
    if (untrack(requestedSwitch) !== undefined) {
      return;
    }

    if (command.type === 'begin') {
      drawing = true;
    }

    if (command.type === 'end' || command.type === 'cancel') {
      drawing = false;
    }

    if (connection) {
      postCommand(connection, command).mapErr(options.onError);
    }
  }

  /**
   * Starts switching to `next`: the engine checkpoints the document, then `mode` changes once it has disposed.
   * Returns false, without side effects, when `next` is current, the engine is not ready or a stroke is in progress.
   */
  function switchMode(next: ExecutionMode): boolean {
    if (next === latest(mode) || !latest(ready) || requestedSwitch() !== undefined || isDrawing()) {
      return false;
    }

    setSwitchTarget(next);
    endSwitchWait();
    switchTimer = setTimeout(() => expireSwitch?.(), switchTimeoutMs);
    post({ type: 'checkpoint', includeTools: true }).mapErr(options.onError);
    return true;
  }

  function endSwitchWait() {
    clearTimeout(switchTimer);
    switchTimer = undefined;
  }

  /**
   * Replaces an engine that is not ready, for example one that stopped or never finished starting, with a new engine
   * in `next` mode. The old engine is asked to save and dispose, as on any disconnect; the new one restores the saved
   * document. Renderer tools are not carried over, unlike `switchMode`. Returns false while the engine is ready or a
   * switch is in progress.
   */
  function restart(next: ExecutionMode = latest(mode)): boolean {
    if (latest(ready) || requestedSwitch() !== undefined) {
      return false;
    }

    options.onSelection(emptySelection);
    setSession({ mode: next });
    return true;
  }

  /**
   * Starts a new engine that takes the drawing's storage from the engine holding it, such as Paint in another tab,
   * which then stops saving; see `storageLock`.
   */
  function takeOver() {
    takeOverNext = true;
    endSwitchWait();
    setSwitchTarget(undefined);
    options.onSelection(emptySelection);
    setSession({ mode: latest(mode) });
  }

  /**
   * Hands the drawing to Paint in another tab, such as a new one opened because Chrome stopped reporting pen hover
   * here: the engine commits a stroke in progress, saves the drawing with its undo history and renderer tools, and
   * stops, so that the next engine to open the drawing continues them. `storageLock` becomes `moved` at once; `takeOver`
   * takes the drawing back. Resolves with whether the engine saved and stopped; false when no engine was connected.
   */
  function moveOut(): Promise<boolean> {
    const move = handOver;
    handOver = undefined;
    if (!move) {
      return Promise.resolve(false);
    }

    endSwitchWait();
    setSwitchTarget(undefined);
    options.onSelection(emptySelection);
    setStorageLock('moved');
    return move();
  }

  /**
   * Asks the engine to write pending changes now; a stroke in progress is committed first. Also sent to an engine
   * that is paused or reported a failure, since it may still hold unsaved strokes.
   */
  function saveNow() {
    if (latest(saveState) !== 'saved') {
      post({ type: 'save' });
    }
  }

  /** Asks once for persistent storage; browsers may grant it silently, prompt, or decline. */
  function requestPersistentStorage() {
    if (persistenceRequested) {
      return;
    }

    persistenceRequested = true;
    navigator.storage?.persist?.().catch(() => {});
  }

  /**
   * Makes every resource in `set` resident in the connected engine, uploading only missing ones. The engine's cache
   * evicts its oldest entries to make room, which can include members of `set` that were already resident, so
   * evicted members are uploaded again. Fails with `upload` when the set cannot fit at once. Never rejects.
   */
  async function putResources(set: readonly BrushResource[]): Promise<Result<void, PaintError>> {
    // Each pass inserts the missing members after every older entry, so a second pass evicts only other resources.
    for (let pass = 0; pass < 2; pass++) {
      for (const resource of set) {
        const uploaded = await putResource(resource);
        if (uploaded.isErr()) {
          return uploaded;
        }
      }

      if (set.every(({ id }) => resident.has(id))) {
        return ok();
      }
    }

    return err(brushError('upload', 'The brush resources do not fit in the engine cache together.'));
  }

  /** Uploads a brush resource unless it is already resident in the connected engine. Never rejects. */
  async function putResource(resource: BrushResource): Promise<Result<void, PaintError>> {
    if (resident.has(resource.id)) {
      return ok();
    }

    const uploaded = await rpc.request(
      'resources',
      (requestId) => post({ type: 'brush-resources', requestId, action: 'put', resource }),
      {
        key: resource.id,
        onReply: ({ evicted }) => {
          evicted.forEach((id) => resident.delete(id));
          resident.add(resource.id);
        }
      }
    );
    return uploaded.map(() => undefined);
  }

  /** Runs an engine-specific brush command, such as loading a Mixer Brush, with the given brush. Never rejects. */
  function runBrushCommand(brush: Brush, command: unknown): Promise<Result<void, PaintError>> {
    return rpc.request('command', (requestId) => post({ type: 'brush-command', requestId, brush, command }));
  }

  /**
   * Runs a module edit and resolves its reply, for edits that report back, such as a transform's bounds; see
   * `defineDocumentEdit`. The edit's errors resolve as `failed` errors instead of reaching `onError`.
   */
  function runEdit(command: Omit<Extract<EngineCommand, { type: 'edit' }>, 'requestId'>) {
    return rpc.request('edit', (requestId) => post({ ...command, requestId }));
  }

  /**
   * Lists the drawing's layers and the versions of at most `limit` tiles in `region`, for a live session's author; see
   * `listLiveTiles`. Never rejects.
   */
  function liveList(region: DocumentRect, limit: number): Promise<Result<LiveListing, PaintError>> {
    return rpc.request('liveList', (requestId) => post({ type: 'live-list', requestId, region, limit }));
  }

  /** Reads the compressed pixels of `versions` from the latest `liveList`. Never rejects. */
  function liveRead(versions: string[]): Promise<Result<LiveTileBytes[], PaintError>> {
    return rpc.request('liveTiles', (requestId) => post({ type: 'live-read', requestId, versions }));
  }

  /**
   * Picks the `#rrggbb` color at `point`, in CSS pixels of the canvas, as `sample` says: by default one presented
   * pixel at full detail, after committing any stroke. The color is `null` where the active layer has no paint to
   * pick; `sample.loupe` adds the presented pixels around the point. Never rejects.
   */
  function pickColor(point: Point, sample?: ColorSample): Promise<Result<PickedColor, PaintError>> {
    return rpc.request('color', (requestId) =>
      post({ type: 'pick-color', requestId, point, ...(sample === undefined ? {} : { sample }) })
    );
  }

  /**
   * Exports the document as a `.paint` file (`document`) or the presented view as a PNG (`view`) and resolves the file
   * instead of downloading it. The engine commits a stroke in progress first. Never rejects.
   */
  function exportFile(kind: 'document' | 'view'): Promise<Result<Blob, PaintError>> {
    return rpc.request('export', (requestId) => post({ type: kind === 'document' ? 'download' : 'png', requestId }));
  }

  /** Imports a drawing and resolves once the engine accepts or rejects it. Never rejects. */
  function importFile(file: Blob): Promise<Result<void, PaintError>> {
    if (untrack(requestedSwitch) !== undefined) {
      return Promise.resolve(err(engineError('disconnected', 'Wait for the drawing engine to finish switching.')));
    }

    return rpc.request('import', (requestId) => post({ type: 'import', requestId, file }), {
      timeoutMs: importTimeoutMs
    });
  }

  /** Posts to the connected engine regardless of the switch; request replies and the switch handshake use this. */
  function post(command: EngineCommand): Result<void, PaintError> {
    if (!connection) {
      return err(engineError('disconnected', 'Wait for the drawing engine to finish preparing.'));
    }

    return postCommand(connection, command);
  }

  function postCommand(transport: PaintTransport, command: EngineCommand) {
    const sent = transport.post(command);
    if (sent.isOk()) {
      debug?.command(command);
    } else {
      const error = sent.error;
      debug?.error(error);
    }

    return sent;
  }

  /** Routes protocol reply events to `rpc`; returns true when the event was consumed as a reply. */
  function receiveReply(event: PaintEvent): event is RpcReplyEvent {
    if ('result' in event && 'requestId' in event) {
      rpc.receive(event.requestId, event.result);
      return true;
    }

    if (event.type === 'download' && event.requestId !== undefined) {
      rpc.receive(event.requestId, { ok: true, value: event.blob });
      return true;
    }

    return false;
  }

  function subscribeTelemetry() {
    let active = false;
    let cancelled = false;
    const release = () => {
      cancelled = true;
      if (!active) {
        return;
      }

      active = false;
      setTelemetrySubscribers((count) => count - 1);
    };
    onSettled(() => {
      if (cancelled) {
        return;
      }

      active = true;
      setTelemetrySubscribers((count) => count + 1);
      return release;
    });
    return release;
  }

  /** Sends `value` whenever the engine becomes editable and whenever the value changes. */
  function syncWhenEditable<T>(value: Accessor<T>, command: (value: T) => EngineCommand) {
    createEffect(
      () => (canEdit() ? { value: value() } : undefined),
      (current) => {
        if (current) {
          post(command(current.value));
        }
      }
    );
  }
}

/** The engine API used by editor features. */
export type PaintEngine = ReturnType<typeof createPaintEngine>;

/** Diagnostics hooks for one connection owner, including mode changes and native transport errors. */
export type EngineDebugObserver = {
  command: (command: EngineCommand | ({ type: 'init' } & EngineInit)) => void;
  event: (event: PaintEvent) => void;
  error: (error: PaintError) => void;
};

/** A frame's engine timing, sent while frame timing is enabled. */
export type FrameEvent = Extract<PaintEvent, { type: 'frame' }>;

/** Reactive subscription and event handler owned by one UI feature. */
export type EngineObserver = {
  command: Accessor<ObserverCommand>;
  receive: (event: ObserverEvent) => void;
};


/** Storage, virtual texture and readback statistics from the latest telemetry event. */
export type EnginePaging = Pick<TelemetryEvent, 'storage' | 'virtual' | 'debugPages' | 'rasterDraws' | 'readback'>;

/** View state stored with the document: its camera and the data of the engine's document features. */
export type RestoredView = {
  camera: Camera;
  /** Document feature data by feature ID; read one with its feature's `read`, such as `symmetryFeature.read`. */
  features: Readonly<Record<string, unknown>>;
};

/** Extracts the success payload type of a protocol reply event. */
type WireReply<Type extends PaintEvent['type']> = Extract<
  Extract<PaintEvent, { type: Type; result: unknown }>['result'],
  { ok: true }
>['value'];

/** Reply payload of each request kind handled by the engine's RPC client. */
type EngineReplies = {
  resources: WireReply<'brush-resources'>;
  color: WireReply<'picked-color'>;
  edit: WireReply<'edited'>;
  liveList: WireReply<'live-listed'>;
  liveTiles: WireReply<'live-tiles'>;
  export: Blob;
  command: WireReply<'brush-command'>;
  import: WireReply<'imported'>;
  probe: WireReply<'debug-probed'>;
  settle: WireReply<'debug-probed'>;
};

/** Protocol events that resolve an outstanding RPC request (downloads only when carrying a `requestId`). */
type RpcReplyEvent =
  | Extract<PaintEvent, { requestId: string; result: unknown }>
  | (Extract<PaintEvent, { type: 'download' }> & { requestId: string });

/** A resource upload or brush command waits this long before the caller may retry. */
const requestTimeoutMs = 30_000;

/**
 * An opened drawing waits this long for the engine's reply. The engine always replies or is replaced, so this only bounds
 * a hung engine; large PSDs on tablets take far longer than other requests to decode.
 */
const importTimeoutMs = 10 * 60_000;

/** A mode switch waits this long for the checkpoint and the dispose replies. Large documents can take seconds to save. */
const switchTimeoutMs = 60_000;

/**
 * Time a disposing engine has to save the document and close storage before its transport is closed anyway. Large
 * unsaved strokes can take seconds to write, so this is longer than the transport's own shutdown grace period.
 */
const disposeGraceMs = 30_000;

/** Selection reset sent to the editor when an engine is replaced or fails; the clipboard belongs to the engine. */
const emptySelection: SelectionEvent = { type: 'selection', selection: emptySummary, hasClipboard: false };

/** `?paintThread=main` selects the main-thread engine; the worker is the default. */
function initialMode(): ExecutionMode {
  return new URL(location.href).searchParams.get('paintThread') === 'main' ? 'main' : 'worker';
}

/** Records the running mode in the URL without navigation, so a reload keeps it. */
function rememberMode(mode: ExecutionMode) {
  const url = new URL(location.href);
  if (mode === 'worker') {
    url.searchParams.delete('paintThread');
  } else {
    url.searchParams.set('paintThread', 'main');
  }

  history.replaceState(history.state, '', url.href);
}

/**
 * Renderer failures carry a GPU code and can be restored; a browser without WebGPU or a usable adapter cannot run the
 * editor at all; other runtime failures reject a single command.
 */
function runtimeError(event: Extract<PaintEvent, { type: 'error' }>): PaintError {
  if (!event.recoverable && (event.code === 'unavailable' || event.code === 'adapter')) {
    return engineError('unsupported', event.message, event);
  }

  if (event.recoverable) {
    return gpuError(event.code ?? 'lost', event.message, event);
  }

  return engineError('failed', event.message, event);
}

function transportFailureMessage(failure: WorkerFailure): string {
  if (failure.kind === 'error' && failure.cause.message) {
    return failure.cause.message;
  }

  return 'The drawing engine stopped.';
}

/** How masks are painted; see `maskView` of `createPaintEngine`. */
export type MaskView = { overlay: boolean; paint: 'reveal' | 'hide' };
