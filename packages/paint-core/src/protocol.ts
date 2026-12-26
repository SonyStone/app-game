import type { PsdOpened } from './psdFile';
import type { DocumentOperation, OperationCommand, OperationReply, OperationSettlement } from './operations/documentOperations';
import type { RendererToolState } from '@app-game/abr-paint/gpu/toolState';
import type { BrushResource, createBrushResources } from '@app-game/abr-paint/resources';
import type { GpuError } from '@app-game/solid-gpu/errors';
import type { Result } from './asyncResult';
import type { Brush, Sample } from './brush';
import type { Camera, Point, ViewSize } from './camera';
import type { ColorSample, PickedColor } from './colorSample';
import type { BrushEngine } from './composition/contracts';
import type { RenderGraphSnapshot } from './gpu/renderGraph';
import type { GroupBlendMode, HistorySource, LayerAction, createDocument } from './document';
import type { PassTiming } from './gpu/gpuTiming';
import type { DocumentRect } from './layersInView';
import type { DebugProbe, DebugProbePhase, DebugProbeReply } from './debugProtocol';
import type { LayerThumbnailsUpdate } from './layerThumbnails';
import type { BlendPictures } from './runtime/blendPictures';
import type { LiveListing, LiveState, LiveTileBytes } from './liveDrawing';
import type { SelectionPreview, SelectionSummary } from './selectionMask';

/** Feature packages extend these maps with structured-cloneable payloads keyed by wire message type. */
export interface ObserverCommands {
  /** Requests thumbnail updates at this side length. Omitting the size stops updates. */
  'layer-thumbnails': { size?: number };
}
export interface ObserverEvents {
  'layer-thumbnails': LayerThumbnailsUpdate;
}

type Messages<Map> = { [K in keyof Map]: { type: K } & Map[K] }[keyof Map];
export type ObserverCommand = Messages<ObserverCommands>;
export type ObserverEvent = Messages<ObserverEvents>;

