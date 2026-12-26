import type { ColorTable } from '../colorTable';
import type { createStrokeFrameBudget } from './strokeFrameBudget';
import type { Result } from '../asyncResult';
import type { Brush, Sample } from '../brush';
import { defaultCamera, type Camera } from '../camera';
import type { BrushSession, CanvasTargetValue, DocumentObserver, PaintDocument, PaintModules, PaintRenderer, PaintStorage } from '../composition/contracts';
import type { PreviewTile } from '../composition/documentEdit';
import type { DocumentNode, Layer } from '../document';
import type { createEffectCoverage } from '../effectCoverage';
import type { EffectCoverage } from '../layerTree';
import type { FloatingPixels } from '../gpu/floatingPixels';
import type { DocumentRect } from '../layersInView';
import type { StateEvent } from '../protocol';
import type { SelectionPixels } from '../selection';
import { emptySelection, type SelectionMask, type SelectionPreview } from '../selectionMask';
import type { StorageLock } from '../storageLock';
import type { TileData } from '../tilePixels';
import type { Command, RuntimeClock, RuntimeContext } from './context';
import type { PaintRuntimeMiddleware } from './middleware';
import type { FolderPoll } from './phaseWork';
import type { compileStrokeContact, StrokeExecutionPlan } from './strokeExecutionPlan';

type Timer = ReturnType<RuntimeClock['setTimeout']>;

/**
 * The transport and the ingress sequence of the current dispatch.
 * Written by the kernel.
 */
export type AdmissionState = {
  generation: number;
  inputSeq: number;
  outputSeq: number;
  dispatchSeq: number;
  terminating: boolean;
};

/**
 * Waiting coalescible packets and the most recent sample received at ingress.
 * Written by command batching.
 */
export type BatchState = {
  pendingReplace?: Command<'replace-stroke'>;
  pendingSamples?: Command<'samples'>;
  receivedInputTime?: number;
};

/**
 * Settings that can be updated at ingress, even when GPU work has suspended the command.
 * Written by viewport and the kernel's compose effects.
 */
export type ViewState = {
  canvas?: CanvasTargetValue['canvas'];
  camera: Camera;
  size: CanvasTargetValue['size'];
  dpr: number;
  targets: Map<string, CanvasTargetValue>;
  failedTargets: WeakSet<CanvasTargetValue['canvas']>;
  primaryAttached: boolean;
  debug: boolean;
  debugAt: number;
  rendererLinear: boolean;
  pixelView: { smooth: boolean; grid: boolean };
  maskOverlay: boolean;
  maskPaint: 'reveal' | 'hide';
  diagnostics: boolean;
  telemetry: boolean;
  telemetryPending: boolean;
  documentState: ReturnType<PaintDocument['state']>;
  inView: { signature: string; ids: string[] };
  watched: { regions: Record<string, DocumentRect>; revision: number; layers: Record<string, string[]> };
};

/**
 * GPU ownership, fences and the coalesced draw and hover clocks.
 * Written by viewport. Stroke input records the oldest sample awaiting a frame.
 */
export type FrameState = {
  renderer?: PaintRenderer;
  rendererEpoch: number;
  primarySubmission?: PrimarySubmission;
  lost: boolean;
  renderMs: number;
  redraw: boolean;
  renderTimer?: Timer;
  previousFrame?: Promise<Result<void>>;
  warmUntil: number;
  warmTimer?: Timer;
  warming: boolean;
  presentedAt: number;
  oldestInputTime?: number;
};

/** A primary presentation can attach its fence before the draw moves on to secondary targets. */
export type PrimarySubmission = {
  canvas: CanvasTargetValue['canvas'];
  revision: number;
  epoch: number;
  fence?: Promise<void>;
};

/**
 * The pinned stroke contact, current session and input timestamps used by presentation.
 * Written by stroke input, including baseline restore.
 */
