import { createAbrStamps, type AbrRasterSettings, type AbrTile } from '@app-game/abr-paint/gpu/abrStamps';
import { expandToRasterGrid } from '@app-game/abr-paint/gpu/brushBatchSize';
import { createCanvasPickup, type PickupRegion } from '@app-game/abr-paint/gpu/canvasPickup';
import { commandBatch } from '@app-game/paint-gpu/commandBatch';
import { createAbrRetouch } from '@app-game/abr-paint/gpu/retouch';
import { createSmudgeDepositBatch, planSmudgeDeposits } from '@app-game/abr-paint/gpu/smudgeDepositBatch';
import { directStampBounds, stampBounds } from '@app-game/abr-paint/gpu/stampBounds';
import type { TgpuRoot } from 'typegpu';
import { dabIntersectsTile, dabTiles, TILE_SIZE, type Brush, type Dab } from '../../brush';
import type { Layer } from '../../document';
import { unpackTile } from '../../tilePixels';
import {
  openSolverPass,
  type BrushCommands,
  type BrushSolverHost,
  type BrushSolverStroke,
  type SolverTile
} from '../brushSolver';
import {
  historyTexture,
  replacePixels,
  STAMP_CAPACITY,
  tileCoordinates,
  type StrokeScratch
} from '../tileTextures';

