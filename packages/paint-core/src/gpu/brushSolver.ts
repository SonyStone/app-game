import type { commandBatch } from '@app-game/abr-paint/gpu/commandBatch';
import type { SampledFlag, TgpuRoot, TgpuTexture } from 'typegpu';
import type { Brush } from '../brush';
import type { Layer } from '../document';
import type { PaintBounds } from './paintBounds';
import type { StrokeRaster } from './strokeRaster';
import type { StrokeScratch } from './tileTextures';

/** A document-space brush mark. A solver may extend it with segment endpoints or other geometry. */
export type BrushMark = { x: number; y: number; radius: number; flow: number };
export type BrushCommands = ReturnType<typeof commandBatch>;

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
  tiles(mark: BrushMark): readonly string[];
  /** Initialize coverage, or copy it from a committed scratch tile for a disposable tail. */
  copyCoverage(scratch: StrokeScratch, source: StrokeScratch | undefined, commands: BrushCommands): void;
  /** Zero to three channels per tile, in a fixed order throughout this stroke. */
  coverageSources(scratch: StrokeScratch): readonly (GPUTexture | { texture: GPUTexture; side: number })[];
  restoreCoverage(scratch: StrokeScratch, pixels: readonly Uint8Array[], commands?: BrushCommands): void;
  /** Each deposit starts fresh and can borrow shared scratch. */
  transient?: boolean;
  /** Overrides ordinary tile painting for ordered pickup, progress reporting, or shared stamp uploads. */
  paint?(marks: readonly BrushMark[]): Promise<void>;
  /** Release gesture state on finish, cancellation or renderer disposal. */
  release?(committed: boolean): void;
};

/** One device owns a solver. A prepared stroke borrows its pipelines until finish or cancel. */
export type BrushSolver<Settings = unknown> = {
  prepare(layer: Layer, brush: Brush, settings: Settings): BrushSolverStroke;
  bytes(): number;
  destroy(): void;
};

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
export type BrushSolverFactory = (root: TgpuRoot, raster: StrokeRaster, capture: CaptureCanvas) => BrushSolver;

/** Instantiates each requested solver once. Device tools accessible between strokes may supply an existing solver. */
export function createBrushSolverRegistry<Factory>(
  factories: Readonly<Record<string, Factory>>,
  instantiate: (factory: Factory) => BrushSolver,
  existing: Readonly<Record<string, BrushSolver>> = {}
) {
  const instances = new Map(Object.entries(existing));
  return {
    get(id: string) {
      let solver = instances.get(id);
      if (!solver) {
        if (!Object.hasOwn(factories, id)) {
          throw new Error(`Brush solver "${id}" is not registered.`);
        }

        solver = instantiate(factories[id]!);
        instances.set(id, solver);
      }

      return solver;
    },
    bytes: () => [...instances.values()].reduce((sum, solver) => sum + solver.bytes(), 0),
    destroy() {
      for (const solver of instances.values()) {
        solver.destroy();
      }

      instances.clear();
    }
  };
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
