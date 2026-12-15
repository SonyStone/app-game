import type { SampledFlag, TgpuRoot, TgpuTexture } from 'typegpu';
import type { Brush } from '../brush';
import type { Point } from '../camera';
import type { Layer } from '../document';
import type { CheckpointedEvent } from '../protocol';
import type { TileData } from '../tilePixels';
import type { PaintBounds } from './paintBounds';
import type { PaintRendererOptions } from './renderer';
import type { RendererComparisons } from './rendererAssembly';
import type { StrokeRaster } from './strokeRaster';
import type { PaintTile, StrokeScratch } from './tileTextures';

/** A document-space brush mark. A solver may extend it with segment endpoints or other geometry. */
export type BrushMark = { x: number; y: number; radius: number; flow: number };
/** Ordered encoder, submission and deferred releases shared by all passes in a deposit. */
export type BrushCommands = {
  /** Advances each time pending GPU commands are submitted. */
  readonly version: number;
  /** Opens or reuses the encoder for the current submission. */
  encoder(): GPUCommandEncoder;
  /** Defers resource release until the encoded work has been submitted. */
  afterSubmit(release: () => void): void;
  /** Submits pending work before readback, buffer reuse or texture destruction. */
  flush(): void;
};

/** The host supplies a pre-stroke base, a clipped destination, and submission ordering for one tile. */
export type SolverTile = {
  commands: BrushCommands;
  scratch: StrokeScratch;
  target: GPUTextureView;
  bounds: PaintBounds;
  tx: number;
  ty: number;
  /** Clear the destination outside the scissor for a disposable preview tile. */
  preview?: boolean;
};

/** One raster operation. A sampling solver may substitute a direct deposit for accumulated coverage. */
export type TileOperation = {
  bounds(marks: readonly BrushMark[], tx: number, ty: number): PaintBounds | undefined;
  draw(tile: SolverTile, marks: readonly BrushMark[]): void;
};

/** Prepared stroke, used serially until release. Coverage sources are snapshotted in returned order on eviction. */
export type BrushSolverStroke = TileOperation & {
  /** Checks a complete input batch before any committed or preview tile changes. */
  validate?(marks: readonly BrushMark[]): void;
  tiles(mark: BrushMark): readonly string[];
  /** Initialize coverage, or copy it from a committed scratch tile for a disposable tail. */
  copyCoverage(scratch: StrokeScratch, source: StrokeScratch | undefined, commands: BrushCommands): void;
  /** Zero to three channels per tile, in a fixed order throughout this stroke. */
  coverageSources(scratch: StrokeScratch): readonly (GPUTexture | { texture: GPUTexture; side: number })[];
  restoreCoverage(scratch: StrokeScratch, pixels: readonly Uint8Array[], commands?: BrushCommands): void;
  /** Each deposit starts fresh and can borrow shared scratch. */
  transient?: boolean;
  /** Starts tool state after the host finishes configuring residency and presentation. */
  start?(): void;
  /** Overrides ordinary tile painting for ordered pickup, progress reporting, or shared stamp uploads. */
  paint?(marks: readonly BrushMark[]): Promise<void>;
  /** Materializes any deferred tile composites or persistent compute-atlas writes before render or commit. */
  flush?(evict?: boolean): Promise<void>;
  /** Materializes any deferred composite on one resident tile right before eviction readback. */
  flushTile?(tile: PaintTile, key: string, commands: BrushCommands): void;
  /** Release gesture state on finish, cancellation or renderer disposal. */
  release?(committed: boolean): void;
};

/** One device owns a solver. A prepared stroke borrows its pipelines until finish or cancel. */
export type BrushSolver<Settings = unknown> = {
  prepare(layer: Layer, brush: Brush, settings: Settings): BrushSolverStroke;
  /** Optional idle tool state exposed to the runtime between strokes. */
  retouch?: SolverRetouch;
  /** Samples canvas pixels for tools sharing this device. */
  captureRegion?: CaptureCanvas;
  /** Texture-cache telemetry when this solver has allocated brush images. */
  textureStats?(): Readonly<Record<string, number>> | undefined;
  bytes(): number;
  destroy(): void;
};

/** Idle tool operations understood by the runtime, independent of the solver that provides them. */
type SolverRetouch = {
  /** Captures tool paint for a device handoff between strokes. */
  snapshot(): Promise<ToolState>;
  /** Validates and restores a handoff before accepting new strokes. */
  restore(input: unknown): void;
  /** Loads or clears the foreground paint held by an idle tool. */
  mixerCommand(action: 'load' | 'clean', key: string, color: string, settings: MixerSettings): void;
  /** Samples the document at a point into the tool's paint supply. */
  loadMixerFromCanvas(
    load: MixerSettings & {
      key: string;
      color: string;
      point: Point;
      size: number;
      layers: readonly Layer[];
      allLayers: boolean;
      solid: boolean;
    }
  ): Promise<void>;
};

