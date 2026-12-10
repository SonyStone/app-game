import type { ObserverCommand, ObserverEvent } from '../protocol';
import type { Brush, Sample } from '../brush';
import type { Camera, ViewSize } from '../camera';
import type { createDocument, Layer, TileChange } from '../document';
import type { createPaintRenderer } from '../gpu/renderer';
import type { StrokeProcessor, StrokeProcessorFactory } from '../strokeProcessors';
import type { createTileStore } from '../tileStore';
import type { BrushResourceReader, BrushResourcesFactory } from '@app-game/abr-paint/resources';
import type { DocumentEdit } from './documentEdit';
import type { DocumentFeature } from './documentFeature';
import type { RuntimeClock } from '../runtime/context';

/** Raster document operations shared by tools, persistence, history and selection. */
export type PaintDocument = ReturnType<typeof createDocument>;
/** One renderer owns document GPU resources and can present to multiple canvas targets. */
export type PaintRenderer = Awaited<ReturnType<typeof createPaintRenderer>>;
/** Renderer creation is scoped to a runtime/device lifetime, never to an individual target or stroke. */
export type RendererFactory = typeof createPaintRenderer;
/**
 * The part of the renderer a brush engine borrows for one stroke or idle command: the five stroke operations, plus
 * the committed-pixel read and Mixer services of canvas-sampling tools. Residency, targets, viewport and frame
 * composition stay with the runtime, which also clips the stroke to the selection and picks its LOD before contact.
 */
export type BrushStrokeRenderer = Pick<
  PaintRenderer,
  | 'begin'
  | 'paint'
  | 'preview'
  | 'finish'
  | 'cancel'
  | 'supportsPaintRound'
  | 'readCommittedPixel'
  | 'mixerCommand'
  | 'loadMixerFromCanvas'
>;

/** Immutable tile versions plus atomic checkpoints. Adapters must preserve undo references during collect,
 * reading its `live` callback when collection actually runs rather than when it is requested.
 * Save failures reject and retain staged pixels. close reports its outcome and releases resources.
 * Replication requires a separate ordered document-operation protocol, not just a storage adapter.
 */
export type PaintStorage = Omit<TileStore, 'folder'> & {
  /** Memory checkpoints support reopening within the adapter's lifetime. Other adapters persist checkpoints by default. */
  durability?: 'memory' | 'persistent';
  /** Keeping the drawing in a folder on disk, where the storage supports it; see the tile store's `folder`. */
  folder?: TileStore['folder'];
};
type TileStore = Awaited<ReturnType<typeof createTileStore>>;
/** Opens one storage session; its name identifies the document namespace. */
export type StorageFactory = (name: string) => Promise<PaintStorage>;

/** Owns one stroke. add commits input, preview is disposable, finish returns atomic document changes.
 * Methods are called serially; no engine or processor is replaced until this stroke ends/cancels.
 */
export type BrushSession = {
  add(samples: readonly Sample[]): Promise<void>;
  preview(enabled: boolean): void;
  finish(): Promise<TileChange[]>;
  cancel(): void;
  /** Ordered with input, while contact is held. True presents and continues ticking; false suspends until new input. */
  idle?(elapsedMs: number): Promise<boolean>;
};

/** Engine-specific GPU resources can be shared in the factory closure. Output need not be round dabs.
 * A custom engine must present its transient output through the paired renderer and return immutable tiles.
 */
