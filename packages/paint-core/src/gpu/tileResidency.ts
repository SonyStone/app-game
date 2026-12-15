import { commandBatch } from '@app-game/paint-gpu/commandBatch';
import { commandSlots } from '@app-game/paint-gpu/commandSlots';
import type { TgpuRoot } from 'typegpu';
import { attempt, unwrapResult, type Result } from '../asyncResult';
import type { Layer } from '../document';
import { tileHasAlpha, type TileData } from '../tilePixels';
import { evictionVictims } from './evictionVictims';
import { planePixels } from './maskPlane';
import { createReadbackQueue } from './readbackQueue';
import type { StrokeData } from './strokeState';
import {
  createStrokeScratch,
  createTile,
  destroyStrokeScratch,
  destroyTile,
  MAX_RESIDENT_TILES,
  prepareStroke,
  replacePixels,
  scratchBytes,
  tileBytes,
  tileId,
  type PaintTile,
  type StrokeScratch
} from './tileTextures';

/**
 * Bounded set of full-resolution document tiles resident on the GPU for painting and exact display.
 *
 * `ensure` loads a tile (from the active stroke's snapshot or the committed layer), evicting least-recently-used
 * tiles in small groups when the budget is full. Evicting a tile the active stroke changed reads its pixels (and
 * the coverage needed to resume painting it) back into the stroke snapshot first. Committed CPU tiles stay
 * authoritative; everything here is a disposable cache. Calls must be serialized with painting and rendering.
 */
