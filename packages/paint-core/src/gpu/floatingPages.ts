import { TILE_SIZE } from '../brush';
import { createPageWork } from '../pageWork';
import { TILE_BYTES, unpackTile } from '../tilePixels';
import { createVirtualPages, MAX_LEVEL, viewLod, type VirtualPage } from '../virtualPages';
import type { FloatingPixels } from './floatingPixels';

/** A clip in document space, including any rotation or mirroring of the view. */
export type FloatingView = { minX: number; minY: number; maxX: number; maxY: number };

/** Immutable source pages shared by the cut and draw passes. A move only loads newly visible pages. */
export function createFloatingPages(source: FloatingPixels, limit: number) {
  const tiles = source.tiles ?? splitPixels(source.bounds, source.pixels);
  const capacity = Math.min(Math.max(2, tiles.size * 2), limit);
  const work = createPageWork({ operations: 1024 });
  const { layerId, bounds } = source;
  const extent = Math.max(bounds.right - bounds.left, bounds.bottom - bounds.top);
  // Include normal zoom-out levels even when the entire mark fits inside a single source tile.
  const rootLevel = Math.max(MAX_LEVEL, Math.ceil(Math.log2(extent / TILE_SIZE)));
  const pages = createVirtualPages(async (data) => unpackTile(data), undefined, undefined, work, rootLevel);
  pages.sync([{ id: layerId, tiles }]);

  type Node = VirtualPage & { children?: Node[] };
  const roots: Node[] = [];
  const span = TILE_SIZE * 2 ** rootLevel;
  for (let y = Math.floor(bounds.top / span); y < Math.ceil(bounds.bottom / span); y++) {
    for (let x = Math.floor(bounds.left / span); x < Math.ceil(bounds.right / span); x++) {
      const page = { layerId, level: rootLevel, x, y };
      if (pages.pageVersion(page) !== undefined) {
        roots.push(page);
      }
    }
  }

  const slots = new Map<VirtualPage, number>();
  const free = Array.from({ length: capacity }, (_, i) => i);

  return {
    capacity,
    /** Reserve both passes together so a draw upload never replaces a cut that has yet to run. */
    async prepare(
      floating: FloatingPixels,
      view: FloatingView,
      resolution: number,
      upload: (slot: number, pixels: Uint8Array<ArrayBuffer>) => void
    ) {
      const { matrix, warp, bounds } = floating;
      const cut = visible(viewLod(resolution, 1), view, identity);
      const placement = warp ? warpEnvelope(warp, bounds, view) : { view, matrix };
      const [a, b, , d, e, , g, h] = placement.matrix;
      const scale = g || h ? 1 : Math.max(Math.hypot(a, d), Math.hypot(b, e));
      const lod = floating.interpolation === 'pixels' ? 0 : viewLod(resolution, scale);
      const draw = visible(lod, placement.view, placement.matrix);
      const needed = new Set([...cut, ...draw]);
      const missing = [...needed].filter((page) => !slots.has(page));
      if (missing.length) {
        for (const [page, slot] of slots) {
          if (free.length >= missing.length) {
            break;
          }

          if (!needed.has(page)) {
            slots.delete(page);
            free.push(slot);
          }
        }

        await work.blocking(async () => {
          for (const page of missing) {
            const pixels = await pages.bordered(page);
            const slot = free.pop()!;
            upload(slot, pixels);
            slots.set(page, slot);
          }
        });
      }

      return { cut, draw, slots };
    },
    destroy() {
      pages.clear();
      work.dispose();
    }
  };

  /** Descend occupied branches until the next level would exceed this pass's share of the atlas. */
  function visible(lod: number, view: FloatingView, matrix: FloatingPixels['matrix']) {
    let current = roots.filter((page) => intersects(page, span, bounds, matrix, view));
    while (current.length && current[0]!.level > lod) {
      const next: Node[] = [];
      const childSpan = TILE_SIZE * 2 ** (current[0]!.level - 1);
      for (const page of current) {
        for (const child of (page.children ??= children(page))) {
          if (intersects(child, childSpan, bounds, matrix, view)) {
            next.push(child);
            if (next.length > capacity / 2) {
              return current;
            }
          }
        }
      }

      current = next;
    }
    return current;
  }

  /** Stable page objects also serve as atlas cache keys for the lifetime of this immutable source. */
  function children({ level, x, y }: VirtualPage) {
    const result: Node[] = [];
    for (let i = 0; i < 4; i++) {
      const child = { layerId, level: level - 1, x: x * 2 + (i % 2), y: y * 2 + Math.floor(i / 2) };
      if (pages.pageVersion(child) !== undefined) {
        result.push(child);
      }
    }
    return result;
  }
}

