import { TILE_SIZE } from '@app-game/paint-core/brush';
import type { Point } from '@app-game/paint-core/camera';
import { MAX_DOCUMENT_TILES } from '@app-game/paint-core/document';
import { tileCoordinates } from '@app-game/paint-core/tilePixels';
import { applyProjective, invertProjective, type Projective } from './projective';
import type { TransformBounds } from './transformEdit';
import { rasterSampler, union, workYield, type TransformRaster } from './transformRaster';
import { warpCells, warpTriangles, type Warp } from './warp';

/**
 * Projects only occupied source extents. Multiple contributing tiles share one destination pass so a sample
 * crossing a seam is blended exactly once. A folded warp preserves mesh order within each destination tile.
 */
export async function placeRaster(
  source: TransformRaster,
  transform: { matrix: Projective; warp?: Warp; interpolation: 'smooth' | 'pixels' },
  check?: () => void
) {
  const { bounds } = source;
  const targets = new Map<string, Target>();
  const pause = workYield(check);
  const smooth = transform.interpolation === 'smooth';
  const sample = rasterSampler(source, smooth);
  const projection = transform.warp
    ? warpPlacement(transform.warp, bounds, sample, pause)
    : projectivePlacement(transform.matrix, sample, pause);

  // The 4 × 4 bicubic footprint can reach into the neighboring tile.
  const pad = smooth ? 2 : 0;
  for (const area of source.areas) {
    const region = {
      left: Math.max(bounds.left, area.left - pad),
      right: Math.min(bounds.right, area.right + pad),
      top: Math.max(bounds.top, area.top - pad),
      bottom: Math.min(bounds.bottom, area.bottom + pad)
    };
    if (region.left < region.right && region.top < region.bottom) {
      await projection.project(region, include);
      await pause();
    }
  }

  return {
    targets,
    mapping: projection.mapping,
    async draw(key: string, result: Uint8Array) {
      const target = targets.get(key);
      if (!target) {
        return false;
      }

      const [tx, ty] = tileCoordinates(key);
      return projection.draw(result, tx * TILE_SIZE, ty * TILE_SIZE, target);
    }
  };

  function include(area: TransformBounds, triangle?: number) {
    const x0 = Math.floor(area.left / TILE_SIZE),
      x1 = Math.ceil(area.right / TILE_SIZE);
    const y0 = Math.floor(area.top / TILE_SIZE),
      y1 = Math.ceil(area.bottom / TILE_SIZE);
    if (
      !Number.isSafeInteger(area.left) ||
      !Number.isSafeInteger(area.right) ||
      !Number.isSafeInteger(area.top) ||
      !Number.isSafeInteger(area.bottom) ||
      (x1 - x0) * (y1 - y0) > MAX_DOCUMENT_TILES
    ) {
      throw new Error('The transform would cover too many tiles. Reduce its scale.');
    }

    for (let ty = y0; ty < y1; ty++) {
      for (let tx = x0; tx < x1; tx++) {
        const key = `${tx},${ty}`;
        let target = targets.get(key);
        if (!target) {
          if (targets.size >= MAX_DOCUMENT_TILES) {
            throw new Error('The transform would cover too many tiles. Reduce its scale.');
          }

          target = { area };
          targets.set(key, target);
        } else {
          target.area = union(target.area, area);
        }

        if (triangle !== undefined) {
          (target.triangles ??= new Set()).add(triangle);
        }
      }
    }
  }
}

type Target = { area: TransformBounds; triangles?: Set<number> };
type Include = (area: TransformBounds, triangle?: number) => void;
type Sample = ReturnType<typeof rasterSampler>;

