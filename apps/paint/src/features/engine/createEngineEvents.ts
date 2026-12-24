import { createDocument } from '@app-game/paint-core/document';
import type {
  CheckpointedEvent,
  EditReceipt,
  PaintConnectionEvent,
  PaintEvent,
  SelectionEvent,
  StateEvent,
  TelemetryEvent
} from '@app-game/paint-core/protocol';
import { emptySummary } from '@app-game/paint-core/selectionMask';
import { gpuError } from '@app-game/solid-gpu/errors';
import { createEmitter, createEventBus } from '@solid-primitives/event-bus';
import { createMemo, createSignal, getObserver, onSettled, runWithOwner, type Accessor, type Setter } from 'solid-js';
import { downloadBlob } from '../../shared/downloadBlob';
import { engineError, type PaintError } from '../../shared/errors';
import { ring } from '../../shared/ring';
import type { EngineDebugObserver, EnginePaging, MaskView, RestoredView, createPaintEngine } from './createPaintEngine';

/**
 * Owns document and telemetry observations for one editor, routes replies to its RPC client, and records debug
 * events even during graceful disposal. The connection decides which events can still update editor state.
 */
export function createEngineEvents(
  options: Pick<Parameters<typeof createPaintEngine>[0], 'settings' | 'onError' | 'observers' | 'save'>,
  debug: EngineDebugObserver | undefined,
  receiveRpc: (requestId: string, result: RpcResult) => void,
  receivePreview?: (requestId: string, opId: number) => void
) {
  const lifecycleEvents = createEmitter<{
    selection: SelectionEvent;
    frame: Extract<PaintEvent, { type: 'frame' }>;
  }>();
  const receipts = debug ? ring<EditReceipt>(100) : undefined;
  const receiptEvents = createEventBus<EditReceipt>();
  const [document, setDocument] = createSignal(createDocument().state());
  const [features, setFeatures] = createSignal<Readonly<Record<string, unknown>>>({});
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
  /** Tile keys last reported by the engine; toggling the wireframe and switching engines clear them. */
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
  let persistenceRequested = false;

  return {
    receipts,
    on: lifecycleEvents.on,
    onReceipt: receiptEvents.listen,
    state: () => readObserved(document, setDocument),
    features: () => readObserved(features, setFeatures),
    saveState: () => readObserved(saveState, setSaveState),
    folder,
    missingTiles,
    transaction,
    metrics,
    paging,
    subscribeTelemetry,
    telemetryEnabled,
    maskView,
    debugTiles,
    restored,
    layersInView,
    layersInRegions,
    forConnection,
    observe,
    resetForReplacement,
    resetSelection,
    clearTransaction
  };

  /** Routes events from one current transport, treating its first state as the restored document. */
  function forConnection(lifecycle: {
    ready: () => void;
    checkpointed: (event: CheckpointedEvent) => void;
    disposed: () => void;
    storageLock: (state: Extract<PaintEvent, { type: 'storage-lock' }>['state']) => void;
    runtimeError: (recoverable: boolean) => void;
  }) {
    let firstState = true;
    return receive;

    function receive(event: PaintConnectionEvent) {
      if (receiveReply(event)) {
        return;
      }

      switch (event.type) {
        case 'receipt':
          if ('receipt' in event) {
            receiptEvents.emit(event.receipt);
          } else {
            const { lifecycle } = event;
            if (lifecycle.milestone === 'accepted' && lifecycle.preview && lifecycle.requestId !== undefined) {
              receivePreview?.(lifecycle.requestId, lifecycle.opId);
            }
          }
          break;
        case 'debug-progress':
        case 'ingress-warning':
          break;
        case 'checkpointed':
          lifecycle.checkpointed(event);
          break;
        case 'disposed':
          lifecycle.disposed();
          break;
        case 'selection':
          lifecycleEvents.emit('selection', event);
          break;
        case 'storage-lock':
          lifecycle.storageLock(event.state);
          break;
        case 'ready':
          lifecycle.ready();
          break;
        case 'restored':
          setRestored({ camera: event.camera, features: event.features ?? {}, psdOpened: event.psdOpened });
          setFeatures(event.features ?? {});
          break;
        case 'state':
          update(event);
          break;
        case 'telemetry':
          updateTelemetry(event);
          break;
        case 'error':
          options.onError(runtimeError(event));
          // Autosave and cleanup failures leave strokes and switches in progress untouched.
          if (!event.background) {
            lifecycle.runtimeError(event.recoverable);
          }

          break;
        case 'download':
          (options.save ?? downloadBlob)(event.blob, event.name);
          break;
        case 'frame':
          lifecycleEvents.emit('frame', event);
          break;
        default:
          for (const observer of options.observers ?? []) {
            observer.receive(event);
          }
          break;
      }
    }

    function update(event: StateEvent) {
      if (firstState) {
        setRestored({ camera: event.camera, features: event.features ?? {} });
      }

      setDocument((current) => {
        if (firstState || event.document.revision !== current.revision) {
          setFeatures(event.features ?? {});
          return event.document;
        }

        return current;
      });
      setSaveState(event.saveState);

      if (event.layersInView) {
        setLayersInView(event.layersInView);
      }

      if (event.layersInRegions) {
        setLayersInRegions(event.layersInRegions);
      }

      setMaskView({ overlay: event.maskOverlay ?? false, paint: event.maskPaint ?? 'reveal' });
      if (event.saveState !== 'saved') {
        requestPersistentStorage();
      }

      setFolder(event.folder);
      setMissingTiles(event.missingTiles ?? 0);
      setTransaction(event.transaction);
      firstState = false;
    }
  }

  /** Records events before checking the transport's phase, including its final receipts while closing. */
  function observe(event: PaintConnectionEvent, generation: number) {
    if (event.type === 'receipt' && 'receipt' in event) {
      receipts?.push(event.receipt);
    }

    debug?.event(event, generation);
  }

  /** Clears transient state owned by a switch's retired engine. */
  function resetForReplacement() {
    setFolder(undefined);
    setMissingTiles(0);
    clearTransaction();
    setDebugTiles([]);
    setPaging({});
    setMetrics({ tiles: 0, gpu: 0, ms: 0 });
    resetSelection();
  }

  /** Clears selection and clipboard state when the drawing engine is replaced or stops. */
  function resetSelection() {
    lifecycleEvents.emit('selection', emptySelection);
  }

  /** Releases the reported transaction when its engine can no longer complete it. */
  function clearTransaction() {
    setTransaction(undefined);
  }

  /** Requests telemetry for the caller's owner and returns an idempotent early-release function. */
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

  /** Routes protocol replies to the RPC client; returns true when the event was consumed as a reply. */
  function receiveReply(event: PaintConnectionEvent): event is RpcReplyEvent {
    if (event.type === 'edited') {
      receiveRpc(event.requestId, event.result.ok
        ? { ok: true, value: { reply: event.result.value, previewOpId: event.previewOpId, settlement: event.settlement } }
        : event.result);
      return true;
    }

    if ('result' in event && 'requestId' in event) {
      receiveRpc(event.requestId, event.result);
      return true;
    }

    if (event.type === 'download' && event.requestId !== undefined) {
      receiveRpc(event.requestId, { ok: true, value: event.blob });
      return true;
    }

    return false;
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

  /** Asks once for persistent storage; browsers may grant it silently, prompt, or decline. */
  function requestPersistentStorage() {
    if (persistenceRequested) {
      return;
    }

    persistenceRequested = true;
    navigator.storage?.persist?.().catch(() => {});
  }
}

/** Tracks published state in views. Command handlers use the updater to read the staged value by reference. */
function readObserved<T>(get: Accessor<T>, set: Setter<T>): T {
  return getObserver() ? get() : runWithOwner(null, () => set((current) => current));
}

/** Protocol events that resolve an outstanding RPC request (downloads only when carrying a `requestId`). */
type RpcReplyEvent =
  | ReplyEvent
  | (Extract<PaintEvent, { type: 'download' }> & { requestId: string });

type ReplyEvent = Extract<PaintEvent, { requestId: string; result: unknown }>;

type EditedEvent = Extract<ReplyEvent, { type: 'edited' }>;

/** Edit payload and preview metadata delivered together to the RPC client. */
export type EditReply = {
  reply: Extract<EditedEvent['result'], { ok: true }>['value'];
  previewOpId: EditedEvent['previewOpId'];
  settlement: EditedEvent['settlement'];
};

type RpcResult = Exclude<ReplyEvent, EditedEvent>['result'] | { ok: true; value: Blob | EditReply };

/** Selection reset sent to the editor when an engine is replaced or fails; the clipboard belongs to the engine. */
const emptySelection: SelectionEvent = { type: 'selection', selection: emptySummary, hasClipboard: false };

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
