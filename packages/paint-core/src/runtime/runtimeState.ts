import type { Result } from '../asyncResult';
import type { Sample } from '../brush';
import { defaultCamera, type Camera } from '../camera';
import type { BrushSession, CanvasTargetValue, DocumentObserver, PaintDocument, PaintModules, PaintRenderer, PaintStorage } from '../composition/contracts';
import type { PreviewTile } from '../composition/documentEdit';
import type { Layer } from '../document';
import type { FloatingPixels } from '../gpu/floatingPixels';
import type { DocumentRect } from '../layersInView';
import type { SelectionPixels } from '../selection';
import { emptySelection, type SelectionMask, type SelectionPreview } from '../selectionMask';
import type { StorageLock } from '../storageLock';
import type { TileData } from '../tilePixels';
import type { Command, RuntimeClock, RuntimeContext } from './context';
import type { PaintRuntimeMiddleware } from './middleware';
import type { FolderPoll } from './phaseWork';
import type { compileStrokeContact } from './strokeExecutionPlan';

type Timer = ReturnType<RuntimeClock['setTimeout']>;

/** The current connection and its waiting, coalescible input packets. */
export type AdmissionState = {
  generation: number;
  inputSeq: number;
  outputSeq: number;
  dispatchSeq: number;
  terminating: boolean;
  pendingReplace?: Command<'replace-stroke'>;
  pendingSamples?: Command<'samples'>;
};

/** Settings that can be updated at ingress, even when GPU work has suspended the command. */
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

/** GPU ownership, fences and the coalesced draw and hover clocks. */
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
};

/** A primary presentation can attach its fence before the draw moves on to secondary targets. */
export type PrimarySubmission = {
  canvas: CanvasTargetValue['canvas'];
  revision: number;
  epoch: number;
  fence?: Promise<void>;
};

/** The pinned stroke contact, current session and input timestamps used by presentation. */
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
  presentedAt: number;
  oldestInputTime?: number;
  processedInputTime?: number;
  receivedInputTime?: number;
};

/** Interaction state for document edits and the preview cache for composition. */
export type EditState = {
  activeOperation?: { requestId: string; committed: boolean };
  stagedLayerTiles: Set<TileData>;
  editStates: Map<string, unknown>;
  lastEdit?: { edit: string; historyId: number };
  floating?: FloatingPixels;
  tilePreview?: { tiles: Map<string, PreviewTile>; revision: number };
  previewHidden: boolean;
  shown?: { layers: Layer[]; revision: number; preview: EditState['tilePreview']; result: Layer[] };
};

/** Selection mask, gesture preview and the clipboard tile versions it keeps alive. */
export type SelectionState = {
  clipboard?: SelectionPixels;
  editingSelection: boolean;
  selection: SelectionMask;
  selectionPreview?: SelectionPreview;
  selectionAnimate: boolean;
  selectionTimer?: Timer;
};

/** The current storage lease, save versions and persistence clocks. */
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

/** Tables for one Paint kernel. Phase handlers receive the same tables for the lifetime of the connection. */
export type RuntimeState = RuntimeContext & {
  admission: AdmissionState;
  view: ViewState;
  frame: FrameState;
  stroke: StrokeState;
  edit: EditState;
  selection: SelectionState;
  save: SaveState;
  live: { liveVersions: Map<string, TileData> };
  observers: Map<string, ReturnType<DocumentObserver['open']>>;
  resources: ReturnType<PaintModules['resources']>;
  middleware?: PaintRuntimeMiddleware;
};

/** Initializes the tables before any renderer, observer or middleware can inspect them. */
export function createRuntimeTables(generation: number, document: PaintDocument, clock: RuntimeClock):
  Pick<RuntimeState, 'admission' | 'view' | 'frame' | 'stroke' | 'edit' | 'selection' | 'save' | 'live' | 'observers'> {
  return {
    admission: { generation, inputSeq: 0, outputSeq: 0, dispatchSeq: 1, terminating: false } satisfies AdmissionState,
    view: {
      camera: defaultCamera(), size: { width: 1, height: 1 }, dpr: 1,
      targets: new Map(), failedTargets: new WeakSet(), primaryAttached: true,
      debug: false, debugAt: 0, rendererLinear: false, pixelView: { smooth: true, grid: false },
      maskOverlay: false, maskPaint: 'reveal', diagnostics: false, telemetry: false, telemetryPending: false,
      documentState: document.state(), inView: { signature: '', ids: [] }, watched: { regions: {}, revision: -1, layers: {} }
    } satisfies ViewState,
    frame: { rendererEpoch: 0, lost: false, renderMs: 0, redraw: false, warmUntil: 0, warming: false } satisfies FrameState,
    stroke: {
      liveTail: true, adaptiveQuality: true, strokeReplaced: false, replacing: false,
      prediction: [], idleGeneration: 0, presentedAt: clock.now()
    } satisfies StrokeState,
    edit: { stagedLayerTiles: new Set(), editStates: new Map(), previewHidden: false } satisfies EditState,
    selection: { editingSelection: false, selection: emptySelection, selectionAnimate: true } satisfies SelectionState,
    save: {
      memoryStorage: false, stopped: false, leaseLost: false, importing: false,
      saved: true, saveVersion: 0, savedVersion: 0, pendingSaves: 0
    } satisfies SaveState,
    live: { liveVersions: new Map<string, TileData>() },
    observers: new Map<string, ReturnType<DocumentObserver['open']>>()
  };
}
