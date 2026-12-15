import { commandBatch } from '@app-game/paint-gpu/commandBatch';
import type { TgpuRoot } from 'typegpu';
import { TILE_SIZE } from '../brush';
import type { Layer } from '../document';
import type { BrushCommands, BrushMark, TileOperation } from './brushSolver';
import type { createDisplayCache } from './displayCache';
import { clipPaintBounds, type PaintBounds } from './paintBounds';
import type { StrokeClip } from './strokeClip';
import type { StrokeData } from './strokeState';
import type { TargetViews } from './targetView';
import type { TileResidency } from './tileResidency';
import {
  createTile,
  destroyTile,
  prepareStroke,
  tileBytes,
  tileCoordinates,
  tileId,
  type PaintTile
} from './tileTextures';

/** Routes marks to writable tiles. Solvers own coverage and rasterization. The host owns eviction, base copies,
 * selection clipping and damage, including pooled display-only tails. All calls are serialized.
 */
export function createStrokeRaster(
  root: TgpuRoot,
  deps: {
    stroke: StrokeData;
    residency: TileResidency;
    displayCache: ReturnType<typeof createDisplayCache>;
    targets: TargetViews;
    sampler: ReturnType<TgpuRoot['createSampler']>;
    paintBounds?: PaintBounds;
    /** First contact replaces the entire streamed preview tile with live pixels. */
    streamed?: boolean;
    allowsTile: (key: string) => boolean;
    clip: StrokeClip;
  }
) {
  const { stroke, residency, displayCache, targets, paintBounds, allowsTile } = deps;
  const tailPool: PaintTile[] = [];

  return {
    paint,
    touch,
    changed,
    prepareTail,
    bytes: () => tailPool.reduce((sum, tile) => sum + tileBytes(tile), 0),
    destroy() {
      for (const tile of tailPool) {
        destroyTile(tile);
      }

      tailPool.length = 0;
    }
  };

  /** Draws in submission order. Sampled deposits refresh the base rectangle before each composite. */
  async function paint(
    marks: readonly BrushMark[],
    operation: TileOperation | undefined = stroke.current?.solver,
    options: {
      sampled?: boolean;
      /** Already culled to this one writable tile by a sampling solver. */
      onlyTile?: string;
      commands?: BrushCommands;
      /** Outer deposit batch whose sampled textures may still have pending reads. */
      batch?: BrushCommands;
      /** Sampling tools may preserve part of their coverage across deposits. */
      reset?: (scratch: ReturnType<typeof prepareStroke>, commands: BrushCommands, first: boolean) => void;
      beforeTile?: (key: string, commands: BrushCommands) => Promise<void>;
    } = {}
  ) {
    const current = stroke.current;
    if (!current || !operation || !marks.length) {
      return;
    }

    current.solver.validate?.(marks);
    const commands = options.commands ?? commandBatch(root.device);
    let pendingTiles = 0;
    try {
      // One dab touches every tile returned by its solver. A pre-culled deposit also needs no grouping.
      const grouped = marks.length > 1 && options.onlyTile === undefined ? groups(marks) : undefined;
      const rawKeys = grouped?.keys() ?? (options.onlyTile === undefined ? current.solver.tiles(marks[0]!) : [options.onlyTile]);
      const keys = orderResidentFirst(rawKeys, current.layer.id);
      for (const key of keys) {
        if (!grouped && !allowsTile(key)) {
          continue;
        }

        const touching = grouped?.get(key) ?? marks;
        const [tx, ty] = tileCoordinates(key);
        const region = operation.bounds(touching, tx, ty);
        const bounds = region && clipPaintBounds(paintBounds, tx, ty, region);
        if (!bounds) {
          continue;
        }

        if (options.beforeTile) {
          await options.beforeTile(key, commands);
        }

        const tile = residency.useResident(tileId(current.layer.id, key)) ?? await residency.ensure(current.layer, key, commands);
        const shared = residency.sharedScratch;
        const scratch = shared ? residency.samplingScratch(commands) : prepareStroke(root, tile);
        const first = touch(current.layer, key);
        if (first || shared || options.sampled) {
          const area = first && !shared ? fullTile : bounds;
          const origin = { x: area.x, y: area.y };
          commands
            .encoder()
            .copyTextureToTexture(
              { texture: root.unwrap(tile.texture), origin },
              { texture: root.unwrap(scratch.base), origin },
              [area.width, area.height]
            );
          if (options.reset) {
            options.reset(scratch, commands, first || shared);
          } else {
            current.solver.copyCoverage(scratch, undefined, commands);
          }
        }

        operation.draw({ tx, ty, target: tile.render, bounds, commands, scratch }, touching);
        deps.clip.restore(commands.encoder(), tile, scratch.base, key, bounds);
        changed(current.layer, key, tile, options.batch, bounds);
        if (++pendingTiles === (shared ? residency.scratchLimit : 32)) {
          commands.flush();
          pendingTiles = 0;
        }
      }
    } finally {
      if (!options.commands) {
        commands.flush();
      }
    }
  }

  /** Processes already-resident tiles before cold ones so footprints larger than the cache avoid 0%-hit thrashing. */
  function orderResidentFirst(keys: Iterable<string>, layerId: string) {
    if (typeof residency.has !== 'function') {
      return keys;
    }

    const resident: string[] = [];
    const cold: string[] = [];
    for (const key of keys) {
      if (residency.has(tileId(layerId, key))) {
        resident.push(key);
      } else {
        cold.push(key);
      }
    }

    if (!resident.length || !cold.length) {
      return resident.length ? resident : cold;
    }

    return [...resident, ...cold];
  }

  /** Groups marks by writable tile in input order before any raster work. */
  function groups(marks: readonly BrushMark[]) {
    const result = new Map<string, BrushMark[]>();
    const solver = stroke.current!.solver;
    for (const mark of marks) {
      for (const key of solver.tiles(mark)) {
        const group = result.get(key);
        if (group) {
          group.push(mark);
        } else if (allowsTile(key)) {
          result.set(key, [mark]);
        }
      }
    }

    return result;
  }

  /** Records the pre-stroke tile for undo. Returns true on its first write. */
  function touch(layer: Layer, key: string) {
    const id = tileId(layer.id, key);
    if (stroke.tiles.has(id)) {
      return false;
    }

    if (deps.streamed) {
      targets.mark(key);
    }

    stroke.tiles.set(id, { before: layer.tiles.get(key) });
    return true;
  }

  /** Invalidates mipmaps, cached display pixels and views after a tile write. */
  function changed(layer: Layer, key: string, tile: PaintTile, batch?: BrushCommands, bounds?: PaintBounds) {
    tile.mipLevelReady = 0;
    tile.strokeDirty = true;
    displayCache.remove(tileId(layer.id, key), batch?.flush);
    targets.mark(key, bounds);
  }

  /** Copies the committed base and solver coverage into an independent preview slot. */
  function prepareTail(
    original: PaintTile,
    active: boolean,
    tail: readonly BrushMark[],
    slot: number,
    tx: number,
    ty: number
  ) {
    const solver = stroke.current!.solver;
    const temporary = tailPool[slot] ?? (tailPool[slot] = createTile(root, undefined, deps.sampler));
    const scratch = prepareStroke(root, temporary);
    const commands = commandBatch(root.device);
    commands
      .encoder()
      .copyTextureToTexture(
        { texture: root.unwrap(active ? original.scratch!.base : original.texture) },
        { texture: root.unwrap(scratch.base) },
        [TILE_SIZE, TILE_SIZE]
      );
    solver.copyCoverage(scratch, active ? original.scratch : undefined, commands);
    const bounds = clipPaintBounds(paintBounds, tx, ty)!;
    solver.draw({ commands, scratch, target: temporary.render, bounds, tx, ty, preview: true }, tail);
    deps.clip.restore(commands.encoder(), temporary, scratch.base, `${tx},${ty}`, bounds);
    commands.flush();
    temporary.mipLevelReady = 0;
    return temporary;
  }
}

/** Shared tile services borrowed by GPU brush solvers. */
export type StrokeRaster = ReturnType<typeof createStrokeRaster>;

const fullTile = { x: 0, y: 0, width: TILE_SIZE, height: TILE_SIZE };
