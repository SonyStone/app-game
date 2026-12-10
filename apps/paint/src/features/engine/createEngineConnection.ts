import type { CheckpointedEvent, PaintConnectionEvent, PaintEvent } from '@app-game/paint-core/protocol';
import type { WorkerFailure } from '@app-game/solid-gpu/worker/workerProtocol';
import { createEventListener } from '@solid-primitives/event-listener';
import { err, type Result } from 'neverthrow';
import { onCleanup } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { engineError, type PaintError } from '../../shared/errors';
import type { EngineDebugObserver, createPaintEngine } from './createPaintEngine';
import type { createEngineEvents } from './createEngineEvents';
import {
  openPaintTransport,
  type EngineCommand,
  type EngineInit,
  type ExecutionMode,
  type PaintTransport
} from './openPaintTransport';

/**
 * Owns the editor's transport and the checkpoint/dispose/ready handshake for replacing it.
 * Create within the editor owner. `connect` returns the disconnect; call it under the canvas owner (as `PaintCanvas`
 * does on unmount), or the transport is never disposed.
 */
export function createEngineConnection(
  options: Pick<Parameters<typeof createPaintEngine>[0], 'onError' | 'storageName' | 'storageWaitMs'>,
  { debug, events, disconnectRequests, clearResources }: {
    /** Observes outgoing commands and transport failures when the debug bridge is enabled. */
    debug?: EngineDebugObserver;
    /** State and reply routing for events accepted from the current transport. */
    events: Pick<
      ReturnType<typeof createEngineEvents>,
      'saveState' | 'forConnection' | 'observe' | 'resetForReplacement' | 'resetSelection' | 'clearTransaction'
    >;
    /** Settles requests when the current transport fails, disconnects, or is replaced. */
    disconnectRequests: () => void;
    /** Clears cached resource IDs whenever a new transport opens. */
    clearResources: () => void;
  }
) {
  const status = createTransactionalStore<{
    session: { mode: ExecutionMode };
    switchTarget: ExecutionMode | undefined;
    ready: boolean;
    storageLock: 'busy' | 'lost' | 'moved' | undefined;
  }>({ session: { mode: initialMode() }, switchTarget: undefined, ready: false, storageLock: undefined }, { shallow: true });
  const mode = () => status.read((s) => s.session.mode);
  /** The next engine takes the drawing's storage from the one holding it; see `takeOver`. */
  let takeOverNext = false;
  let preparation: Parameters<typeof onPrepare>[0] | undefined;
  const switching = () => status.read((s) => s.switchTarget !== undefined);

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
  /** Whether a stroke is in progress; read only by synchronous guards, so it needs no signal. */
  let drawing = false;
  const isDrawing = () => drawing;

  // Mobile browsers may discard a hidden page without another event, so save as soon as it is hidden.
  createEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveNow();
    }
  });
  createEventListener(window, 'pagehide', saveNow);
  onCleanup(endSwitchWait);

  return {
    /** One mounted engine; a new object, even with the same mode, remounts the canvas and starts a new engine. */
    session: () => status.read((s) => s.session),
    mode,
    switching,
    ready: () => status.read((s) => s.ready),
    canEdit: () => status.read((s) => s.ready && s.switchTarget === undefined),
    /** Whether the drawing's storage belongs to another engine; see the `storage-lock` event and `moveOut`. */
    storageLock: () => status.read((s) => s.storageLock),
    isDrawing,
    isSwitchRequested,
    onPrepare,
    connect,
    send,
    switchMode,
    restart,
    takeOver,
    moveOut,
    post
  };

  /**
   * Each ready handshake waits for the current handler before enabling edits. Returning undefined skips the wait.
   * Throws if a handler already has an owner. Disposing that owner releases the registration.
   */
  function onPrepare(handler: () => Promise<Result<void, PaintError>> | undefined) {
    if (preparation) {
      throw new Error('Engine preparation already has an owner');
    }

    preparation = handler;
    onCleanup(() => { preparation = undefined; });
  }

  /**
   * Opens an engine for the mounted `canvas` in `executionMode`, normally the current `mode`, and returns its
   * disconnect function; call it under the canvas's owner. Disconnecting asks the engine to save and dispose, and
   * closes the transport when it has, or after `disposeGraceMs`.
   */
  function connect(canvas: HTMLCanvasElement, executionMode: ExecutionMode): () => void {
    disconnectRequests();
    clearResources();
    drawing = false;
    options.onError(undefined);
    status.transact((s) => { s.storageLock = undefined; });
    const takeOver = takeOverNext;
    takeOverNext = false;
    let phase: 'active' | 'closing' | 'closed' = 'active';
    let retiring = false;
    /** Invalidates pending preparation on a new handshake, transport failure, renderer pause, or storage handoff. */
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
    const route = events.forConnection({
      ready: () => void finishReady(),
      checkpointed: retire,
      disposed: replace,
      storageLock: updateStorageLock,
      runtimeError: handleRuntimeError
    });
    const opened = openPaintTransport(executionMode, canvas, init, { message: receive, error: fail });
    if (opened.isErr()) {
      // A replacement engine that cannot start ends the switch, so the editor is not left waiting for it.
      endSwitchWait();
      status.transact((s) => { s.switchTarget = undefined; });
      options.onError(opened.error);
      debug?.error(opened.error);
      return () => {};
    }

    const transport = opened.value;
    connection = transport;
    debug?.command({ type: 'init', ...init, generation: transport.generation });
    expireSwitch = stall;
    storageWaitMs = undefined;
    /** Settles the promise of a `handOver` in progress with whether the engine disposed. */
    let closed: ((disposed: boolean) => void) | undefined;
    handOver = () => {
      if (phase !== 'active' || connection !== transport) {
        return Promise.resolve(false);
      }

      readiness++;
      status.transact((s) => { s.ready = false; });
      const done = new Promise<boolean>((resolve) => (closed = resolve));
      disconnect(true);
      return done;
    };
    if (isSwitchRequested()) {
      // The replacement engine of a switch gets the same budget to become ready.
      switchTimer = setTimeout(stall, switchTimeoutMs);
    }

    return disconnect;

    function receive(event: PaintConnectionEvent) {
      if (phase !== 'closed') {
        events.observe(event, transport.generation);
      }

      if (phase === 'closing') {
        if (event.type === 'disposed' || (event.type === 'error' && !event.background)) {
          close(event.type === 'disposed');
        }

        return;
      }

      if (phase === 'closed' || connection !== transport) {
        return;
      }

      route(event);
    }

    function updateStorageLock(state: Extract<PaintEvent, { type: 'storage-lock' }>['state']) {
      status.transact((s) => {
        s.storageLock = state;
        if (state === 'lost') {
          s.ready = false;
        }
      });
      if (state === 'lost') {
        // Another tab draws now; edits here would not be saved.
        readiness++;
      }
    }

    /** Ends the stroke and switch on a foreground failure, pausing editing for a recoverable renderer failure. */
    function handleRuntimeError(recoverable: boolean) {
      drawing = false;
      if (retiring) {
        // The engine checkpointed and failed while disposing; it cannot take edits, so finish the switch.
        replace();
        return;
      }

      endSwitchWait();
      status.transact((s) => {
        s.switchTarget = undefined;
        if (recoverable) {
          s.ready = false;
        }
      });
      if (recoverable) {
        readiness++;
      }
    }

    /** A checkpoint requested by `switchMode` succeeded: keep its tools and dispose this engine. */
    function retire(event: CheckpointedEvent) {
      if (!isSwitchRequested() || retiring) {
        return;
      }

      handoff = { tools: event.tools, historySource: event.historySource };
      retiring = true;
      postCommand(transport, { type: 'dispose' });
    }

    /** No reply within the switch budget: keep a live engine, or replace one that was already told to dispose. */
    function stall() {
      if (connection !== transport || !isSwitchRequested()) {
        return;
      }

      if (retiring) {
        replace();
        return;
      }

      status.transact((s) => { s.switchTarget = undefined; });
      options.onError(engineError('timeout', 'The drawing engine did not prepare the switch. Try again.'));
    }

    /** The retired engine saved and disposed itself; changing `mode` remounts the canvas for the new engine. */
    function replace() {
      const target = status.peek((s) => s.switchTarget);
      if (target === undefined) {
        return;
      }

      endSwitchWait();
      close();
      connection = undefined;
      status.transact((s) => {
        s.ready = false;
        s.session = { mode: target };
      });
      events.resetForReplacement();
    }

    async function finishReady() {
      const current = ++readiness;
      const preparing = preparation?.();
      if (preparing) {
        status.transact((s) => { s.ready = false; });
        const prepared = await preparing;
        if (connection !== transport || readiness !== current) {
          return;
        }

        if (prepared.isErr()) {
          status.transact((s) => { s.switchTarget = undefined; });
          options.onError(prepared.error);
          return;
        }
      }

      handoff = {};
      endSwitchWait();
      status.transact((s) => {
        s.ready = true;
        s.switchTarget = undefined;
      });
      rememberMode(executionMode);
    }

    /**
     * The worker or the main-thread engine failed; input stays disabled until `restart`. The transport stays open:
     * a worker survives an uncaught exception, so it can still save when hidden and on the restart's `dispose`.
     */
    function fail(failure: WorkerFailure) {
      if (phase !== 'active' || connection !== transport) {
        return;
      }

      readiness++;
      disconnectRequests();
      events.resetSelection();
      // The failed engine discarded any stroke in progress; the next pen-down must start a new one.
      drawing = false;
      events.clearTransaction();
      endSwitchWait();
      status.transact((s) => {
        s.switchTarget = undefined;
        s.ready = false;
      });
      const error = engineError('stopped', transportFailureMessage(failure), failure);
      options.onError(error);
      debug?.error(error);
    }

    /** With `handoff`, the engine saves its undo history for the next engine; see `moveOut`. */
    function disconnect(handoff = false) {
      if (connection === transport) {
        connection = undefined;
        disconnectRequests();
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
    if (isSwitchRequested()) {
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
    if (status.peek((s) => next === s.session.mode || !s.ready || s.switchTarget !== undefined) || isDrawing()) {
      return false;
    }

    status.transact((s) => { s.switchTarget = next; });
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
  function restart(next: ExecutionMode = mode()): boolean {
    if (status.peek((s) => s.ready || s.switchTarget !== undefined)) {
      return false;
    }

    events.resetSelection();
    status.transact((s) => { s.session = { mode: next }; });
    return true;
  }

  /**
   * Starts a new engine that takes the drawing's storage from the engine holding it, such as Paint in another tab,
   * which then stops saving; see `storageLock`.
   */
  function takeOver() {
    takeOverNext = true;
    endSwitchWait();
    events.resetSelection();
    status.transact((s) => {
      s.switchTarget = undefined;
      s.session = { mode: s.session.mode };
    });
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
    status.transact((s) => {
      s.switchTarget = undefined;
      s.storageLock = 'moved';
    });
    events.resetSelection();
    return move();
  }

  /**
   * Asks the engine to write pending changes now; a stroke in progress is committed first. Also sent to an engine
   * that is paused or reported a failure, since it may still hold unsaved strokes.
   */
  function saveNow() {
    if (events.saveState() !== 'saved') {
      post({ type: 'save' });
    }
  }

  /** Reads switch intent synchronously, including a request made earlier in the current event. */
  function isSwitchRequested() {
    return status.peek((s) => s.switchTarget !== undefined);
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
}

/** A mode switch waits this long for the checkpoint and the dispose replies. Large documents can take seconds to save. */
const switchTimeoutMs = 60_000;

/**
 * Time a disposing engine has to save the document and close storage before its transport is closed anyway. Large
 * unsaved strokes can take seconds to write, so this is longer than the transport's own shutdown grace period.
 */
const disposeGraceMs = 30_000;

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

function transportFailureMessage(failure: WorkerFailure): string {
  if (failure.kind === 'error' && failure.cause.message) {
    return failure.cause.message;
  }

  return 'The drawing engine stopped.';
}