/** Direct runtime and recorded commands. Use PaintConnectionCommand at a transport boundary. */
export type PaintCommand =
  | {
      type: 'init';
      canvas: OffscreenCanvas;
      size: ViewSize;
      dpr: number;
      storageName?: string;
      /** Opt-in frame/input timing for diagnostic clients; disabled in the editor by default. */
      diagnostics?: boolean;
      /** Opt-in GPU, storage and wireframe telemetry events; disabled in the editor by default. */
      telemetry?: boolean;
      /** Enables test probes on this connection in builds that include the debug bridge. */
      debugBridge?: boolean;
      tools?: RendererToolState;
      historySource?: HistorySource;
      /**
       * Takes the drawing's storage from the engine that holds it, in another tab, which stops saving and gets
       * `storage-lock` `lost`; without it the engine waits a few seconds for the storage and reports `busy`.
       */
      takeOver?: boolean;
      /**
       * How long to wait for the engine holding the drawing's storage to close, 5 s by default: longer for an engine
       * that is handing the drawing over (see `dispose`) while it writes the last changes.
       */
      storageWaitMs?: number;
    }
  | ({ type: 'brush-resources'; requestId: string } & (
      | { action: 'put'; resource: BrushResource }
      | { action: 'delete'; id: string }
      | { action: 'stats' }
    ))
  | { type: 'debug'; enabled: boolean }
  /** Enables commit-time hashes in builds that include the Paint debug bridge. Off by default. */
  | { type: 'receipts'; hash: boolean }
  | { type: 'diagnostics'; enabled: boolean }
  /** Enables or disables on-demand `telemetry` events (GPU, storage and wireframe diagnostics). Off by default. */
  | {
    type: 'telemetry';
    enabled: boolean;
    /** Debug builds only: builds per-frame render graph snapshots while true; omitted leaves the last value. */
    renderGraph?: boolean;
  }
  | { type: 'debug-probe'; requestId: string; probe: DebugProbe }
  /** Changes the data of a document feature registered in `PaintModules.features`; see `defineDocumentFeature`. */
  | { type: 'feature'; feature: string; command: unknown }
  | { type: 'history-source'; id: number }
  | { type: 'brush-command'; requestId: string; brush: Brush; command: unknown }
  /**
   * Picks a color at `point` in CSS pixels of the primary canvas, as `sample` says; one pixel of the view at full
   * detail without it. See `ColorSample`.
   */
  | { type: 'pick-color'; requestId: string; point: Point; sample?: ColorSample }
  /** Asks which layers are painted at `point` in CSS pixels of the primary canvas, or within a pen's reach of it. */
  | { type: 'layers-at'; requestId: string; point: Point }
  /**
   * Draws the view as it would be with `layer`, a layer or a folder, in each of `modes`: pictures of `size` pixels of
   * the part of the view where the mode makes a difference, or of what `camera` shows. Changes nothing. Ask for a few
   * modes at a time, passing on the camera of the first reply, so that a stroke does not wait for all of them; see
   * `drawBlendPictures`.
   */
  | {
      type: 'blend-pictures';
      requestId: string;
      layer: string;
      modes: GroupBlendMode[];
      size: ViewSize;
      camera?: Camera;
    }
  | { type: 'live-tail'; enabled: boolean }
  | { type: 'adaptive-quality'; enabled: boolean }
  /** Whether every layer blends in linear light ("Smooth color") or in encoded sRGB; saved with the document. */
  | { type: 'blending'; linear: boolean }
  /** How pixels show up close: smoothing and the pixel grid; see `PaintRenderer.setPixelView`. */
  | { type: 'pixel-view'; smooth: boolean; grid: boolean }
  /**
   * Shows, or stops showing, the red overlay of the mask being painted over the view: red where the mask hides, in
   * proportion. It shows only while a mask is the paint target, and never in exports, captures or colour sampling.
   * A view setting outside the drawing and its history; adding a mask turns it on. See `setMaskOverlay`.
   */
  | { type: 'mask-overlay'; enabled: boolean }
  /**
   * What strokes and fills on a mask paint: `reveal` (white, the default) or `hide` (black); the eraser always hides.
   * A view setting outside the drawing and its history; see `maskStrokeBrush`.
   */
  | { type: 'mask-paint'; paint: 'reveal' | 'hide' }

  /**
   * How the selection is outlined: whether its ants move, and the selection gesture in progress, if any, shown
   * before it applies; see `SelectionPreview`.
   */
  | { type: 'selection-view'; animate: boolean; preview?: SelectionPreview }
  /**
   * Names document regions whose layers with paint each state reports in `layersInRegions`, such as the active frame
   * of a frames module; replaces the regions named before.
   */
  | { type: 'watch-regions'; regions: Record<string, DocumentRect> }
  | ObserverCommand
  | { type: 'view'; camera: Camera; size: ViewSize; dpr: number }
  | {
      type: 'begin';
      brush: Brush;
      samples: Sample[];
      zoom?: number;
      /** Captured at contact and fixed for this stroke; never persisted with the preset. */
      modifiers?: Parameters<BrushEngine>[0]['modifiers'];
      /** The engine's authoritative seed for tape capture and replay. Replacement retains this seed. */
      seed?: number;
      /** Contact LOD stored on the begin command by version 1 intent tapes. */
      lod?: number;
    }
  | {
      type: 'samples';
      samples: Sample[];
      /**
       * Where the browser predicts the pen goes after these samples, shown ahead of the line until real samples
       * replace it and never committed; see `withPrediction`. Absent keeps the previous prediction, empty clears it.
       */
      predicted?: Sample[];
    }
  /**
   * The pen hovers over the canvas and is likely to touch it soon: keeps the GPU busy for a short while so its clock
   * is up for the first stroke frames; see the runtime's `warmGpu`.
   */
  | { type: 'warm' }
  /**
   * Replaces everything the current stroke painted with `samples`: the stroke's pixels so far are discarded and the
   * same layer, brush, engine, random seed and stroke decorations, such as symmetry, paint `samples` instead. They
   * bypass the stroke processor's smoothing, keeping only its pressure calibration, and get no idle clock; a prediction
   * shown is cleared, and later ones are not shown. The stroke
   * stays one undo step; later `samples` continue it unsmoothed. Ignored without a stroke in progress. Consecutive
   * replacements waiting in the queue merge into the latest. For example, QuickShape replaces a freehand stroke with
   * a clean shape.
   */
  | { type: 'replace-stroke'; samples: Sample[] }
  | { type: 'checkpoint'; includeTools?: boolean }
  | { type: 'end' | 'cancel' | 'save' | 'recover' }
  | { type: 'undo' | 'redo' }
  /**
   * Saves and stops the engine, which then posts `disposed`. With `handoff`, the undo history and renderer tools are
   * saved with the drawing, and the next engine to open it continues them; see `EngineHandoff`.
   */
  | { type: 'dispose'; handoff?: boolean }
  /**
   * Exports the document as a `.paint` file (`download`) or the presented view as a PNG (`png`). With a `requestId`,
   * the `download` event carries it back, so the client can keep the file instead of offering it to the user.
   */
  | { type: 'download'; requestId?: string }
  /**
   * With a `region`, the PNG shows that document rectangle at 100% instead of the view, reduced to the renderer's
   * pixel budget when larger, and is named `name`.
   */
  | { type: 'png'; requestId?: string; region?: DocumentRect; name?: string }
  /**
   * Exports the layers as a layered Photoshop document of `region`, or of everything drawn, named `name`; see
   * `writePsdFile`.
   */
  | { type: 'psd'; requestId?: string; region?: DocumentRect; name?: string }
  | { type: 'layer'; action: LayerAction }
  | OperationCommand
  /**
   * For a live session's author: lists the layers and the versions of at most `limit` tiles in `region`; see
   * `listLiveTiles`. `live-read` then reads versions of the latest listing.
   */
  | { type: 'live-list'; requestId: string; region: DocumentRect; limit: number }
  | { type: 'live-read'; requestId: string; versions: string[] }
  /** For a live session's viewer: shows the author's drawing as `state` says, outside undo history. */
  | { type: 'live-apply'; state: LiveState }
  /** A pixel edit of the engine's selection on a specific layer revision. */
  | ({ type: 'selection' } & Extract<DocumentOperation, { id: 'selection.pixels' }>['params'])
  /** Runs a pixel edit registered in `PaintModules.edits`, such as a bucket fill; see `defineDocumentEdit`. */
  | {
      type: 'edit';
      edit: string;
      command: unknown;
      requestId?: string;
      /** When set, skip the command if this preview is no longer active for the edit. */
      previewOpId?: number;
    }
  | { type: 'import'; text: string; requestId?: string }
  /** A `.paint` file, a legacy JSON drawing, or a Photoshop document, recognized by its contents. */
  | { type: 'import'; file: Blob; requestId?: string }
  /**
   * Keeps the drawing in a folder on disk: `save` keeps the current drawing in `directory`, `open` opens the drawing
   * kept there; either links the folder, so later checkpoints are written there too. `unlink` stops that, and
   * `access` resumes a linked folder after the browser was allowed to use it again. Needs storage with folders.
   */
  | { type: 'folder'; action: 'save' | 'open'; directory: FileSystemDirectoryHandle }
  | { type: 'folder'; action: 'unlink' | 'access' };

