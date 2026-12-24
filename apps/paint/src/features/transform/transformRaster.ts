import { TILE_SIZE } from '@app-game/paint-core/brush';
import { TILE_BYTES, tileCoordinates, unpackTile } from '@app-game/paint-core/tilePixels';
import type { TransformBounds } from './transformEdit';

/** Premultiplied color or single-channel coverage, with tight per-tile extents for sparse projection. */
export type TransformRaster = {
  tiles: Map<string, Uint8Array>;
  areas: TransformBounds[];
  bounds: TransformBounds;
  channels: 1 | 4;
};

/** Ignores transparent tiles and measures each loaded tile once. */
export async function transformRaster(
  tiles: Map<string, Uint8Array>,
  channels: 1 | 4,
  check?: () => void
): Promise<TransformRaster | undefined> {
  const areas: TransformBounds[] = [];
  const pause = workYield(check);
  let bounds: TransformBounds | undefined;
  for (const [key, stored] of tiles) {
    const tile = channels === 4 ? unpackTile(stored) : stored;
    const [tx, ty] = tileCoordinates(key);
    let left = TILE_SIZE,
      top = TILE_SIZE,
      right = 0,
      bottom = 0;
    for (let y = 0; y < TILE_SIZE; y++) {
      const row = y * TILE_SIZE * channels + channels - 1;
      let x = 0;
      while (x < TILE_SIZE && !tile[row + x * channels]) {
        x++;
      }

      if (x === TILE_SIZE) {
        continue;
      }

      left = Math.min(left, x);
      top = Math.min(top, y);
      bottom = y + 1;
      x = TILE_SIZE - 1;
      while (!tile[row + x * channels]) {
        x--;
      }

      right = Math.max(right, x + 1);
    }

    if (left < right) {
      const area = {
        left: tx * TILE_SIZE + left,
        right: tx * TILE_SIZE + right,
        top: ty * TILE_SIZE + top,
        bottom: ty * TILE_SIZE + bottom
      };
      areas.push(area);
      bounds = bounds ? union(bounds, area) : area;
    } else {
      tiles.delete(key);
    }

    await pause();
  }

  return bounds && { tiles, areas, bounds, channels };
}

/** Yields between batches in the worker or on the main thread, without a timer per tile. */
export function workYield(check?: () => void) {
  let deadline = performance.now() + 8;
  return async () => {
    if (performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      check?.();
      deadline = performance.now() + 8;
    }
  };
}

/** The smallest rectangle enclosing both extents. */
export function union(a: TransformBounds, b: TransformBounds): TransformBounds {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom)
  };
}

/**
 * Samples document pixels and blends them over a destination tile. The last tile stays hot as the sampler
 * advances along a row. Bicubic taps crossing its edge resolve against neighbors, including at negative origins.
 */
