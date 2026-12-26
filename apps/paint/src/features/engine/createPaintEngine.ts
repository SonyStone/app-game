import {
  documentOperations, settleOperationFailure, type OperationCommand, type OperationSettlement
} from '@app-game/paint-core/operations/document';
import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '@app-game/paint-core/brush';
import type { Camera, Point, ViewSize } from '@app-game/paint-core/camera';
import type { GroupBlendMode } from '@app-game/paint-core/document';
import type { ColorSample, PickedColor } from '@app-game/paint-core/colorSample';
import type { DebugProbe } from '@app-game/paint-core/debugProtocol';
import type { DocumentRect } from '@app-game/paint-core/layersInView';
import type { LiveListing, LiveTileBytes } from '@app-game/paint-core/liveDrawing';
import type { ObserverCommand, ObserverEvent, PaintConnectionEvent, PaintEvent, PsdOpened, TelemetryEvent } from '@app-game/paint-core/protocol';
import { err, ok, type Result } from 'neverthrow';
import { createEffect, untrack, type Accessor } from 'solid-js';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import { createEngineConnection } from './createEngineConnection';
import { createEngineEvents, type EditReply } from './createEngineEvents';
import { createEngineRpc } from './createEngineRpc';
import type { EngineCommand, EngineInit } from './openPaintTransport';

/**
 * Runs the drawing engine for one editor: a connection per mounted canvas, the worker/main-thread switch and the
 * document state the engine reports. Editor UI state lives in other features and outlives connections.
 * Must be created within a Solid owner.
 *
 * Switching modes checkpoints the document (with renderer tool state), disposes the engine, and then changes `mode`;
 * the caller keys the canvas on `session`, so Solid replaces only the canvas, whose `connect` starts the new engine.
 * A switch that gets no reply within the switch timeout is abandoned before the checkpoint, or completed after it.
 *
 * Pending changes are saved when the page is hidden or unloaded, and the first change asks the browser to keep the
 * origin's storage persistent so that drawings are not evicted under storage pressure.
 */