/** Starts a runtime on a transferred canvas; the first command of every worker connection. */
export type InitCommand = Extract<PaintCommand, { type: 'init' }>;

/** Runtime payloads include DOM-canvas initialization and legacy input for direct execution. */
export type PaintRuntimeCommand =
  | Exclude<PaintCommand, { type: 'init' }>
  | (Omit<InitCommand, 'canvas'> & { canvas: OffscreenCanvas | HTMLCanvasElement });

/** Older intent tapes and direct runtime fixtures use these tags. The connection accepts correlated operations. */
export type LegacyMutationCommand = Extract<PaintRuntimeCommand, {
  type: 'undo' | 'redo' | 'layer' | 'import' | 'folder' | 'selection' | 'feature' | 'history-source' | 'blending'
}>;

/** Commands admitted by an editor connection in either execution mode. */
export type PaintConnectionCommand = Exclude<PaintRuntimeCommand, LegacyMutationCommand>;

/** Resolved runtime engine, solver, and sampled tip resource ID for a stroke (dev/debug bridge only). */
export type StrokeResolution = {
  engineId: string;
  solverId: string;
  resourceId?: string;
};

/** A completed document operation, ordered by its per-runtime operation ID. */
export type EditReceipt = {
  opId: number;
  kind: 'stroke' | 'edit' | 'selection' | 'layer' | 'import' | 'live' | 'history' | 'feature';
  status: 'committed' | 'rolled-back' | 'rejected';
  revision: number;
  /** A content hash of the committed document at completion, when requested. */
  documentHash?: string;
  /** IDs of the layer, group or mask planes changed by the operation. */
  dirtyLayers: readonly string[];
  reason?: string;
  requestId?: string;
  /** Resolved stroke engine, solver, and sampled tip resource ID (dev/debug bridge only). */
  stroke?: StrokeResolution;
};