/** Inverse mapping advances by one homogeneous coordinate step per destination pixel. */
function projectivePlacement(matrix: Projective, sample: Sample, pause: ReturnType<typeof workYield>) {
  const inverse = invertProjective(matrix);
  if (!inverse) {
    throw new Error('The transform is too thin to draw.');
  }

  const [ia, ib, ic, id, ie, iff, ig, ih, ii] = inverse;
  return {
    mapping: inverse,
    project(area: TransformBounds, include: Include) {
      const corners = [
        { x: area.left, y: area.top },
        { x: area.right, y: area.top },
        { x: area.left, y: area.bottom },
        { x: area.right, y: area.bottom }
      ];
      if (corners.some(({ x, y }) => matrix[6] * x + matrix[7] * y + matrix[8] <= 0)) {
        throw new Error('The transform crosses the horizon. Reduce its perspective.');
      }

      include(boundsOf(corners.map((corner) => applyProjective(matrix, corner))));
    },
    async draw(result: Uint8Array, tx: number, ty: number, { area }: Target) {
      let touched = false;
      const left = Math.max(tx, area.left);
      for (let y = Math.max(ty, area.top); y < Math.min(ty + TILE_SIZE, area.bottom); y++) {
        let su = ia * (left + 0.5) + ib * (y + 0.5) + ic;
        let sv = id * (left + 0.5) + ie * (y + 0.5) + iff;
        let sw = ig * (left + 0.5) + ih * (y + 0.5) + ii;
        for (let x = left; x < Math.min(tx + TILE_SIZE, area.right); x++, su += ia, sv += id, sw += ig) {
          if (sw > 0 && sample(result, (y - ty) * TILE_SIZE + x - tx, su / sw - 0.5, sv / sw - 0.5)) {
            touched = true;
          }
        }

        if (y % 32 === 0) {
          await pause();
        }
      }

      return touched;
    }
  };
}

/**
 * A warp uses a regular mesh in source space. Map only the occupied portion of each cell through each triangle's
 * affine map, since one cell alone can span thousands of otherwise transparent tiles. Rasterization below clips to
 * the triangle itself, with an exclusive shared edge so a translucent sample never gets applied twice.
 */
function warpPlacement(warp: Warp, bounds: TransformBounds, sample: Sample, pause: ReturnType<typeof workYield>) {
  const target = boundsOf(warp);
  const extent = Math.max(target.right - target.left, target.bottom - target.top, 1);
  const mesh = Math.min(192, Math.max(8 * warpCells(warp), Math.ceil(extent / 8)));
  const triangles = warpTriangles(warp, mesh);
  const width = bounds.right - bounds.left,
    height = bounds.bottom - bounds.top;
  return {
    mapping: { triangles, bounds },
    async project(area: TransformBounds, include: Include) {
      const u0 = ((area.left - bounds.left) / width) * mesh,
        u1 = ((area.right - bounds.left) / width) * mesh;
      const v0 = ((area.top - bounds.top) / height) * mesh,
        v1 = ((area.bottom - bounds.top) / height) * mesh;
      for (let row = Math.floor(v0); row < v1; row++) {
        for (let col = Math.floor(u0); col < u1; col++) {
          const left = Math.max(0, u0 - col),
            right = Math.min(1, u1 - col);
          const top = Math.max(0, v0 - row),
            bottom = Math.min(1, v1 - row);
          const offset = (row * mesh + col) * 24;
          if (left + top < 1) {
            include(cellBounds(triangles, offset, 4, 8, left, top, right, bottom), offset);
          }

          if (right + bottom > 1) {
            include(cellBounds(triangles, offset + 20, -8, -4, 1 - right, 1 - bottom, 1 - left, 1 - top), offset + 12);
          }
        }

        if (row % 8 === 0) {
          await pause();
        }
      }
    },
    async draw(result: Uint8Array, tx: number, ty: number, { area: region, triangles: offsets }: Target) {
      let touched = false;
      for (const offset of [...offsets!].sort((a, b) => a - b)) {
        const t = triangles.subarray(offset, offset + 12);
        const area = edge(t[0]!, t[1]!, t[4]!, t[5]!, t[8]!, t[9]!);
        if (Math.abs(area) < 1e-12) {
          continue;
        }

        // Order the vertices so that the triangle's signed area is positive; then all three edge values are positive
        // inside it.
        const [a, b, c] = area > 0 ? [0, 4, 8] : [0, 8, 4];
        const ax = t[a]!,
          ay = t[a + 1]!,
          bx = t[b]!,
          by = t[b + 1]!,
          cx = t[c]!,
          cy = t[c + 1]!;
        const x0 = Math.max(tx, region.left, Math.floor(Math.min(ax, bx, cx))),
          x1 = Math.min(tx + TILE_SIZE, region.right, Math.ceil(Math.max(ax, bx, cx)));
        const y0 = Math.max(ty, region.top, Math.floor(Math.min(ay, by, cy))),
          y1 = Math.min(ty + TILE_SIZE, region.bottom, Math.ceil(Math.max(ay, by, cy)));
        if (x0 >= x1 || y0 >= y1) {
          continue;
        }

        const total = Math.abs(area);
        for (let y = y0; y < y1; y++) {
          if (y % 32 === 0) {
            await pause();
          }

          for (let x = x0; x < x1; x++) {
            const px = x + 0.5,
              py = y + 0.5;
            const wa = edge(bx, by, cx, cy, px, py),
              wb = edge(cx, cy, ax, ay, px, py),
              wc = edge(ax, ay, bx, by, px, py);
            if (!inside(wa, cx - bx, cy - by) || !inside(wb, ax - cx, ay - cy) || !inside(wc, bx - ax, by - ay)) {
              continue;
            }

            const u = (wa * t[a + 2]! + wb * t[b + 2]! + wc * t[c + 2]!) / total;
            const v = (wa * t[a + 3]! + wb * t[b + 3]! + wc * t[c + 3]!) / total;
            if (
              sample(
                result,
                (y - ty) * TILE_SIZE + x - tx,
                bounds.left + u * width - 0.5,
                bounds.top + v * height - 0.5
              )
            ) {
              touched = true;
            }
          }
        }
      }

      return touched;
    }
  };
}

