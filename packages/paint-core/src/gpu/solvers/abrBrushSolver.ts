import { createAbrStamps, type AbrRasterSettings, type AbrTile } from '@app-game/abr-paint/gpu/abrStamps';
import { expandToRasterGrid } from '@app-game/abr-paint/gpu/brushBatchSize';
import { createCanvasPickup, type PickupRegion } from '@app-game/abr-paint/gpu/canvasPickup';
import { commandBatch } from '@app-game/abr-paint/gpu/commandBatch';
import { createAbrRetouch } from '@app-game/abr-paint/gpu/retouch';
import { createSmudgeDepositBatch, planSmudgeDeposits } from '@app-game/abr-paint/gpu/smudgeDepositBatch';
import { directStampBounds, stampBounds } from '@app-game/abr-paint/gpu/stampBounds';
import type { TgpuRoot } from 'typegpu';
import { dabIntersectsTile, dabTiles, TILE_SIZE, type Brush, type Dab } from '../../brush';
import type { Layer } from '../../document';
import { isEmptyPackedTile, unpackTile } from '../../tilePixels';
import { openSolverPass, type BrushCommands, type BrushSolverStroke, type SolverTile } from '../brushSolver';
import type { PaintRendererOptions } from '../renderer';
import type { createStrokeRaster, StrokeRaster } from '../strokeRaster';
import {
  historyTexture,
  replacePixels,
  STAMP_CAPACITY,
  tileCoordinates,
  tileId,
  type createMipmapEnsurer,
  type PaintTile,
  type StrokeScratch
} from '../tileTextures';

/** The synced ABR engine supplies decoded GPU resources in its legacy fourth renderer.begin argument. */
export type AbrStrokeSettings = AbrRasterSettings<Layer>;

/** The ABR engine can request analytic round coverage while keeping its own sampler and brush controls. */
export function analyticRoundBrush(brush: Brush, settings: AbrStrokeSettings): Brush | undefined {
  if (settings.coverage === 'paint-round-v1') {
    return {
      ...brush,
      hardness: settings.values.hardness / 100,
      opacity: settings.compositeOpacity ?? 1,
      tool: settings.values.tool.type === 'ErTl' ? 'eraser' : 'brush'
    };
  }
}

