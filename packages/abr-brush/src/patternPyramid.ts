import type { TipLevel } from './tipSampling';

/** Builds the format's four 8-bit brush-pattern levels, each owning its pixels.
 * The source must contain tightly packed bytes and positive integer dimensions.
 * Even dimensions halve; odd dimensions remain unchanged. The reduction wraps
 * the source and averages 2×2 pixels with one final integer rounding operation.
 * This is distinct from sampled-tip mip generation.
 */
export function createPatternPyramid(source: TipLevel): TipLevel[] {
  const initial = source.data instanceof Uint8Array ? source.data.slice() : Uint8Array.from(source.data);
  const levels: TipLevel[] = [{ ...source, data: initial }];
  for (let index = 1; index < 4; index++) {
    levels.push(reducePattern(levels[index - 1]!));
  }

  return levels;
}

/** Odd dimensions preserve the period by filtering a repeated source extent. */
function reducePattern(source: TipLevel): TipLevel {
  const sw = source.width;
  const sh = source.height;
  const evenW = (sw & 1) === 0;
  const evenH = (sh & 1) === 0;
  const width = evenW ? sw >> 1 : sw;
  const height = evenH ? sh >> 1 : sh;
  const data = new Uint8Array(width * height);
  const src = source.data;
  if (evenW && evenH) {
    for (let y = 0; y < height; y++) {
      const row = (y << 1) * sw;
      const nextRow = row + sw;
      const dstRow = y * width;
      for (let x = 0; x < width; x++) {
        const sx = x << 1;
        data[dstRow + x] = (src[row + sx]! + src[row + sx + 1]! + src[nextRow + sx]! + src[nextRow + sx + 1]! + 2) >> 2;
      }
    }

    return { width, height, data };
  }

  for (let y = 0; y < height; y++) {
    const row = ((2 * y) % sh) * sw;
    const nextRow = ((2 * y + 1) % sh) * sw;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const sx = (2 * x) % sw;
      const nextX = sx + 1 === sw ? 0 : sx + 1;
      data[dstRow + x] = (src[row + sx]! + src[row + nextX]! + src[nextRow + sx]! + src[nextRow + nextX]! + 2) >> 2;
    }
  }

  return { width, height, data };
}