/** Twice the signed area of the triangle `a`, `b`, `p`; its sign tells the side of `a` → `b` that `p` is on. */
function edge(ax: number, ay: number, bx: number, by: number, px: number, py: number) {
  return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
}

/**
 * Whether a point with edge value `value` is inside that edge, running `dx`, `dy`. A point exactly on it counts for
 * one direction only, so of two triangles sharing the edge, which run it in opposite directions, exactly one draws it.
 */
function inside(value: number, dx: number, dy: number) {
  return value > 0 || (value === 0 && (dy > 0 || (dy === 0 && dx < 0)));
}

/** Bounds of a cell subrectangle measured along the two edges incident to a triangle's right angle. */
function cellBounds(
  t: Float64Array,
  base: number,
  dx: number,
  dy: number,
  left: number,
  top: number,
  right: number,
  bottom: number
) {
  const ax = t[base]!,
    ay = t[base + 1]!;
  const bx = t[base + dx]!,
    by = t[base + dx + 1]!;
  const cx = t[base + dy]!,
    cy = t[base + dy + 1]!;
  // Most cells are wholly occupied. Bound the triangle directly without projecting four corners.
  if (left === 0 && top === 0 && right === 1 && bottom === 1) {
    return {
      left: Math.floor(Math.min(ax, bx, cx)),
      right: Math.ceil(Math.max(ax, bx, cx)),
      top: Math.floor(Math.min(ay, by, cy)),
      bottom: Math.ceil(Math.max(ay, by, cy))
    };
  }

  const x0 = left * (bx - ax),
    x1 = right * (bx - ax);
  const y0 = left * (by - ay),
    y1 = right * (by - ay);
  const x2 = top * (cx - ax),
    x3 = bottom * (cx - ax);
  const y2 = top * (cy - ay),
    y3 = bottom * (cy - ay);
  return {
    left: Math.floor(ax + Math.min(x0, x1) + Math.min(x2, x3)),
    right: Math.ceil(ax + Math.max(x0, x1) + Math.max(x2, x3)),
    top: Math.floor(ay + Math.min(y0, y1) + Math.min(y2, y3)),
    bottom: Math.ceil(ay + Math.max(y0, y1) + Math.max(y2, y3))
  };
}

/** Whole document pixels around `points`. */
function boundsOf(points: readonly Point[]): TransformBounds {
  return {
    left: Math.floor(Math.min(...points.map(({ x }) => x))),
    top: Math.floor(Math.min(...points.map(({ y }) => y))),
    right: Math.ceil(Math.max(...points.map(({ x }) => x))),
    bottom: Math.ceil(Math.max(...points.map(({ y }) => y)))
  };
}