/** ABR stamps, canvas pickup and retouch reservoirs share a device. The tile host owns damage and snapshots. */
export function createAbrBrushSolver(
  root: TgpuRoot,
  raster: StrokeRaster,
  deps: Parameters<typeof createStrokeRaster>[1] & {
    ensureMipmaps: ReturnType<typeof createMipmapEnsurer>;
    linearBlending(): boolean;
  },
  options: PaintRendererOptions
) {
  const { residency, stroke, displayCache, allowsTile } = deps;
  const device = root.device;
  let abrStamps: ReturnType<typeof createAbrStamps> | undefined;
  let smudgeDeposits: ReturnType<typeof createSmudgeDepositBatch> | undefined;
  let pickup: ReturnType<typeof createCanvasPickup<Layer>> | undefined;
  const historyTiles = new Map<string, ReturnType<typeof historyTexture>>();
  const spareHistoryTiles: ReturnType<typeof historyTexture>[] = [];
  const scratchTiles = new WeakMap<StrokeScratch, AbrTile>();
  const retouch = createAbrRetouch<Layer>(
    root,
    {
      capture: captureRegion,
      deposit: (marks, sampled, key, batch) => deposit!(marks, sampled, key, batch),
      tileKeys: (dab) => dabTiles(dab).filter(allowsTile)
    },
    options
  );
  type Deposit = Parameters<typeof createAbrRetouch<Layer>>[1]['deposit'];
  let deposit: Deposit | undefined;

  return {
    prepare,
    retouch,
    captureRegion,
    textureStats: () => abrStamps?.stats(),
    bytes: () =>
      (abrStamps?.stats().bytes ?? 0) +
      (pickup?.bytes() ?? 0) +
      (smudgeDeposits?.bytes() ?? 0) +
      (historyTiles.size + spareHistoryTiles.length) * TILE_SIZE * TILE_SIZE * 4 +
      retouch.bytes(),
    destroy() {
      retouch.destroy();
      abrStamps?.destroy();
      for (const texture of [...historyTiles.values(), ...spareHistoryTiles]) {
        texture.destroy();
      }

      historyTiles.clear();
      spareHistoryTiles.length = 0;
      pickup?.destroy();
      smudgeDeposits?.destroy();
    }
  };

  function prepare(layer: Layer, brush: Brush, settings: AbrStrokeSettings): BrushSolverStroke {
    if (!settings) {
      throw new Error('The ABR solver requires decoded raster settings from its engine.');
    }

    const abr = (abrStamps ??= createAbrStamps(root, options.batchSampledMasks));
    abr.prepare({ ...settings, alphaLock: layer.alphaLock });
    const transient =
      !!(settings.smudge || settings.filter || settings.mixer) && !(settings.values.useDualBrush && settings.dual);
    const coverage = abr.coveragePlan(transient);
    retouch.begin(settings, brush.color, transient && options.sharedScratch !== false);
    deposit = paintStamps;

    return {
      transient,
      tiles: dabTiles,
      bounds,
      draw: drawAccumulated,
      copyCoverage(scratch, source, commands) {
        tileFor(scratch).coverage.copyFrom(source && tileFor(source).coverage, commands);
      },
      coverageSources: (scratch) => coverage.sources(tileFor(scratch).coverage),
      restoreCoverage(scratch, pixels, commands) {
        tileFor(scratch).coverage.restore(coverage.snapshot(pixels), unpackTile, commands);
      },
      async paint(dabs) {
        if (retouch.active) {
          return retouch.paint(dabs);
        }

        if (!options.onPaintProgress) {
          return paintStamps(dabs);
        }

        const batchSize = abr.paintBatchSize(dabs);
        for (let offset = 0; offset < dabs.length; offset += batchSize) {
          await paintStamps(dabs.slice(offset, offset + batchSize));
          await options.onPaintProgress();
        }
      },
      release(committed) {
        if (committed) {
          retouch.finish();
        } else {
          retouch.cancel();
        }

        deposit = undefined;
        spareHistoryTiles.push(...historyTiles.values());
        historyTiles.clear();
      }
    };

    function tileFor(scratch: StrokeScratch) {
      let tile = scratchTiles.get(scratch);
      if (!tile) {
        tile = abr.createTile(scratch.base, scratch.mask, STAMP_CAPACITY);
        scratchTiles.set(scratch, tile);
        scratch.resources.add(tile);
      }

      return tile;
    }

    function bounds(dabs: readonly Dab[], tx: number, ty: number) {
      return expandToRasterGrid(stampBounds(dabs, tx, ty), abr.rasterScale());
    }

    function drawAccumulated(tile: SolverTile, dabs: readonly Dab[], sampled?: Parameters<Deposit>[1]) {
      const destination = tileFor(tile.scratch);
      for (let offset = 0; offset < dabs.length; offset += STAMP_CAPACITY) {
        if (offset) {
          tile.commands.flush();
        }

        abr.draw(destination, tile.commands, dabs.slice(offset, offset + STAMP_CAPACITY), tile.tx, tile.ty);
      }

      const pass = openSolverPass(tile);
      abr.composite(destination, pass, sampled);
      pass.end();
    }

    async function paintStamps(
      dabs: readonly Dab[],
      sampled?: Parameters<Deposit>[1],
      onlyTile?: string,
      batch?: BrushCommands
    ) {
      if (!dabs.length) {
        return;
      }

      const direct =
        !!sampled &&
        options.directSmudge !== false &&
        abr.canDrawDirect() &&
        dabs.length === 1 &&
        !dabs[0]!.abr?.secondary;
      const commands = batch ?? commandBatch(device);
      try {
        if (
          direct &&
          residency.sharedScratch &&
          !deps.paintBounds &&
          !deps.clip.active() &&
          options.batchSmudgeTiles !== false &&
          residency.residentLimit >= 8 &&
          !settings.historySource &&
          abr.canBatchDirect()
        ) {
          const keys = onlyTile ? [onlyTile].filter(allowsTile) : dabTiles(dabs[0]!).filter(allowsTile);
          if (keys.length >= 8) {
            await batchDirect(dabs[0]!, sampled, keys, commands, batch);
            return;
          }
        }

        const stamp = direct ? abr.prepareDirect(dabs[0]!) : undefined;
        if (!direct) {
          abr.beginPaint(dabs);
        }

        let captured = sampled;
        try {
          const coords = onlyTile === undefined ? undefined : tileCoordinates(onlyTile);
          const touching = coords ? dabs.filter((dab) => dabIntersectsTile(dab, ...coords)) : dabs;
          await raster.paint(
            touching,
            {
              bounds: direct
                ? (marks, tx, ty) => expandToRasterGrid(directStampBounds(marks[0]!, tx, ty), abr.rasterScale())
                : bounds,
              draw(tile, marks) {
                const { tx, ty } = tile;
                const pickup = captured && {
                  ...captured,
                  x: tx * TILE_SIZE - captured.x,
                  y: ty * TILE_SIZE - captured.y
                };
                if (direct) {
                  const destination = tileFor(tile.scratch);
                  abr.prepareTile(destination, commands, tx, ty);
                  const pass = openSolverPass(tile);
                  abr.draw(destination, commands, marks, tx, ty, { pass, pickup: pickup!, stamps: stamp });
                  pass.end();
                } else {
                  drawAccumulated(tile, marks, pickup);
                }
              }
            },
            {
              commands,
              onlyTile,
              sampled: !!sampled,
              reset(scratch, commands, first) {
                if (!direct) {
                  tileFor(scratch).coverage.clear(commands, first);
                }
              },
              beforeTile:
                settings.historySource &&
                (async (key, commands) => {
                  const texture = await historyTile(settings.historySource!, key, commands);
                  const [tx, ty] = tileCoordinates(key);
                  const region = { x: tx * TILE_SIZE, y: ty * TILE_SIZE, width: TILE_SIZE, height: TILE_SIZE };
                  captured = {
                    patch: { texture, width: TILE_SIZE, height: TILE_SIZE, region },
                    ...region,
                    strength: 1,
                    fingerPainting: false,
                    history: true
                  };
                })
            }
          );
        } finally {
          abr.endPaint(commands);
        }
      } finally {
        if (!batch) {
          commands.flush();
        }
      }
    }

    async function batchDirect(
      dab: Dab,
      sampled: Parameters<Deposit>[1],
      keys: string[],
      commands: BrushCommands,
      batch?: BrushCommands
    ) {
      // Leave enough slots free that eviction cannot recycle a destination before copy-back is encoded.
      const capacity = Math.min(32, residency.residentLimit - residency.evictionSize + 1);
      smudgeDeposits ??= createSmudgeDepositBatch(root, abr);
      for (const chunk of planSmudgeDeposits(dab, keys, capacity)) {
        const tiles: PaintTile[] = [];
        for (const { key } of chunk.tiles) {
          tiles.push(await residency.ensure(layer, key, commands));
        }

        for (const { key } of chunk.tiles) {
          raster.touch(layer, key);
        }

        smudgeDeposits.draw(
          commands,
          dab,
          sampled,
          chunk,
          tiles.map((tile) => root.unwrap(tile.texture))
        );
        chunk.tiles.forEach(({ key }, i) => raster.changed(layer, key, tiles[i]!, batch));
      }
    }
  }
  /** Returns the stroke's resident copy of a history-source tile, uploading it on first use. At most HISTORY_TILES
   * stay resident; recycling the least recently used one first submits every encoded reader of it.
   */
  async function historyTile(source: Layer, key: string, commands: ReturnType<typeof commandBatch>) {
    const cached = historyTiles.get(key);
    if (cached) {
      historyTiles.delete(key);
      historyTiles.set(key, cached);
      return cached;
    }

    let texture = spareHistoryTiles.pop();
    if (!texture && historyTiles.size >= HISTORY_TILES) {
      const [oldest, recycled] = historyTiles.entries().next().value!;
      commands.flush();
      historyTiles.delete(oldest);
      texture = recycled;
    }

    texture ??= historyTexture(root);
    try {
      replacePixels(device, root.unwrap(texture), await residency.readTile(source.tiles.get(key)), commands);
    } catch (error) {
      spareHistoryTiles.push(texture);
      throw error;
    }

    historyTiles.set(key, texture);
    return texture;
  }

  /** Samples current pixels for canvas-dependent tools, excluding disposable previews.
   * The borrowed GPU patch remains valid until the next capture or renderer disposal.
   * Call only between submitted paint operations; all renderer operations are serialized by the runtime.
   */
  async function captureRegion(
    region: PickupRegion,
    layers: readonly Layer[],
    allLayers = false,
    exact = false,
    linear = false,
    commands?: ReturnType<typeof commandBatch>,
    maxDimension?: number
  ) {
    pickup ??= createCanvasPickup<Layer>(root, async (layer, key, minify, flush, requiredMip) => {
      const id = tileId(layer.id, key);
      const snapshot = stroke.tiles.get(id);
      if (!layer.tiles.has(key) && !snapshot) {
        return undefined;
      }

      let tile;
      if (residency.has(id)) {
        tile = await residency.ensure(layer, key);
      } else if (options.displayCache === false) {
        flush();
        tile = await residency.ensure(layer, key);
      } else {
        // Pickup is read-only. Restoring brush scratch here evicts destination
        // tiles for every large footprint, causing repeated GPU readback/reupload.
        // Reuse the bounded immutable cache, always at full document resolution.
        await residency.awaitSnapshots([snapshot?.pending]);

        const source = snapshot?.output ?? layer.tiles.get(key);
        // Only immutable nonresident snapshots may prove emptiness. Resident GPU
        // ink can already be newer than the last packed snapshot.
        if (!source || isEmptyPackedTile(source)) {
          return undefined;
        }

        const beforeInvalidate = options.batchPickupUploads === false ? () => flush() : flush;
        tile = displayCache.find(id, source, 1, beforeInvalidate);
        if (!tile) {
          // Only destruction of an encoded source requires submission; fresh uploads can stay in the batch.
          if (options.batchPickupUploads === false) {
            flush();
          }

          const pixels = (await residency.readTile(source))!;
          if (isEmptyPackedTile(pixels)) {
            return undefined;
          }

          tile = displayCache.get(id, pixels, 1, source, beforeInvalidate);
        }
      }

      if (minify) {
        const last = options.adaptivePickupMipmaps === false ? 8 : requiredMip;
        if (last > tile.mipLevelReady) {
          // Earlier dabs may still be encoded. Mipmap generation submits independently.
          flush();
          deps.ensureMipmaps(tile, last);
        }
      }

      return tile.texture;
    });
    return pickup.capture(region, layers, {
      allLayers,
      linearBlending: deps.linearBlending(),
      exact,
      linear,
      commands,
      maxDimension
    });
  }
}

/** Resident history-source tiles per stroke (4 MiB); larger brushes recycle the least recently used. */
const HISTORY_TILES = 16;