export function rasterSampler({ tiles, channels, bounds }: TransformRaster, smooth: boolean) {
  const decode = tileDecoder();
  let left = Infinity,
    top = Infinity;
  let tile: Uint8Array | undefined;
  const sample = new Float64Array(channels);
  const wx = new Float64Array(4);
  const wy = new Float64Array(4);

  return (result: Uint8Array, pixel: number, x: number, y: number) => {
    if (x < bounds.left - 2 || x > bounds.right + 1 || y < bounds.top - 2 || y > bounds.bottom + 1) {
      return false;
    }

    if (smooth) {
      const x0 = Math.floor(x),
        y0 = Math.floor(y);
      catmullRom(wx, x - x0);
      catmullRom(wy, y - y0);
      // Most 4×4 footprints lie wholly inside a single RGBA tile. Resolve it once, then traverse bytes linearly.
      if (channels === 4) {
        resolve(x0, y0);
        const u = x0 - left,
          v = y0 - top;
        if (u >= 1 && u < TILE_SIZE - 2 && v >= 1 && v < TILE_SIZE - 2) {
          return tile !== undefined && bicubicColor(tile, ((v - 1) * TILE_SIZE + u - 1) * 4, wx, wy, result, pixel * 4);
        }
      }

      sample.fill(0);
      for (let dy = 0; dy < 4; dy++) {
        if (wy[dy] === 0) {
          continue;
        }

        for (let dx = 0; dx < 4; dx++) {
          add(x0 + dx - 1, y0 + dy - 1, wx[dx]! * wy[dy]!);
        }
      }
    } else {
      sample.fill(0);
      add(Math.round(x), Math.round(y), 1);
    }

    // Clamp Catmull-Rom overshoot to the premultiplied range to avoid halos.
    const alpha = Math.min(255, sample[channels - 1]!);
    if (alpha < 0.5) {
      return false;
    }

    const keep = 1 - alpha / 255;
    const index = pixel * channels;
    for (let c = 0; c < channels; c++) {
      result[index + c] = Math.round(Math.min(alpha, Math.max(0, sample[c]!)) + result[index + c]! * keep);
    }

    return true;
  };

  function add(x: number, y: number, weight: number) {
    if (!weight || x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) {
      return;
    }

    resolve(x, y);
    if (tile) {
      const index = ((y - top) * TILE_SIZE + x - left) * channels;
      for (let c = 0; c < channels; c++) {
        sample[c]! += tile[index + c]! * weight;
      }
    }
  }

  function resolve(x: number, y: number) {
    if (x < left || x >= left + TILE_SIZE || y < top || y >= top + TILE_SIZE) {
      const tx = Math.floor(x / TILE_SIZE),
        ty = Math.floor(y / TILE_SIZE);
      left = tx * TILE_SIZE;
      top = ty * TILE_SIZE;
      const stored = tiles.get(`${tx},${ty}`);
      tile = stored && channels === 4 ? decode(stored) : stored;
    }
  }
}

/** Accumulate four color channels together, clamping overshoot before premultiplied source-over. */
function bicubicColor(
  tile: Uint8Array,
  start: number,
  wx: Float64Array,
  wy: Float64Array,
  result: Uint8Array,
  index: number
) {
  let red = 0,
    green = 0,
    blue = 0,
    alpha = 0;
  for (let y = 0; y < 4; y++) {
    let position = start + y * TILE_SIZE * 4;
    const row = wy[y]!;
    for (let x = 0; x < 4; x++, position += 4) {
      const weight = wx[x]! * row;
      red += tile[position]! * weight;
      green += tile[position + 1]! * weight;
      blue += tile[position + 2]! * weight;
      alpha += tile[position + 3]! * weight;
    }
  }

  if (alpha < 0.5) {
    return false;
  }

  alpha = Math.min(255, alpha);
  const keep = 1 - alpha / 255;
  result[index] = Math.round(Math.min(alpha, Math.max(0, red)) + keep * result[index]!);
  result[index + 1] = Math.round(Math.min(alpha, Math.max(0, green)) + keep * result[index + 1]!);
  result[index + 2] = Math.round(Math.min(alpha, Math.max(0, blue)) + keep * result[index + 2]!);
  result[index + 3] = Math.round(alpha + keep * result[index + 3]!);
  return true;
}

/** Catmull-Rom weights of the four pixels around a position `t` from 0 to 1 past the second one. */
function catmullRom(weights: Float64Array, t: number) {
  const t2 = t * t,
    t3 = t2 * t;
  weights[0] = (-t3 + 2 * t2 - t) / 2;
  weights[1] = (3 * t3 - 5 * t2 + 2) / 2;
  weights[2] = (-3 * t3 + 4 * t2 + t) / 2;
  weights[3] = (t3 - t2) / 2;
}

/** Reuse decoded neighbors across tile seams without retaining an entire expanded layer. */
export function tileDecoder() {
  const cache = new Map<Uint8Array, Uint8Array>();
  return (data: Uint8Array) => {
    if (data.byteLength === TILE_BYTES) {
      return data;
    }

    let tile = cache.get(data);
    if (!tile) {
      tile = unpackTile(data);
      // A bicubic tap can straddle four tiles. Leave room for the next two rows as a rotated footprint advances.
      if (cache.size >= 16) {
        cache.delete(cache.keys().next().value!);
      }
      cache.set(data, tile);
    }

    return tile;
  };
}