/** ABR stamps, canvas pickup and retouch reservoirs share a device. The tile host owns damage and snapshots. */
export function createAbrBrushSolver(root: TgpuRoot, host: BrushSolverHost) {
  const { allowsTile, comparisons, onPaintProgress } = host;
  const device = root.device;
  let abrStamps: ReturnType<typeof createAbrStamps> | undefined;
  let smudgeDeposits: ReturnType<typeof createSmudgeDepositBatch> | undefined;
  let pickup: ReturnType<typeof createCanvasPickup<Layer>> | undefined;
  const historyTiles = new Map<string, ReturnType<typeof historyTexture>>();
  const spareHistoryTiles: ReturnType<typeof historyTexture>[] = [];
  const scratchTiles = new WeakMap<StrokeScratch, AbrTile>();
  let pickupWork = 1;
  let activeLayer: Layer | undefined;
  let activeSettings: AbrRasterSettings<Layer> | undefined;
  // Interactive renderers resolve the common pen paths once, before any document is touched.
  if (onPaintProgress) {
    abrStamps = createAbrStamps(root, comparisons.batchSampledMasks);
    abrStamps.warmSampledBrush();
  }

  const retouch = createAbrRetouch<Layer>(
    root,
    {
      capture: captureRegion,
      deposit: (marks, sampled, key, batch) => deposit!(marks, sampled, key, batch),
      tileKeys: (dab) => dabTiles(dab).filter(allowsTile),
      compute: {
        layer: () => activeLayer!,
        settings: () => activeSettings,
        primaryTip: () => abrStamps?.primaryTip(),
        ensurePattern: (commands, tx, ty) => abrStamps?.ensurePattern(commands, tx, ty),
        allowsTile,
        directComputeCapacity: () => host.directComputeCapacity(),
        readSourceTile: (layer, key, flush) => host.sourceTile(layer, key, false, flush, 0),
        acquireTiles: async (layer, tiles, commands, upcoming) => {
          const acquired =
            tiles.length === 1
              ? [await host.acquireTile(layer, tiles[0]!.key, commands)]
              : await host.acquireDepositTiles(layer, tiles, commands, upcoming);
          for (const { key } of tiles) {
            host.touch(layer, key);
          }

          return tiles.map(({ key }, i) => ({
            key,
            texture: acquired[i]!.texture,
            commit: (bounds) => host.changed(layer, key, acquired[i]!, commands, bounds)
          }));
        },
        directEnabled: () => comparisons.directSmudge !== false
      }
    },
    {
      batchSmudgePasses: comparisons.batchSmudgePasses,
      batchSmudgeDabs: comparisons.batchSmudgeDabs,
      onPaintProgress: onPaintProgress && (() => onPaintProgress(pickupWork))
    }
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

  function prepare(layer: Layer, brush: Brush, settings: AbrRasterSettings<Layer>): BrushSolverStroke {
    if (!settings) {
      throw new Error('The ABR solver requires decoded raster settings from its engine.');
    }

    const abr = (abrStamps ??= createAbrStamps(root, comparisons.batchSampledMasks));
    const preparedSettings: AbrRasterSettings<Layer> = { ...settings, alphaLock: layer.alphaLock };
    abr.prepare(preparedSettings);
    const transient =
      !!(settings.smudge || settings.filter || settings.mixer) && !(settings.values.useDualBrush && settings.dual);
    const coverage = abr.coveragePlan(transient);
    let segment: readonly Dab[] = [];
    let cursor = 0;
    let firstBatch = true;

    return {
      transient,
      start() {
        activeLayer = layer;
        activeSettings = preparedSettings;
        // Large smudge pickups span multiple tiles. Cap their weight to avoid redrawing after every dab.
        pickupWork = settings.smudge ? Math.min(1.75, Math.max(1, settings.size / TILE_SIZE)) : 1;
        retouch.begin(settings, brush.color, transient && comparisons.sharedScratch !== false);
        deposit = paintStamps;
      },
      tiles: dabTiles,
      bounds,
      draw: drawAccumulated,
      copyCoverage(scratch, source, commands) {
        tileFor(scratch).coverage.copyFrom(source && tileFor(source).coverage, commands);
      },
      coverageSources: (scratch) => coverage.sources(tileFor(scratch).coverage),
      restoreCoverage(scratch, pixels, commands) {
        tileFor(scratch).coverage.restore(pixels.length ? coverage.snapshot(pixels) : undefined, unpackTile, commands);
      },
      async paint(dabs: readonly Dab[]) {
        if (retouch.active) {
          segment = dabs;
          cursor = 0;
          try {
            return await retouch.paint(dabs);
          } finally {
            segment = [];
          }
        }

        if (!onPaintProgress) {
          return paintStamps(dabs);
        }

        // Coarse masks reduce raster work, but large tips still touch full-size document tiles.
        const large = settings.size >= TILE_SIZE / 2;
        const scale = abr.rasterScale();
        const rasterBatch = abr.paintBatchSize(dabs);
        const batchSize = progressBatchSize(dabs, rasterBatch, scale, large);
        // Four large full-resolution batches exhaust even a fully recovered frame budget.
        const workLimit = scale > 1 ? batchSize : large ? 16 : 1;

        let offset = 0;
        while (offset < dabs.length && dabs[offset]!.abr?.secondary) {
          offset++;
        }

        if (offset > 0) {
          // Leading secondary dabs only update hidden dual masks; batch them without emitting unchanged frames.
          for (let sec = 0; sec < offset; sec += STAMP_CAPACITY) {
            await paintStamps(dabs.slice(sec, Math.min(offset, sec + STAMP_CAPACITY)));
          }
        }

        while (offset < dabs.length) {
          // Leave room for cold view uploads on contact. Keep subsequent groups large for throughput.
          const count = firstBatch && large && scale >= 4 ? Math.min(16, batchSize) : batchSize;
          const batch = dabs.slice(offset, offset + count);
          firstBatch = false;
          offset += count;
          await paintStamps(batch);
          await onPaintProgress(Math.min(workLimit, batch.length));
        }
      },
      release(committed) {
        if (committed) {
          retouch.finish();
        } else {
          retouch.cancel();
        }

        activeLayer = undefined;
        activeSettings = undefined;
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
        comparisons.directSmudge !== false &&
        abr.canDrawDirect() &&
        dabs.length === 1 &&
        !dabs[0]!.abr?.secondary;
      const commands = batch ?? commandBatch(device);
      try {
        const capacity = direct && !settings.historySource && abr.canBatchDirect() ? host.directDepositCapacity() : 0;
        // A footprint narrower than one tile can intersect at most four destinations.
        if (direct && capacity && (dabs[0]!.radius + 1) * 2 >= TILE_SIZE) {
          const keys = onlyTile ? [onlyTile].filter(allowsTile) : dabTiles(dabs[0]!).filter(allowsTile);
          if (keys.length >= 8) {
            await batchDirect(dabs[0]!, sampled, keys, capacity, commands, batch);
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
          await host.paint(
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
              batch,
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
      capacity: number,
      commands: BrushCommands,
      batch?: BrushCommands
    ) {
      smudgeDeposits ??= createSmudgeDepositBatch(root, abr);
      // Retouch deposits in order but can skip the initial pickup and use other paths for smaller dabs.
      const index = segment.indexOf(dab, cursor);
      cursor = index + 1;
      const next = index >= 0 ? segment[cursor] : undefined;
      const upcoming = next && !next.abr?.secondary ? () => dabTiles(next) : undefined;

      for (const chunk of planSmudgeDeposits(dab, keys, capacity)) {
        const tiles = await host.acquireDepositTiles(layer, chunk.tiles, commands, upcoming);

        for (const { key } of chunk.tiles) {
          host.touch(layer, key);
        }

        smudgeDeposits.draw(
          commands,
          dab,
          sampled,
          chunk,
          tiles.map((tile) => root.unwrap(tile.texture))
        );
        chunk.tiles.forEach(({ key, bounds }, i) => host.changed(layer, key, tiles[i]!, batch, bounds));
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
      replacePixels(device, root.unwrap(texture), await host.readTile(source.tiles.get(key)), commands);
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
    pickup ??= createCanvasPickup<Layer>(root, host.sourceTile);
    return pickup.capture(region, layers, {
      allLayers,
      linearBlending: host.linearBlending(),
      exact,
      linear,
      commands,
      maxDimension
    });
  }
}

/** Bound large coarse groups by tile traffic. Dense fine tips can fill one stamp buffer
 * while staying within the rasterizer's one-megapixel budget, including antialiasing.
 */
function progressBatchSize(dabs: readonly Dab[], rasterBatch: number, scale: number, large: boolean) {
  if (large && scale >= 4) {
    return Math.min(64, rasterBatch);
  }

  // Only extend the sampled-mask count limit. Smaller batches can encode other solver constraints.
  if (
    !large &&
    rasterBatch === STAMP_CAPACITY / 2 &&
    dabs.length > rasterBatch &&
    dabs.every((dab) => dab.radius + 1 <= 16)
  ) {
    return STAMP_CAPACITY;
  }

  return rasterBatch;
}

/** Resident history-source tiles per stroke (4 MiB); larger brushes recycle the least recently used. */
const HISTORY_TILES = 16;