type ToolState = NonNullable<CheckpointedEvent['tools']>;
type MixerSettings = NonNullable<ToolState['mixer']>['settings'];

/** Borrowed GPU pixels. Submit consumers before capturing again, or use the same command batch. */
export type CaptureCanvas = (
  region: PaintBounds,
  layers: readonly Layer[],
  allLayers?: boolean,
  exact?: boolean,
  linear?: boolean,
  commands?: BrushCommands,
  maxDimension?: number
) => Promise<{ texture: TgpuTexture & SampledFlag; region: PaintBounds; width: number; height: number }>;

/** A registered engine can request its solver by ID at contact and sample the canvas for ordered retouch. */
export type BrushSolverFactory = ((root: TgpuRoot, host: BrushSolverHost) => BrushSolver | Promise<BrushSolver>) & {
  /** Stroke-only factories can compile after assembly. Idle services must be ready when assembly finishes. */
  background?: true;
};

/**
 * What a renderer lends its GPU brush solvers: tile acquisition and deposit for the active stroke, committed sources
 * and canvas capture for sampling tools, and stored tiles. Residency, the display cache, mip generation, eviction and
 * the blend space stay behind these operations. Calls are serialized with painting and rendering.
 */
export type BrushSolverHost = {
  /**
   * Draws `marks` with `operation` (the stroke's solver by default) into the active stroke's writable tiles, in
   * submission order: copies each tile's pre-stroke base, clips to the paint bounds and selection, and marks damage.
   */
  paint: StrokeRaster['paint'];
  /** Makes a tile of the stroke's layer resident and writable for a direct deposit; encodes uploads into `commands`. */
  acquireTile(layer: Layer, key: string, commands?: BrushCommands): Promise<PaintTile>;
  /**
   * Acquires a direct deposit's destinations in input order. All members stay resident during acquisition,
   * including later hits that would otherwise be recycled to satisfy an earlier miss.
   * Under pressure, `upcoming` may supply same-layer keys to retain preferentially for the next pickup.
   */
  acquireDepositTiles(
    layer: Layer,
    destinations: readonly { key: string }[],
    commands: BrushCommands,
    upcoming?: () => readonly string[]
  ): Promise<PaintTile[]>;
  /** Records a tile's pre-stroke pixels for undo before a direct deposit. True on its first write in this stroke. */
  touch: StrokeRaster['touch'];
  /** Invalidates a direct deposit's mips, display pixels and views. Pass the tile-local copy-back
   * bounds to limit repainting, or omit them if any pixel in the tile could have changed.
   */
  changed: StrokeRaster['changed'];
  /** Restores unmasked selection pixels from `base` onto `tile` after a deferred composite. */
  restoreClip(encoder: GPUCommandEncoder, tile: PaintTile, base: StrokeScratch['base'], key: string, bounds: PaintBounds): void;
  /** Returns a currently resident tile without loading or altering LRU order. */
  residentTile(layer: Layer, key: string): PaintTile | undefined;
  /** Whether a tile lies inside the paint bounds and the selection. */
  allowsTile(key: string): boolean;
  /**
   * How many tiles one batched direct deposit may hold resident without eviction recycling a destination before its
   * copy-back is encoded; 0 when the stroke cannot batch (per-tile scratch, paint bounds, a selection clip or a small
   * cache).
   */
  directDepositCapacity(): number;
  /**
   * How many writable tiles a compute retouch chunk may copy back simultaneously (at least 1 when small caches allow
   * single-tile copy-back; 0 when per-tile scratch, paint bounds or selection clipping disallow direct compute).
   */
  directComputeCapacity(): number;
  /** Resolves a stored tile reference through storage; raw pixels and absent tiles pass through. */
  readTile(pixels: TileData | undefined): Promise<Uint8Array | undefined>;
  /**
   * The committed texture of a layer tile for canvas pickup, including the active stroke's ink and excluding
   * previews, at full resolution; undefined when the tile is empty. With `minify`, mip levels up to `requiredMip` are
   * ready. `flush` submits pending readers before a source texture they read is replaced.
   */
  sourceTile(
    layer: Layer,
    key: string,
    minify: boolean,
    flush: (source?: TgpuTexture) => void,
    requiredMip: number
  ): Promise<(TgpuTexture & SampledFlag) | undefined>;
  /** Whether layers blend in linear light, read when a capture starts. */
  linearBlending(): boolean;
  /** Samples the canvas through the solver that provides capture; throws when none does. */
  capture: CaptureCanvas;
  /** Awaited between complete sampling dabs once their GPU writes are submitted; see `PaintRendererOptions`. */
  onPaintProgress: PaintRendererOptions['onPaintProgress'];
  /** Reference paths a GPU verification selected; empty in applications. Frozen: a solver cannot select one. */
  readonly comparisons: Readonly<RendererComparisons>;
};