/** Lightweight status; pixel payloads are limited to explicit downloads and requested tool handoffs. */
export type PaintEvent =
  | IngressWarning
  | { type: 'receipt'; receipt: EditReceipt }
  | {
      type: 'frame';
      /** Original input-clock timestamp of the last fully processed sample batch, if any. */
      processedInputTime?: number;
      /** Main-thread event timestamp of the oldest new input consumed for this frame. */
      oldestInputTime?: number;
      /** Original input-clock timestamp of the newest received sample, including queued work. */
      receivedInputTime?: number;
      /** CPU time submitting this frame, excluding queue completion. */
      renderMs: number;
      /** Wall time waiting for submitted GPU work, not a GPU timestamp measurement. */
      queueWaitMs: number;
    }
  | {
      type: 'state';
      /** Data of the runtime's document features, such as paint symmetry, by feature ID. */
      features?: Record<string, unknown>;
      document: ReturnType<ReturnType<typeof createDocument>['state']>;
      camera: Camera;
      /** Whether the red overlay of the mask being painted is on; see the `mask-overlay` command. */
      maskOverlay?: boolean;
      /** What strokes and fills on a mask paint; see the `mask-paint` command. */
      maskPaint?: 'reveal' | 'hide';
      /** Ids of the layers with tiles in the primary view, in layer order; see `layersInView`. */
      layersInView?: string[];
      /** For each region named by `watch-regions`, the ids of the layers with tiles in it, in layer order. */
      layersInRegions?: Record<string, string[]>;
      saved: boolean;
      /** Active strokes are unsaved; saving means a completed checkpoint is being written. */
      saveState: 'saved' | 'unsaved' | 'saving';
      /**
       * The folder the drawing is kept in: its name, whether the browser allows using it (`prompt` until the user
       * is asked again), whether it is being written and how many versions are left, and the last failure writing it.
       */
      folder?: { name: string; access: 'granted' | 'prompt'; writing: boolean; pending: number; error?: string };
      /** Tiles the drawing refers to that storage lost; omitted when zero so the editor can warn without telemetry. */
      missingTiles?: number;
      /** The edit transaction currently holding an active preview, such as a stroke or transform; absent when idle. */
      transaction?: { opId: number; kind: EditReceipt['kind'] };
    }
  | {
      type: 'telemetry';
      /** Checkpoints in flight, reported while the dev bridge is enabled. */
      debugPendingSaves?: number;
      /** Document revision observed when this telemetry sample was emitted (dev bridge only). */
      debugRevision?: number;
      /** Monotonic telemetry emission sequence number per runtime instance (dev bridge only). */
      debugSequence?: number;
      gpuBytes: number;
      storage?: {
        ramBytes: number;
        dirtyBytes: number;
        reads: number;
        writes: number;
        pendingLoads: number;
        overviewReads: number;
        overviewWrites: number;
        overviewDirty: number;
        overviewDirtyBytes: number;
        /** Tiles the drawing refers to that storage lost; they read as transparent. */
        missingTiles: number;
      };
      /** Last submitted frame's individual tile draws; virtual page draws are reported separately. */
      rasterDraws?: { preview: number; committed: number };
      /** Latest available timings for viewport passes, with null GPU durations while pending or unavailable. */
      passTimings?: PassTiming[];
      /** Execution order, resource names, and frame-correlated timings for the debug viewport. */
      renderGraph?: RenderGraphSnapshot;
      /** Bounded staging memory for asynchronous eviction snapshots, included in gpuBytes. */
      readback?: { buffers: number; pending: number; bytes: number; batches: number; capacityWaits: number; capacityWaitMs: number };
      residentTiles: number;
      renderMs: number;
      debugTiles?: string[];
      debugPages?: (import('./virtualPages').VirtualPage & { resident: boolean; fallback: boolean })[];
      virtual?: {
        workYields: number;
        peakWorkCpuMs: number;
        peakWorkOperations: number;
        peakUploadBytes: number;
        activePageJobs: number;
        coveragePages: number;
        coveragePending: number;
        overviewBytes: number;
        builtPages: number;
        restoredPages: number;
        pages: number;
        pending: number;
        uploadedBytes: number;
        drawCalls: number;
        fallbackPages: number;
        gpuBytes: number;
      };
    }
  | {
      type: 'brush-resources';
      requestId: string;
      /** Acknowledges uploads/removals independently of document saving. Failure leaves the cache unchanged. */
      result: Result<
        { evicted: string[]; stats: ReturnType<ReturnType<typeof createBrushResources>['stats']> },
        string
      >;
    }
  | { type: 'ready' }
  | OperationReply
  | { type: 'debug-probed'; requestId: string; result: Result<DebugProbeReply, string> }
  | { type: 'debug-progress'; requestId: string; phase: DebugProbePhase }
  /** Result of replacing the drawing with a file, when the caller requested an acknowledgment. */
  | { type: 'imported'; requestId: string; result: Result<void, string> }
  | { type: 'brush-command'; requestId: string; result: Result<void, string> }
  /** Outcome of an `edit` command that carried a `requestId`, with the edit's `reply`. */
  | {
      type: 'edited';
      requestId: string;
      result: Result<unknown, string>;
      /** Effect of a successful module command on the document, outline or preview. */
      settlement?: OperationSettlement;
      /** ID of the transaction holding this edit's preview after the command, if one remains. */
      previewOpId?: number;
    }
  /** The `#rrggbb` color at a `pick-color` point, or `null` where the active layer has no paint to pick. */
  | { type: 'picked-color'; requestId: string; result: Result<PickedColor, string> }
  /** Ids of the raster layers painted at a `layers-at` point, topmost first; see `layersAt`. */
  | { type: 'layers-found'; requestId: string; result: Result<string[], string> }
  /** The pictures a `blend-pictures` command asked for, in the order of its modes. */
  | { type: 'blend-pictures'; requestId: string; result: Result<BlendPictures, string> }
  | { type: 'live-listed'; requestId: string; result: Result<LiveListing, string> }
  | { type: 'live-tiles'; requestId: string; result: Result<LiveTileBytes[], string> }
  | ObserverEvent
  | { type: 'checkpointed'; tools?: RendererToolState; historySource?: HistorySource }
  /** The selection changed, or a selection command finished; `selection` summarizes it, see `SelectionSummary`. */
  /** `source` is the layer whose pixels were last copied into a layer of their own, the sheet the pieces come from. */
  | { type: 'selection'; selection: SelectionSummary; hasClipboard: boolean; source?: string }
  | { type: 'disposed' }
  /**
   * The drawing's storage belongs to another engine, such as Paint in another tab: `busy` when this engine could not
   * open it, and never becomes ready; `lost` when another engine took it over, after which this one no longer saves.
   * See `lockStorage`.
   */
  | { type: 'storage-lock'; state: 'busy' | 'lost' }
  /**
   * A document was imported; UI state derived from its camera and feature data resets to them. `psdOpened` tells what a
   * Photoshop document lost on the way.
   */
  | { type: 'restored'; camera: Camera; features?: Record<string, unknown>; psdOpened?: PsdOpened }
  /**
   * `code` classifies renderer failures, for example `validation` versus a `lost` device. `background` marks a failure
   * of autosave or storage cleanup rather than of a command, so a stroke or checkpoint in progress is unaffected.
   */
  | { type: 'error'; message: string; recoverable: boolean; code?: GpuError['code']; background?: boolean }
  /** An exported file; `requestId` repeats the one of the `download` or `png` command that asked for it, if any. */
  | { type: 'download'; blob: Blob; name: string; requestId?: string };