export function createPaintEngine(options: {
  /** Developer switches, sent to every connection whenever it becomes ready and whenever they change. */
  settings: { debug: Accessor<boolean>; liveTail: Accessor<boolean>; adaptiveQuality: Accessor<boolean> };
  /** Reports engine failures; `undefined` clears the previous one when a new connection starts. */
  onError: (error: PaintError | undefined) => void;
  /** While enabled, each connection sends frame timings to subscribers of `events.on('frame', receive)`. */
  framesEnabled?: Accessor<boolean>;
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
  const rpc = createEngineRpc<EngineReplies>({
    timeoutMs: requestTimeoutMs,
    failures: {
      resources: (message) => brushError('upload', message),
      command: (message) => brushError('command', message)
    }
  });
  /** Resource ids resident in the current connection's cache; a new engine starts empty. */
  const resident = new Set<string>();
  const events = createEngineEvents(options, debug, rpc.receive, rpc.receivePreview);

  const {
    onPrepare,
    session,
    mode,
    switching,
    ready,
    canEdit,
    storageLock,
    isDrawing,
    isSwitchRequested,
    connect,
    send,
    switchMode,
    restart,
    takeOver,
    moveOut,
    post
  } = createEngineConnection(options, {
    debug,
    events,
    disconnectRequests: rpc.disconnect,
    clearResources: () => resident.clear()
  });

  syncWhenEditable(options.settings.adaptiveQuality, (enabled) => ({ type: 'adaptive-quality', enabled }));
  syncWhenEditable(options.settings.liveTail, (enabled) => ({ type: 'live-tail', enabled }));
  syncWhenEditable(options.settings.debug, (enabled) => ({ type: 'debug', enabled }));
  syncWhenEditable(events.telemetryEnabled, (enabled) => ({ type: 'telemetry', enabled }));

  if (options.framesEnabled) {
    syncWhenEditable(options.framesEnabled, (enabled) => ({ type: 'diagnostics', enabled }));
  }

  for (const observer of options.observers ?? []) {
    syncWhenEditable(observer.command, (command) => command);
  }

  const { receipts } = events;
  return {
    /** Observe selections, selection resets, and frame timing until unsubscribed or the subscribing owner disposes. */
    events: { on: events.on },
    onPrepare,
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
    state: events.state,
    /** Persisted feature settings in the current document revision. */
    features: events.features,
    /** Autosave progress: completed changes are `saving` until written, a stroke in progress is `unsaved`. */
    saveState: events.saveState,
    /** Drawing-folder status reported on `state`, if the drawing is kept in a folder on disk. */
    folder: events.folder,
    /** Count of tiles the drawing refers to that storage lost; reported on `state` so notices need no telemetry. */
    missingTiles: events.missingTiles,
    /** Active edit transaction holding a preview (e.g. a stroke or transform); undefined when idle. */
    transaction: events.transaction,
    /** Observes completions from the current engine, even without debug or telemetry. Returns an unsubscribe. */
    onReceipt: events.onReceipt,
    operate,
    /** GPU cache bytes, resident tiles and the last frame's CPU submission time; updated while telemetry is subscribed. */
    metrics: events.metrics,
    /** Storage, virtual texture and readback statistics for the canvas wireframe; updated while telemetry is subscribed. */
    paging: events.paging,
    /**
     * Subscribes the caller's Solid owner to on-demand `telemetry` events (ref-counted across subscribers and re-sent
     * on engine replacement). Returns an idempotent early-release function. Must be called within a Solid owner.
     */
    subscribeTelemetry: events.subscribeTelemetry,
    /**
     * How masks are painted, as the engine last reported: whether the red overlay shows (`mask-overlay`) and whether
     * strokes and fills on a mask reveal or hide (`mask-paint`).
     */
    maskView: events.maskView,
    /** Occupied tile keys while the canvas wireframe is enabled; empty while it is off. */
    debugTiles: events.debugTiles,
    /** Camera and symmetry of a loaded, imported or replaced document; UI state resets from it. */
    restored: events.restored,
    /**
     * `busy` while the drawing is open in another tab, so this engine cannot open it; `lost` once another tab took it
     * over, after which this engine no longer saves; `moved` once `moveOut` started handing it to another tab.
     * `takeOver` takes it back.
     */
    storageLock,
    /** Ids of the layers with paint in the view, bottom to top, as the engine last reported. */
    layersInView: events.layersInView,
    /** For each region named by a `watch-regions` command, the ids of the layers with paint in it, bottom to top. */
    layersInRegions: events.layersInRegions,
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
    layersAt,
    blendPictures,
    runEdit,
    liveList,
    liveRead,
    exportFile,
    debug: receipts && {
      receipts: receipts.items,
      clearReceipts: receipts.clear,
      /**
       * Arms or disarms per-frame render graph snapshots in the viewport. They cost work every frame, so they are off
       * until a debug client asks. Replacing the engine disarms them again.
       */
      armRenderGraph: (armed: boolean) =>
        void post({ type: 'telemetry', enabled: untrack(events.telemetryEnabled), renderGraph: armed }),
      // Concurrent settlement calls can share the idle condition without waiting on one another's fences.
      pendingRequests: () => rpc.pendingCount() - rpc.pendingCount('settle'),
      probe: (probe: DebugProbe, signal = new AbortController().signal) =>
        rpc.request(
          probe.kind === 'settle' ? 'settle' : 'probe',
          (requestId) => post({ type: 'debug-probe', requestId, probe }),
          { signal, ...(probe.kind === 'replay-intents' || probe.kind === 'start-intents' ||
            probe.kind === 'export-intents' ? { timeoutMs: 110_000 } : {}) }
        )
    }
  };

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
  function runBrushCommand(brush: Brush, command: unknown, requestId?: string): Promise<Result<void, PaintError>> {
    return rpc.request('command', (id) => post({ type: 'brush-command', requestId: id, brush, command }), { requestId });
  }

  /** Posts a document operation and waits for its correlated result from the current connection. */
  async function operate(command: OperationCommand): Promise<OperationSettlement> {
    if (isSwitchRequested()) {
      return { status: 'refused', code: 'disabled', reason: 'Wait for the drawing engine to finish switching.' };
    }

    let posted = false;
    const result = await rpc.request('operation', () => {
      const sent = post(command);
      posted = sent.isOk();
      return sent;
    }, {
      requestId: command.requestId,
      ...(command.operation.id === documentOperations.import.id ? { timeoutMs: importTimeoutMs } : {})
    });

    if (result.isOk()) {
      return result.value;
    }

    return settleOperationFailure(result.error.message, posted ? 'unconfirmed' : 'not-started');
  }

  /**
   * Runs a module edit and resolves its reply and surviving preview ID. Errors resolve as `failed` results.
   * `onPreviewAccepted` runs in the receive turn when the command opens a preview.
   */
  async function runEdit(
    command: Extract<EngineCommand, { type: 'edit' }>,
    onPreviewAccepted?: (opId: number) => void
  ): Promise<Result<unknown, PaintError> & { previewOpId?: number; settlement?: OperationSettlement }> {
    const result = await rpc.request('edit', (requestId) => post({ ...command, requestId }), {
      requestId: command.requestId, onPreviewAccepted
    });
    if (result.isErr()) {
      return err(result.error);
    }

    const { reply, previewOpId, settlement } = result.value;
    return Object.assign(ok(reply), { previewOpId, settlement });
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
   * Finds the raster layers painted within a pen's reach of `point`, in CSS pixels of the canvas: their ids, topmost
   * first; see `layersAt`. Never rejects.
   */
  function layersAt(point: Point): Promise<Result<string[], PaintError>> {
    return rpc.request('layers', (requestId) => post({ type: 'layers-at', requestId, point }));
  }

  /**
   * Draws the view as it would be with `layer` in each of `modes`, in pictures of `size` pixels of the part where the
   * mode makes a difference, or of what `camera` shows, and changes nothing; see `drawBlendPictures`. Never rejects.
   */
  function blendPictures(
    layer: string,
    modes: readonly GroupBlendMode[],
    size: ViewSize,
    camera?: Camera
  ): Promise<Result<WireReply<'blend-pictures'>, PaintError>> {
    return rpc.request('blends', (requestId) =>
      post({ type: 'blend-pictures', requestId, layer, modes: [...modes], size, ...(camera ? { camera } : {}) })
    );
  }

  /**
   * Exports the document as a `.paint` file (`document`) or the presented view as a PNG (`view`), or the
   * `region` of the drawing at 100% in place of the view, and resolves the file instead of downloading it. The engine commits a stroke in progress first. Never rejects.
   */
  function exportFile(
    kind: 'document' | 'view',
    picture?: { region: DocumentRect }
  ): Promise<Result<Blob, PaintError>> {
    return rpc.request('export', (requestId) =>
      post(kind === 'document' ? { type: 'download', requestId } : { type: 'png', requestId, ...picture })
    );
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
  command: (command: EngineCommand | ({ type: 'init'; generation?: number } & EngineInit)) => void;
  event: (event: PaintConnectionEvent, generation?: number) => void;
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
  /** What a just opened Photoshop document lost on the way; see `PsdOpened`. */
  psdOpened?: PsdOpened;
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
  edit: EditReply;
  operation: WireReply<'operated'>;
  layers: WireReply<'layers-found'>;
  blends: WireReply<'blend-pictures'>;
  liveList: WireReply<'live-listed'>;
  liveTiles: WireReply<'live-tiles'>;
  export: Blob;
  command: WireReply<'brush-command'>;
  probe: WireReply<'debug-probed'>;
  settle: WireReply<'debug-probed'>;
};

/** A resource upload or brush command waits this long before the caller may retry. */
const requestTimeoutMs = 30_000;

/**
 * An opened drawing waits this long for the engine's reply. The engine always replies or is replaced, so this only bounds
 * a hung engine; large PSDs on tablets take far longer than other requests to decode.
 */
const importTimeoutMs = 10 * 60_000;

/** How masks are painted; see `maskView` of `createPaintEngine`. */
export type MaskView = { overlay: boolean; paint: 'reveal' | 'hide' };