export type StrokeState = {
  liveTail: boolean;
  adaptiveQuality: boolean;
  strokeSession?: BrushSession;
  strokeContact?: ReturnType<typeof compileStrokeContact>['contact'];
  strokeReplaced: boolean;
  replacing: boolean;
  prediction: readonly Sample[];
  idleTimer?: Timer;
  idleGeneration: number;
  progressSince: number;
  frameBudget?: ReturnType<typeof createStrokeFrameBudget>;
  processedInputTime?: number;
  /** What the stroke in progress received so far, to draw it again; see `StrokeRecord`. */
  received?: { original: Brush; input: StrokeInput[] };
  /** The latest stroke, while nothing else changed the drawing since. */
  latest?: StrokeRecord;
};

/** A packet of samples a stroke received, or the time it spent at rest between two of them, in milliseconds. */
export type StrokeInput = { samples: readonly Sample[] } | { rest: number };

/** A committed stroke as `stroke.redraw` draws it again. */
export type StrokeRecord = {
  plan: StrokeExecutionPlan;
  /** The brush it was first drawn with, before any redrawing. */
  original: Brush;
  input: readonly StrokeInput[];
  /** Whether a replacement gave it its samples, which bypass smoothing; see `replace-stroke`. */
  replaced: boolean;
  /** The undo step before it and its own; without its own, the stroke as last drawn left no paint. */
  before: number | undefined;
  step?: number;
};

/**
 * Interaction state for document edits and the preview cache for composition.
 * Written by document edits, including preview projection and rollback during composition.
 */
export type EditState = {
  stagedLayerTiles: Set<TileData>;
  editStates: Map<string, unknown>;
  lastEdit?: { edit: string; historyId: number };
  floating?: FloatingPixels;
  tilePreview?: { tiles: Map<string, PreviewTile>; revision: number };
  previewHidden: boolean;
  /** Settings of an adjustment being dragged; see `previewAdjustment`. `table` follows once it is made. */
  adjustmentPreview?: { id: string; revision: number; table?: ColorTable };
  /** The drawing with effects being dragged; see `previewEffects`. `shown` is how its layers composite. */
  effectPreview?: {
    nodes: readonly DocumentNode[];
    revision: number;
    shown?: { coverage: EffectCoverage; layers: Layer[] };
  };
  shown?: { layers: Layer[]; revision: number; preview: EditState['tilePreview']; result: Layer[] };
};

/**
 * Selection mask, gesture preview and the clipboard tile versions it keeps alive.
 * Written by selection, including baseline restore.
 */
export type SelectionState = {
  clipboard?: SelectionPixels;
  editingSelection: boolean;
  selection: SelectionMask;
  /** The layer whose pixels `copy-layer` last took. */
  copiedFrom?: string;
  selectionPreview?: SelectionPreview;
  selectionAnimate: boolean;
  selectionTimer?: Timer;
};

/**
 * The current storage lease, save versions and persistence clocks.
 * Written by storage, including checkpoint invalidation requested by a probe.
 */
export type SaveState = {
  tileStore?: PaintStorage;
  memoryStorage: boolean;
  storageLock?: StorageLock;
  stopped: boolean;
  leaseLost: boolean;
  importing: boolean;
  saved: boolean;
  saveVersion: number;
  savedVersion: number;
  pendingSaves: number;
  saveTimer?: Timer;
  viewTimer?: Timer;
  collectTimer?: Timer;
  folderPoll?: FolderPoll;
};

/** The drawing at a layer revision, or with effects being dragged. */
export type CoverageTarget = { revision: number; preview?: EditState['effectPreview'] };

/**
 * Where layer effects paint, derived from the drawing between strokes; see `scheduleEffects`.
 * Written by the effect service.
 */
export type EffectState = {
  coverage?: ReturnType<typeof createEffectCoverage>;
  /** What the coverage is of, once it is done. */
  covered?: CoverageTarget;
  /** What it is being made of; `shows` once it is done in view. */
  target?: CoverageTarget & { shows?: boolean };
  /** An update waits in the queue or runs. */
  queued: boolean;
  /** Settles once the update under way, if any, stops. */
  work: Promise<void>;
};