/** Starts factories together. Stroke-only background factories and first-use factories are awaited at contact. */
export async function createBrushSolverRegistry<Factory>(
  factories: Readonly<Record<string, Factory>>,
  instantiate: (factory: Factory, capture: CaptureCanvas) => BrushSolver | Promise<BrushSolver>,
  background: (factory: Factory) => boolean = () => false
) {
  const instances = new Map<string, BrushSolver>();
  const pending = new Map<string, Promise<BrushSolver>>();
  let disposed = false;
  // Factories receive captureRegion before the provider is selected. It must see undefined during initialization.
  let sampling: BrushSolver | undefined = undefined;

  try {
    await Promise.all(
      Object.entries(factories).map(([id, factory]) => {
        const task = open(id, factory);
        return background(factory) ? undefined : task;
      })
    );
  } catch (error) {
    destroy();
    throw error;
  }

  const all = Object.keys(factories).flatMap((id) => instances.get(id) ?? []);
  sampling = all.find((solver) => solver.captureRegion);

  return {
    /**
     * The optional first-use factory lets an engine install its solver in a preview that never warmed it. A factory
     * whose compilation failed is opened again, so the next contact retries and reports a persisting failure itself.
     */
    get(id: string, fallback?: Factory) {
      const solver = instances.get(id) ?? pending.get(id);
      if (solver) {
        return solver;
      }

      if (disposed) {
        throw new Error('The brush renderer was disposed.');
      }

      const factory = Object.hasOwn(factories, id) ? factories[id] : fallback;
      if (factory) {
        return open(id, factory);
      }

      throw new Error(`Brush solver "${id}" is not registered.`);
    },
    retouch: all.find((solver) => solver.retouch)?.retouch,
    captureRegion,
    /** Sums the counters of all allocated brush image caches. */
    textureStats() {
      let totals: Record<string, number> | undefined;
      for (const cache of instances.values()) {
        const stats = cache.textureStats?.();
        if (stats) {
          totals ??= {};
          for (const [name, value] of Object.entries(stats)) {
            totals[name] = (totals[name] ?? 0) + value;
          }
        }
      }

      return totals;
    },
    /** Total device allocations owned by live solvers. */
    bytes: () => [...instances.values()].reduce((sum, solver) => sum + solver.bytes(), 0),
    destroy
  };

  function open(id: string, factory: Factory) {
    const task = Promise.resolve()
      .then(() => instantiate(factory, captureRegion))
      .then((solver) => {
        if (disposed) {
          solver.destroy();
          throw new Error('The brush renderer was disposed.');
        }

        instances.set(id, solver);
        pending.delete(id);
        return solver;
      });
    pending.set(id, task);
    // An unused background pipeline can reject before the first stroke observes its failure; forget it to retry later.
    void task.catch(() => {
      if (pending.get(id) === task) {
        pending.delete(id);
      }
    });
    return task;
  }

  /** Sampling is available after the idle service factories finish, before any stroke begins. */
  function captureRegion(...args: Parameters<CaptureCanvas>) {
    if (!sampling?.captureRegion) {
      throw new Error('No brush solver provides canvas sampling.');
    }

    return sampling.captureRegion(...args);
  }

  /** Releases each device-local solver once, including after partial initialization. */
  function destroy() {
    disposed = true;
    pending.clear();
    for (const solver of instances.values()) {
      solver.destroy();
    }

    instances.clear();
  }
}

/** Opens a scissored render pass on this operation's destination. The solver must end it before returning. */
export function openSolverPass(tile: SolverTile) {
  const pass = tile.commands.encoder().beginRenderPass({
    colorAttachments: [{ view: tile.target, loadOp: tile.preview ? 'clear' : 'load', storeOp: 'store' }]
  });
  const { x, y, width, height } = tile.bounds;
  pass.setScissorRect(x, y, width, height);
  return pass;
}