/** A projective rectangle with positive homogeneous weights has its extrema at its corners. */
function intersects(
  page: VirtualPage,
  span: number,
  bounds: FloatingPixels['bounds'],
  matrix: FloatingPixels['matrix'],
  view: FloatingView
) {
  const left = Math.max(page.x * span, bounds.left);
  const top = Math.max(page.y * span, bounds.top);
  const right = Math.min((page.x + 1) * span, bounds.right);
  const bottom = Math.min((page.y + 1) * span, bounds.bottom);
  const [a, b, c, d, e, f, g, h, i] = matrix;
  let outside = 15;
  for (let k = 0; k < 4; k++) {
    const x = k & 1 ? right : left;
    const y = k & 2 ? bottom : top;
    const w = g * x + h * y + i;
    const px = (a * x + b * y + c) / w;
    const py = (d * x + e * y + f) / w;
    outside &= (px < view.minX ? 1 : px > view.maxX ? 2 : 0) | (py < view.minY ? 4 : py > view.maxY ? 8 : 0);
    if (!outside) {
      return true;
    }
  }
  return false;
}

/**
 * A Bézier patch reproduces affine maps exactly. Relative to the affine map through three corners, its displacement
 * is a convex combination of control-point displacements. Expand the clip by their extrema to include curved edges.
 */
function warpEnvelope(warp: readonly number[], bounds: FloatingPixels['bounds'], view: FloatingView) {
  const side = Math.sqrt(warp.length / 2);
  const across = (side - 1) * 2;
  const down = across * side;
  const axis = (k: number) => {
    const start = warp[k]!;
    const dx = warp[across + k]! - start;
    const dy = warp[down + k]! - start;
    let min = 0,
      max = 0;
    for (let j = 0; j < side * side; j++) {
      const delta = warp[j * 2 + k]! - start - (dx * (j % side) + dy * Math.floor(j / side)) / (side - 1);
      min = Math.min(min, delta);
      max = Math.max(max, delta);
    }
    const a = dx / (bounds.right - bounds.left);
    const b = dy / (bounds.bottom - bounds.top);
    return { row: [a, b, start - a * bounds.left - b * bounds.top] as const, min, max };
  };
  const x = axis(0);
  const y = axis(1);
  return {
    matrix: [...x.row, ...y.row, 0, 0, 1] as const,
    view: { minX: view.minX - x.max, maxX: view.maxX - x.min, minY: view.minY - y.max, maxY: view.maxY - y.min }
  };
}

/** Keep the contiguous RGBA input supported by document edits, including unaligned and negative origins. */
function splitPixels(bounds: FloatingPixels['bounds'], pixels: Uint8Array) {
  const tiles = new Map<string, Uint8Array>();
  const width = bounds.right - bounds.left;
  for (let y = bounds.top; y < bounds.bottom; y++) {
    const ty = Math.floor(y / TILE_SIZE);
    for (let x = bounds.left; x < bounds.right; ) {
      const tx = Math.floor(x / TILE_SIZE);
      const key = `${tx},${ty}`;
      let tile = tiles.get(key);
      if (!tile) {
        tile = new Uint8Array(TILE_BYTES);
        tiles.set(key, tile);
      }
      const end = Math.min(bounds.right, (tx + 1) * TILE_SIZE);
      const from = ((y - bounds.top) * width + x - bounds.left) * 4;
      tile.set(
        pixels.subarray(from, from + (end - x) * 4),
        ((y - ty * TILE_SIZE) * TILE_SIZE + x - tx * TILE_SIZE) * 4
      );
      x = end;
    }
  }
  return tiles;
}

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;