/** Tables for one Paint kernel. Phase handlers receive the same tables for the lifetime of the connection. */
export type RuntimeState = RuntimeContext & {
  admission: AdmissionState;
  batch: BatchState;
  /** Written by the kernel as an operation settles. */
  operation: { active?: { requestId: string; committed: boolean } };
  view: ViewState;
  frame: FrameState;
  stroke: StrokeState;
  edit: EditState;
  selection: SelectionState;
  save: SaveState;
  effects: EffectState;
  /** Written by Live Drawing as it exports tile versions. */
  live: { liveVersions: Map<string, TileData> };
  /** Written by the kernel while connecting document observers. */
  observers: Map<string, ReturnType<DocumentObserver['open']>>;
  /** Written by stroke input and the kernel during baseline restore and teardown. */
  resources: ReturnType<PaintModules['resources']>;
  middleware?: PaintRuntimeMiddleware;
};

/** Initializes the tables before any renderer, observer or middleware can inspect them. */
export function createRuntimeTables(generation: number, document: PaintDocument, clock: RuntimeClock):
  Pick<RuntimeState, 'admission' | 'batch' | 'operation' | 'view' | 'frame' | 'stroke' | 'edit' | 'selection' | 'save' | 'effects' | 'live' | 'observers'> {
  const documentState = document.state();
  const now = clock.now();
  return {
    admission: { generation, inputSeq: 0, outputSeq: 0, dispatchSeq: 1, terminating: false } satisfies AdmissionState,
    batch: {},
    operation: {},
    view: {
      camera: defaultCamera(), size: { width: 1, height: 1 }, dpr: 1,
      targets: new Map(), failedTargets: new WeakSet(), primaryAttached: true,
      debug: false, debugAt: 0, rendererLinear: false, pixelView: { smooth: true, grid: false },
      maskOverlay: false, maskPaint: 'reveal', diagnostics: false, telemetry: false, telemetryPending: false,
      documentState, inView: { signature: '', ids: [] }, watched: { regions: {}, revision: -1, layers: {} }
    } satisfies ViewState,
    frame: { rendererEpoch: 0, lost: false, renderMs: 0, redraw: false, warmUntil: 0, warming: false, presentedAt: now } satisfies FrameState,
    stroke: {
      liveTail: true, adaptiveQuality: true, strokeReplaced: false, replacing: false,
      prediction: [], idleGeneration: 0, progressSince: now
    } satisfies StrokeState,
    edit: { stagedLayerTiles: new Set(), editStates: new Map(), previewHidden: false } satisfies EditState,
    selection: { editingSelection: false, selection: emptySelection, selectionAnimate: true } satisfies SelectionState,
    save: {
      memoryStorage: false, stopped: false, leaseLost: false, importing: false,
      saved: true, saveVersion: 0, savedVersion: 0, pendingSaves: 0
    } satisfies SaveState,
    effects: { queued: false, work: Promise.resolve() } satisfies EffectState,
    live: { liveVersions: new Map<string, TileData>() },
    observers: new Map<string, ReturnType<DocumentObserver['open']>>()
  };
}

/** Provides the already-opened storage port to a consumer of pixels. */
export function requireStore({ save }: { save: Readonly<Pick<SaveState, 'tileStore'>> }) {
  if (!save.tileStore) {
    throw new Error('Paint storage is used before it was opened.');
  }
  return save.tileStore;
}

/** Projects the current stroke and write state into the status reported to the editor. */
export function saveStatus({ save, stroke }: Pick<RuntimeState, 'save' | 'stroke'>): StateEvent['saveState'] {
  return stroke.strokeSession !== undefined ? 'unsaved' : save.pendingSaves > 0 ? 'saving' : save.saved ? 'saved' : 'unsaved';
}