export type BrushEngine = ((context: {
  /** Untrusted transport data; defineBrushEngine narrows it with the engine's decoder. */
  settings?: unknown;
  /** Decoded textures pinned for this stroke. Resolve required IDs before creating GPU state. */
  resources: BrushResourceReader;
  /** Borrowed contact settings. Engines must treat the brush and nested preset data as read-only. */
  brush: Brush;
  layer: Layer;
  /** Ordered current layers for engines that sample beyond the active layer. */
  layers?: readonly Layer[];
  /** Immutable selected history state for this layer. Missing means the layer did not exist there. */
  historySource?: Layer;
  /** Contact-time modifiers, separate from saved preset settings. Absent means no modifiers held. */
  modifiers?: Readonly<{ altKey: boolean }>;
  /** Camera captured at contact for tools with a fixed screen footprint. Defaults to unrotated 100%. */
  view?: Readonly<Pick<Camera, 'zoom' | 'angle' | 'mirrored'>>;
  /** Allows permanent LOD-based approximation; fixed at contact. */
  adaptiveQuality?: boolean;
  /** Target document LOD selected by the renderer, excluding temporary loading fallbacks. Defaults to zero. */
  lod?: number;
  /**
   * Random seed of the stroke, for engines with random dynamics such as scatter. The same when the runtime paints the
   * stroke again after `replace-stroke`, so a replaced stroke keeps its look; absent means choose one.
   */
  seed?: number;
  processor: StrokeProcessor;
  renderer: BrushStrokeRenderer;
}) => BrushSession) & {
  /** Optional idle tool action. Ordered with strokes; must not modify document pixels or history. */
  command?: (context: BrushCommandContext) => void | Promise<void>;
};

/** Commands borrow resources until completion and validate their own transport payload. */
export type BrushCommandContext = Omit<Parameters<BrushEngine>[0], 'processor'> & { command: unknown };

/** Explicit dependencies of the ordered runtime. Engines resolve at pen-down or for an idle command. */
export type PaintModules = {
  /** Constructs a document with the runtime's ID allocator and initial persisted feature values. */
  document: (options: { allocateId: () => string; features: Readonly<Record<string, unknown>> }) => PaintDocument;
  /** Creates the runtime-owned decoded brush cache, independent of document storage. */
  resources: BrushResourcesFactory;
  storage: StorageFactory;
  renderer: RendererFactory;
  processors: Readonly<Record<string, StrokeProcessorFactory>>;
  engines: Readonly<Record<string, BrushEngine>>;
  /** Tool/preset routing may select an ABR or other engine without modifying the command loop. */
  selectEngine: (brush: Brush) => string;
  /** Studio selects brush.stroke.mode; applications can select custom processor IDs. */
  selectProcessor: (brush: Brush) => string;
  /** Feature modules owning document data, such as paint symmetry; see `defineDocumentFeature`. */
  features: readonly DocumentFeature[];
  /** Read-only document observers installed for this runtime. */
  observers?: readonly DocumentObserver[];
  /** Pixel edits of feature modules, such as a bucket fill; see `defineDocumentEdit`. */
  edits: readonly DocumentEdit[];
};

/** Checks each module namespace before any runtime resources are opened. */
export function validatePaintModules(modules: Pick<PaintModules, 'features' | 'edits' | 'observers'>) {
  for (const list of [modules.features, modules.edits, modules.observers ?? []]) {
    const ids = list.map((module) => module.id);
    if (new Set(ids).size !== ids.length) {
      throw new Error('Document feature and edit IDs must be unique.');
    }
  }
}

/** Presentation target at the time it is assigned. The runtime snapshots its camera and size. */
export type CanvasTargetValue = {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  camera: Camera;
  size: ViewSize;
  dpr: number;
};

/** Derived document views run between edits, without writing history or checkpoints. */
export type DocumentObserver = {
  id: ObserverCommand['type'];
  open(context: {
    /** Schedules observer work on the owning runtime's clock. */
    clock: RuntimeClock;
    document: Pick<PaintDocument, 'layers' | 'nodes'>;
    storage: () => Pick<PaintStorage, 'read' | 'overviews'>;
    idle: () => boolean;
    post: (event: ObserverEvent) => void;
    onError: (error: unknown) => void;
  }): {
    receive: (command: ObserverCommand) => void;
    changed: () => void;
    /** Resolves when scheduled and running work for the current document is complete. */
    whenIdle?: () => Promise<void>;
    dispose: () => void;
  };
};
