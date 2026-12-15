import type { TipLevel } from './tipSampling';

/** Builds the byte pyramid used by the format's sampled-tip affine sampler.
 * The source is a tightly packed byte image with positive dimensions < 32768.
 * Levels own their storage. Destination storage starts at zero, including cells
 * that the format's builder leaves untouched. The filtering rules preserve that padding.
 */
export function createTipPyramid(source: TipLevel): TipLevel[] {
  const initial = source.data instanceof Uint8Array ? source.data.slice() : Uint8Array.from(source.data);
  const levels: TipLevel[] = [{ ...source, data: initial }];
  let extent = Math.max(source.width, source.height) * 65536;
  for (let index = 1; index < 16 && extent > 16384; index++) {
    const previous = levels[index - 1]!;
    const width = (previous.width >> 1) + 1;
    const height = (previous.height >> 1) + 1;
    const rows = new Uint8Array(width * previous.height);
    for (let y = 0; y < previous.height; y++) {
      reduceHorizontal(previous.data, y * previous.width, previous.width, rows, y * width);
    }

    const data = new Uint8Array(width * height);
    // The vertical dispatcher processes ceil(previous.width / 2) columns.
    // For even widths the last interior column remains at its initial value.
    const columns = Math.ceil(previous.width / 2);
    for (let x = 0; x < columns; x++) {
      reduceVertical(rows, x, width, previous.height, data, x, width);
    }

    levels.push({ width, height, data });
    if (extent <= 32769) {
      break;
    }

    extent >>>= 1;
  }

  return levels;
}

/** Clamps a 5-tap separable kernel sum to an 8-bit mask byte with half-step rounding. */
function clampTap(sum: number): number {
  const value = (sum + 16) >> 5;
  return value <= 0 ? 0 : value >= 255 ? 255 : value;
}

/** Horizontal unit-stride reduction with branchless interior loop. */
function reduceHorizontal(
  source: ArrayLike<number>,
  offset: number,
  length: number,
  destination: Uint8Array,
  targetOffset: number
): void {
  const last = length >> 1;
  const interiorStart = 2;
  const interiorEnd = (length - 4) >> 1;

  const headEnd = Math.min(last, interiorStart - 1);
  for (let i = 0; i <= headEnd; i++) {
    const center = i * 2;
    const c0 = center < length ? source[offset + center]! : 0;
    const cm1 = center - 1 >= 0 && center - 1 < length ? source[offset + center - 1]! : 0;
    const cp1 = center + 1 < length ? source[offset + center + 1]! : 0;
    const cm3 = center - 3 >= 0 && center - 3 < length ? source[offset + center - 3]! : 0;
    const cp3 = center + 3 < length ? source[offset + center + 3]! : 0;
    destination[targetOffset + i] = clampTap(16 * c0 + 9 * (cm1 + cp1) - cm3 - cp3);
  }

  for (let i = interiorStart; i <= interiorEnd; i++) {
    const p = offset + i * 2;
    const sum = 16 * source[p]! + 9 * (source[p - 1]! + source[p + 1]!) - source[p - 3]! - source[p + 3]!;
    destination[targetOffset + i] = clampTap(sum);
  }

  const tailStart = Math.max(headEnd + 1, interiorEnd + 1);
  for (let i = tailStart; i <= last; i++) {
    const center = i * 2;
    const c0 = center < length ? source[offset + center]! : 0;
    const cm1 = center - 1 >= 0 && center - 1 < length ? source[offset + center - 1]! : 0;
    const cp1 = center + 1 < length ? source[offset + center + 1]! : 0;
    const cm3 = center - 3 >= 0 && center - 3 < length ? source[offset + center - 3]! : 0;
    const cp3 = center + 3 < length ? source[offset + center + 3]! : 0;
    destination[targetOffset + i] = clampTap(16 * c0 + 9 * (cm1 + cp1) - cm3 - cp3);
  }
}

/** Strided vertical reduction with branchless interior loop. */
function reduceVertical(
  source: Uint8Array,
  offset: number,
  stride: number,
  length: number,
  destination: Uint8Array,
  targetOffset: number,
  targetStride: number
): void {
  const last = length >> 1;
  const interiorStart = 2;
  const interiorEnd = (length - 4) >> 1;
  const stride2 = stride * 2;
  const stride3 = stride * 3;

  const headEnd = Math.min(last, interiorStart - 1);
  for (let i = 0; i <= headEnd; i++) {
    const center = i * 2;
    const c0 = center < length ? source[offset + center * stride]! : 0;
    const cm1 = center - 1 >= 0 && center - 1 < length ? source[offset + (center - 1) * stride]! : 0;
    const cp1 = center + 1 < length ? source[offset + (center + 1) * stride]! : 0;
    const cm3 = center - 3 >= 0 && center - 3 < length ? source[offset + (center - 3) * stride]! : 0;
    const cp3 = center + 3 < length ? source[offset + (center + 3) * stride]! : 0;
    destination[targetOffset + i * targetStride] = clampTap(16 * c0 + 9 * (cm1 + cp1) - cm3 - cp3);
  }

  let p = offset + interiorStart * stride2;
  let dst = targetOffset + interiorStart * targetStride;
  for (let i = interiorStart; i <= interiorEnd; i++) {
    const sum = 16 * source[p]! + 9 * (source[p - stride]! + source[p + stride]!) - source[p - stride3]! - source[p + stride3]!;
    destination[dst] = clampTap(sum);
    p += stride2;
    dst += targetStride;
  }

  const tailStart = Math.max(headEnd + 1, interiorEnd + 1);
  for (let i = tailStart; i <= last; i++) {
    const center = i * 2;
    const c0 = center < length ? source[offset + center * stride]! : 0;
    const cm1 = center - 1 >= 0 && center - 1 < length ? source[offset + (center - 1) * stride]! : 0;
    const cp1 = center + 1 < length ? source[offset + (center + 1) * stride]! : 0;
    const cm3 = center - 3 >= 0 && center - 3 < length ? source[offset + (center - 3) * stride]! : 0;
    const cp3 = center + 3 < length ? source[offset + (center + 3) * stride]! : 0;
    destination[targetOffset + i * targetStride] = clampTap(16 * c0 + 9 * (cm1 + cp1) - cm3 - cp3);
  }
}