/** Document, view and save status posted after changes and frames. */
export type StateEvent = Extract<PaintEvent, { type: 'state' }>;

/** A debug-only diagnostic about input the v1 connection ignored or sanitized. */
export type IngressWarning = { type: 'ingress-warning'; seq: number; generation: number } & (
  | { reason: 'second-init' | 'wrong-generation' | 'out-of-order' }
  | { reason: 'invalid-samples'; discarded: number }
);

/** Opt-in GPU, storage and wireframe diagnostics posted while telemetry is enabled. */
export type TelemetryEvent = Extract<PaintEvent, { type: 'telemetry' }>;

/** The selection's summary and clipboard availability, after the selection changed or a selection command. */
export type SelectionEvent = Extract<PaintEvent, { type: 'selection' }>;

/** Renderer tool state and the Erase to History source, handed from a checkpointed runtime to its replacement. */
export type CheckpointedEvent = Extract<PaintEvent, { type: 'checkpointed' }>;

/**
 * Pixel edits of the selection: copy, cut, paste, delete, move by an offset, or move (`new-layer`) or copy
 * (`copy-layer`) into a new layer. The clipboard is private to this editor session; paste writes into the active layer
 * at the copied coordinates and selects what was copied. The two that only read, `copy` and `copy-layer`, take the
 * topmost visible layer with pixels in the selection when the active layer has none there.
 */
export type SelectionAction = 'copy' | 'cut' | 'paste' | 'delete' | 'move' | 'new-layer' | 'copy-layer';

export type { ProtocolCommand } from './protocol/command';
export type { ProtocolQuery } from './protocol/query';
export type { ProtocolInputStream, ProtocolOutputStream } from './protocol/stream';
export type { EditMilestone, MilestoneEvent, PaintConnectionEvent, ProtocolEvent, ProtocolReply } from './protocol/event';
export type { PaintInputEnvelope, PaintOutputEnvelope } from './protocol/envelope';
export { decodePaintInput, decodePaintOutput, encodePaintInput, encodePaintOutput, encodeRecordedPaintInput } from './protocol/envelope';

export type { PsdOpened } from './psdFile';