export function createTileResidency(
  root: TgpuRoot,
  sampler: ReturnType<TgpuRoot['createSampler']>,
  stroke: StrokeData,
  options: {
    /** Hard pixel-tile limit for constrained devices and eviction verification. */
    cacheTiles?: number;
    readTile?: (pixels: TileData) => Promise<Uint8Array>;
    onError?: (error: unknown) => void;
  }
) {
  const device = root.device;
  const cache = new Map<string, PaintTile>();
  const spareTiles: PaintTile[] = [];
  const samplingScratch: StrokeScratch[] = [];
  let sharedScratch = false;
  let residentLimit = Math.max(1, options.cacheTiles ?? MAX_RESIDENT_TILES);
  const scratchLimit = Math.min(32, residentLimit);
  const reserveSamplingScratch = commandSlots(scratchLimit);
  const evictionSize = Math.min(16, Math.max(1, Math.floor((options.cacheTiles ?? MAX_RESIDENT_TILES) / 8)));
  const readbackBatch = evictionSize * 4;
  const readbacks = createReadbackQueue(device, readbackBatch);
  let frame = 0;
  let disposed = false;
  // Test hooks: GPU checks wait on these instead of sleeping to prove a consumer is blocked on readback.
  let snapshotWaits = 0;
  let settledSnapshots = 0;

  return {
    useResident,
    /** Evicts least-recently-used tiles. Active mask readback occurs only when the cache is full.
     * `batch` is flushed before victims are recycled and receives transparent clears.
     * Members of an undrawn render batch in `pinned` are never evicted to make room.
     */
    async ensure(layer: Layer, key: string, batch?: ReturnType<typeof commandBatch>, pinned?: ReadonlySet<string>) {
      const id = tileId(layer.id, key);
      let tile = useResident(id);
      if (tile) {
        return tile;
      }

      if (cache.size >= residentLimit) {
        await evict(batch, pinned);
      }

      const active = stroke.tiles.get(id);
      await awaitSnapshots([active?.pending]);

      // Stroke output is uploaded as it was read back; committed tiles of a mask plane expand from coverage.
      const pixels = active?.output
        ? await readTile(active.output)
        : planePixels(layer, await readTile(layer.tiles.get(key)));
      tile = spareTiles.pop();
      if (tile) {
        replacePixels(device, root.unwrap(tile.texture), pixels, batch);
        tile.mipLevelReady = 0;
      } else {
        tile = createTile(root, pixels, sampler);
      }

      tile.strokeDirty = false;
      try {
        tile.used = ++frame;
        if (active && !sharedScratch) {
          const scratch = prepareStroke(root, tile);
          const solver = stroke.current!.solver;
          if (!solver.transient) {
            replacePixels(device, root.unwrap(scratch.base), planePixels(layer, await readTile(active.before)), batch);
            solver.restoreCoverage(scratch, active.coverage ?? [], batch);
          }
        }

        cache.set(id, tile);
        return tile;
      } catch (error) {
        // A failed source read must not orphan an allocated slot outside the bounded pool.
        // Paint's finally block still submits any queued clears before the next command can reuse it.
        spareTiles.push(tile);
        throw error;
      }
    },

    /** Reserve the entire deposit before loading its first tile. A transient stroke only needs one
     * output texture per victim, so several evictions can share one mapping of the existing staging buffer.
     */
    async ensureDeposit(
      layer: Layer,
      destinations: readonly { key: string }[],
      batch: ReturnType<typeof commandBatch>,
      upcoming?: () => readonly string[]
    ) {
      if (destinations.length > residentLimit) {
        throw new RangeError('A deposit cannot exceed the resident tile limit.');
      }

      // Most strokes fit without eviction. Only build the protected set under cache pressure.
      if (cache.size + destinations.length > residentLimit) {
        const pinned = new Set(destinations.map(({ key }) => tileId(layer.id, key)));
        let missing = 0;
        for (const id of pinned) {
          if (!cache.has(id)) {
            missing++;
          }
        }

        const reuse = upcoming && cache.size + missing > residentLimit
          ? new Set(upcoming().map((key) => tileId(layer.id, key)))
          : undefined;
        const limit = stroke.current?.solver.transient ? readbackBatch : evictionSize;
        while (cache.size + missing > residentLimit) {
          await evict(batch, pinned, Math.min(limit, cache.size + missing - residentLimit), reuse);
        }
      }

      const tiles = [];
      for (const { key } of destinations) {
        tiles.push(useResident(tileId(layer.id, key)) ?? await this.ensure(layer, key, batch));
      }

      return tiles;
    },

    /** Resident tile for `id`, without loading or touching its LRU position. */
    get: (id: string) => cache.get(id),
    has: (id: string) => cache.has(id),
    readTile,

    /** Whether sampling tools currently borrow shared scratch instead of per-tile scratch. */
    get sharedScratch() {
      return sharedScratch;
    },
    get residentLimit() {
      return residentLimit;
    },
    get evictionSize() {
      return evictionSize;
    },
    get scratchLimit() {
      return scratchLimit;
    },

    /** Borrows a shared sampling scratch slot that is free in `commands`' current submission. */
    samplingScratch(commands: ReturnType<typeof commandBatch>) {
      return (samplingScratch[reserveSamplingScratch(commands)] ??= createStrokeScratch(root));
    },

    /**
     * Switches between per-tile and shared sampling scratch at stroke begin. Keeps the previous texture budget:
     * each freed four-texture scratch set buys three mipmapped tiles.
     */
    configure(shared: boolean) {
      if (shared === sharedScratch) {
        return;
      }

      residentLimit = Math.max(
        1,
        options.cacheTiles ?? (shared ? MAX_RESIDENT_TILES * 4 - scratchLimit * 3 : MAX_RESIDENT_TILES)
      );
      for (const tile of spareTiles) {
        destroyTile(tile);
      }

      spareTiles.length = 0;
      if (shared) {
        for (const tile of cache.values()) {
          if (tile.scratch) {
            destroyStrokeScratch(tile.scratch);
          }

          tile.scratch = undefined;
        }
      } else {
        for (const scratch of samplingScratch) {
          destroyStrokeScratch(scratch);
        }

        samplingScratch.length = 0;
        const victims = [...cache].sort((a, b) => a[1].used - b[1].used);
        for (const [id, tile] of victims.slice(0, Math.max(0, cache.size - residentLimit))) {
          destroyTile(tile);
          cache.delete(id);
        }
      }

      sharedScratch = shared;
    },

    /**
     * Reads resident stroke tiles back for commit through the bounded eviction staging buffers, two batches in
     * flight. Alpha is checked on the raw mapped pixels; the returned arrays are already packed.
     */
    async readBack(ids: readonly string[]) {
      const outputs = new Map<string, { pixels: Uint8Array; alpha: boolean }>();
      const reads: { chunk: string[]; alpha: boolean[]; ready: Promise<Result<Uint8Array[]>> }[] = [];
      for (let offset = 0; offset < ids.length; offset += readbackBatch) {
        const chunk = ids.slice(offset, offset + readbackBatch);
        const alpha: boolean[] = [];
        const job = await readbacks.capture(
          chunk.map((id) => root.unwrap(cache.get(id)!.texture)),
          (raw, index) => (alpha[index] = tileHasAlpha(raw))
        );
        reads.push({ chunk, alpha, ready: job.ready });
      }

      // Keep map failures as Results while capture waits for capacity. Only readBack may reject.
      for (const { chunk, alpha, ready } of reads) {
        const pixels = unwrapResult(await ready);
        chunk.forEach((id, index) => outputs.set(id, { pixels: pixels[index]!, alpha: alpha[index]! }));
      }

      return outputs;
    },

    /** Destroys a discarded stroke's resident tile; its committed pixels reload on next use. */
    discard(id: string) {
      const tile = cache.get(id);
      if (tile) {
        destroyTile(tile);
      }

      cache.delete(id);
    },

    /** Returns a deleted layer's resident tiles to the spare pool. `owned` matches that layer's tile ids. */
    releaseWhere(owned: (id: string) => boolean) {
      for (const [id, tile] of cache) {
        if (owned(id)) {
          spareTiles.push(tile);
          cache.delete(id);
        }
      }
    },

    /** Invalidates pending eviction readbacks of a discarded stroke. */
    cancelReadbacks() {
      readbacks.clear();
    },

    /** Destroys every resident tile and sampling scratch; committed pixels reload on demand. */
    clear() {
      for (const tile of [...cache.values(), ...spareTiles]) {
        destroyTile(tile);
      }

      cache.clear();
      spareTiles.length = 0;
      for (const scratch of samplingScratch) {
        destroyStrokeScratch(scratch);
      }

      samplingScratch.length = 0;
      readbacks.clear();
    },

    awaitSnapshots,

    stats() {
      const readback = { ...readbacks.stats(), snapshotWaits, settledSnapshots };
      return {
        residentTiles: cache.size + spareTiles.length,
        samplingScratchTiles: samplingScratch.length,
        readback,
        bytes:
          readback.bytes +
          samplingScratch.reduce((sum, scratch) => sum + scratchBytes(scratch), 0) +
          [...cache.values(), ...spareTiles].reduce((sum, tile) => sum + tileBytes(tile), 0)
      };
    },

    destroy() {
      disposed = true;
      readbacks.destroy();
      for (const tile of [...cache.values(), ...spareTiles]) {
        destroyTile(tile);
      }

      for (const scratch of samplingScratch) {
        destroyStrokeScratch(scratch);
      }

      cache.clear();
      spareTiles.length = samplingScratch.length = 0;
    }
  };

  /** Refreshes LRU order without an async load on the per-dab pickup and deposit paths. */
  function useResident(id: string) {
    const tile = cache.get(id);
    if (tile) {
      tile.used = ++frame;
    }

    return tile;
  }

  /** Resolves a committed tile reference through storage; raw arrays and absent tiles pass through. */
  async function readTile(pixels: TileData | undefined) {
    if (pixels === undefined || pixels instanceof Uint8Array) {
      return pixels;
    }

    if (!options.readTile) {
      throw new Error('Missing tile storage reader.');
    }

    return options.readTile(pixels);
  }

  /** Retires one LRU group, starting a readback of any victim the active stroke changed. */
  async function evict(
    batch: ReturnType<typeof commandBatch> | undefined,
    pinned: ReadonlySet<string> | undefined,
    count = evictionSize,
    reuse?: ReadonlySet<string>
  ) {
    // Amortize readback synchronization over a small LRU batch as the stroke grows.
    const victims = evictionVictims(cache, count, pinned, reuse);
    // A tile loaded only for pickup still matches its saved snapshot. Reading it
    // back again makes large smudge footprints thrash the CPU/GPU boundary.
    const active = victims.filter(([id, tile]) => stroke.tiles.has(id) && tile.strokeDirty);
    if (active.length && stroke.current?.solver.flushTile) {
      const flushCommands = batch ?? commandBatch(device);
      for (const [id, tile] of active) {
        const key = id.slice(stroke.current.layer.id.length + 1);
        stroke.current.solver.flushTile(tile, key, flushCommands);
      }

      if (!batch) {
        flushCommands.flush();
      }
    }

    // Submit every command referencing victims before readback or recycling their resources.
    batch?.flush();
    if (active.length) {
      const solver = stroke.current!.solver;
      const snapshots = active.map(([id]) => ({ id, snapshot: stroke.tiles.get(id)! }));
      const sources = active.map(([, tile]) => [
        root.unwrap(tile.texture),
        ...(solver.transient ? [] : solver.coverageSources(tile.scratch!))
      ]);
      const channels = sources[0]!.length;
      const job = await readbacks.capture(sources.flat());
      const pending = attempt(async () => {
        const result = await job.ready;
        settledSnapshots++;
        // Cancellation removes the snapshot; late outcomes belong to that discarded stroke.
        if (disposed || !snapshots.some(({ id, snapshot }) => stroke.tiles.get(id) === snapshot)) {
          return;
        }

        if (!result.ok) {
          options.onError?.(result.error);
          throw result.error;
        }

        const pixels = result.value;
        snapshots.forEach(({ id, snapshot }, index) => {
          if (stroke.tiles.get(id) !== snapshot || snapshot.pending !== pending) {
            return;
          }

          const at = index * channels;
          snapshot.output = pixels[at]!;
          snapshot.coverage = pixels.slice(at + 1, at + channels);
          snapshot.pending = undefined;
        });
      });
      // Failed results stay attached until finish/revisit explicitly observes them.
      for (const { snapshot } of snapshots) {
        snapshot.pending = pending;
      }
    }

    for (const [id, tile] of victims) {
      spareTiles.push(tile);
      cache.delete(id);
    }
  }

  /**
   * Waits for evicted tiles' pending readbacks and throws the first failure. Every consumer that must not read a tile
   * before its snapshot lands (revisit, pickup, display, finish) waits here; calls that actually wait are counted in
   * `stats().readback.snapshotWaits`.
   */
  async function awaitSnapshots(pending: readonly (Promise<Result<void>> | undefined)[]) {
    const waiting = pending.filter((snapshot) => snapshot !== undefined);

    if (waiting.length) {
      snapshotWaits++;
    }

    for (const result of await Promise.all(waiting)) {
      unwrapResult(result);
    }
  }
}

/** The renderer's tile cache. */
export type TileResidency = ReturnType<typeof createTileResidency>;
