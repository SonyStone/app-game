import { isEmptyPackedTile } from '../tilePixels';
import type { BrushSolverHost } from './brushSolver';
import type { createDisplayCache } from './displayCache';
import type { PaintBounds } from './paintBounds';
import type { RendererComparisons } from './rendererAssembly';
import type { StrokeClip } from './strokeClip';
import type { StrokeRaster } from './strokeRaster';
import type { StrokeData } from './strokeState';
import type { TileResidency } from './tileResidency';
import { tileId, type createMipmapEnsurer } from './tileTextures';

/**
 * Lends GPU brush solvers the renderer's tile services, keeping residency, the display cache, mip generation and the
 * blend space behind them. The solver registry adds `capture` for each factory.
 */
export function createBrushSolverHost(deps: {
  stroke: StrokeData;
  residency: TileResidency;
  displayCache: ReturnType<typeof createDisplayCache>;
  raster: StrokeRaster;
  ensureMipmaps: ReturnType<typeof createMipmapEnsurer>;
  paintBounds: PaintBounds | undefined;
  allowsTile: (key: string) => boolean;
  clip: StrokeClip;
  linearBlending: () => boolean;
  onPaintProgress: BrushSolverHost['onPaintProgress'];
  comparisons: RendererComparisons;
}): Omit<BrushSolverHost, 'capture'> {
  const { stroke, residency, displayCache, raster } = deps;
  const comparisons = Object.freeze({ ...deps.comparisons });

  return {
    paint: raster.paint,
    acquireTile: (layer, key, commands) => residency.ensure(layer, key, commands),
    acquireDepositTiles: (layer, destinations, commands, upcoming) => residency.ensureDeposit(layer, destinations, commands, upcoming),
    touch: raster.touch,
    changed: raster.changed,
    restoreClip: (encoder, tile, base, key, bounds) => deps.clip.restore(encoder, tile, base, key, bounds),
    residentTile: (layer, key) => residency.get(tileId(layer.id, key)),
    allowsTile: deps.allowsTile,
    directDepositCapacity() {
      if (!residency.sharedScratch || deps.paintBounds || deps.clip.active() || residency.residentLimit < 8) {
        return 0;
      }

      // Leave enough slots free that eviction cannot recycle a destination before copy-back is encoded.
      return Math.min(32, residency.residentLimit - residency.evictionSize + 1);
    },
    directComputeCapacity() {
      if (!residency.sharedScratch || deps.paintBounds || deps.clip.active()) {
        return 0;
      }

      if (residency.residentLimit < 8) {
        return 1;
      }

      return Math.min(32, residency.residentLimit - residency.evictionSize + 1);
    },
    readTile: residency.readTile,
    sourceTile,
    linearBlending: deps.linearBlending,
    onPaintProgress: deps.onPaintProgress,
    comparisons
  };

  type SourceTile = Parameters<BrushSolverHost['sourceTile']>;
  async function sourceTile(layer: SourceTile[0], key: SourceTile[1], minify: SourceTile[2], flush: SourceTile[3], requiredMip: SourceTile[4]) {
    const id = tileId(layer.id, key);
    const snapshot = stroke.tiles.get(id);
    if (!layer.tiles.has(key) && !snapshot) {
      return undefined;
    }

    let tile;
    const resident = residency.useResident(id);
    if (resident) {
      tile = resident;
    } else if (comparisons.displayCache === false) {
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

      // Only destruction of an encoded source requires submission; fresh uploads can stay in the batch.
      tile = displayCache.find(id, source, 1, flush);
      if (!tile) {
        const pixels = (await residency.readTile(source))!;
        if (isEmptyPackedTile(pixels)) {
          return undefined;
        }

        tile = displayCache.get(id, pixels, 1, source, flush);
      }
    }

    if (minify) {
      const last = comparisons.adaptivePickupMipmaps === false ? 8 : requiredMip;
      if (last > tile.mipLevelReady) {
        // Earlier dabs may still be encoded. Mipmap generation submits independently.
        flush();
        deps.ensureMipmaps(tile, last);
      }
    }

    return tile.texture;
  }
}
