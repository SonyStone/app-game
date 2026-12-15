import { expect, it } from 'vitest';
import { rasterizeSampledTip, sampledTipTransform, secondaryTipTransform } from './sampledTipRaster';
import { createTipPyramid } from './tipPyramid';
import { packAffineTip, type PackedAffineTip } from './tipRasterGpu';
import type { TipLevel } from './tipSampling';

/** CPU twin of `sampleAffineTipByte` using Float32 arithmetic to verify parity against `rasterizeSampledTip`. */
function evaluatePackedAffineTip(p: PackedAffineTip, levels: readonly TipLevel[], docX: number, docY: number): number {
  if (docX < p.left || docX >= p.right || docY < p.top || docY >= p.bottom) {
    return 0;
  }

  const ix = docX - p.originX;
  const iy = docY - p.originY;
  const packed = p.packedSampling >>> 0;
  const level = packed & 15;
  const weight = (packed >> 4) & 511;
  const bias = (packed >> 13) & 1;
  const flags = (packed >> 14) & 15;
  const isSecondary = (flags & 2) !== 0;
  const isAxis = (flags & 4) !== 0;

  let spanStart = 0;
  if (!isAxis) {
    const useL1 = iy >= p.lSplit;
    const lyL = Math.fround(useL1 ? iy - p.lSplit : iy);
    const xL = Math.fround(Math.fround(useL1 ? p.l1dx : p.l0dx) * lyL + Math.fround(useL1 ? p.l1x : p.l0x));

    const useR1 = iy >= p.rSplit;
    const lyR = Math.fround(useR1 ? iy - p.rSplit : iy);
    const xR = Math.fround(Math.fround(useR1 ? p.r1dx : p.r0dx) * lyR + Math.fround(useR1 ? p.r1x : p.r0x));

    const xA = Math.min(xL, xR);
    const xB = Math.max(xL, xR);
    spanStart = Math.max(0, Math.trunc(Math.max(-1000000, Math.min(1000000, Math.floor(xA)))));
    const spanEnd = Math.trunc(Math.max(-1000000, Math.min(1000000, Math.ceil(xB))));
    if (ix < spanStart || (isSecondary ? ix > spanEnd : ix >= spanEnd)) {
      return 0;
    }
  } else {
    spanStart = p.left - p.originX;
  }

  const startLx = Math.fround(spanStart);
  const ly = Math.fround(iy);
  const col = ix - spanStart;
  let px: number;
  let py: number;
  if (isAxis) {
    const startU = Math.fround(Math.fround(p.duDx) * startLx + Math.fround(p.u0));
    const startV = Math.fround(p.v0);
    px = (Math.floor(Math.fround(startU * 65536 + 0.5)) + col * Math.floor(Math.fround(Math.fround(p.duDx) * 65536 + 0.5))) | 0;
    py = (Math.floor(Math.fround(startV * 65536 + 0.5)) + iy * Math.floor(Math.fround(Math.fround(p.dvDy) * 65536 + 0.5))) | 0;
  } else {
    const startU = Math.fround(Math.fround(p.duDx) * startLx + Math.fround(Math.fround(p.duDy) * ly + Math.fround(p.u0)));
    const startV = Math.fround(Math.fround(p.dvDx) * startLx + Math.fround(Math.fround(p.dvDy) * ly + Math.fround(p.v0)));
    px = (Math.trunc(Math.fround(startU * 65536)) + col * Math.trunc(Math.fround(Math.fround(p.duDx) * 65536))) | 0;
    py = (Math.trunc(Math.fround(startV * 65536)) + col * Math.trunc(Math.fround(Math.fround(p.dvDx) * 65536))) | 0;
  }

  const pixelAt = (lv: number, x: number, y: number) => {
    const entry = levels[lv]!;
    if (x < 0 || y < 0 || x >= entry.width || y >= entry.height) {
      return 0;
    }

    return entry.data[y * entry.width + x]!;
  };

  const sampleLevel = (lv: number, x: number, y: number, b: number) => {
    const entry = levels[lv]!;
    const qx = x >> (lv + 16);
    const qy = y >> (lv + 16);
    if (qx < -1 || qy < -1 || qx >= entry.width || qy >= entry.height) {
      return 0;
    }

    const fx = ((x >> (lv + 8)) & 255) + b;
    const fy = ((y >> (lv + 8)) & 255) + b;
    const a = pixelAt(lv, qx, qy);
    const bPix = pixelAt(lv, qx + 1, qy);
    const c = pixelAt(lv, qx, qy + 1);
    const e = pixelAt(lv, qx + 1, qy + 1);
    const top = a + (((bPix - a) * fx) >> 8);
    const bottom = c + (((e - c) * fx) >> 8);
    return top + (((bottom - top) * fy) >> 8);
  };

  if ((flags & 1) !== 0) {
    return pixelAt(level, px >> 16, py >> 16);
  }

  let value = sampleLevel(level, px, py, bias);
  if (weight !== 0) {
    const fineRow = py >> (level + 16);
    if (!isSecondary && p.dvDx === 0 && (fineRow < -1 || fineRow >= levels[level]!.height)) {
      return 0;
    }

    value += ((sampleLevel(level + 1, px, py, 1) - value) * weight) >> 8;
  }

  return Math.max(0, value);
}

it('matches rasterizeSampledTip across upscaled, downscaled, rotated, and secondary tips', () => {
  const solid8 = createTipPyramid({ width: 8, height: 8, data: new Uint8Array(64).fill(255) });
  const soft32Pixels = Uint8Array.from({ length: 32 * 32 }, (_, i) => {
    const dx = (i % 32) - 15.5;
    const dy = Math.floor(i / 32) - 15.5;
    return Math.max(0, Math.min(255, Math.round(255 * (1 - Math.hypot(dx, dy) / 16))));
  });
  const soft32 = createTipPyramid({ width: 32, height: 32, data: soft32Pixels });

  for (const [levels, width, height, scales] of [
    [solid8, 8, 8, [0.5, 3, 10, 27.75, 62.5]],
    [soft32, 32, 32, [0.25, 1, 2.5]]
  ] as const) {
    for (const scale of scales) {
      let maxDiff = 0;
      let worst = '';
      for (let i = 0; i < 18; i++) {
        const angle = i * 19.7;
        const center = { x: 676.37 + i * 0.13, y: 201.42 + i * 0.17 };
        const sourceBounds = {
          left: center.x - width / 2,
          top: center.y - height / 2,
          right: center.x + width / 2,
          bottom: center.y + height / 2
        };
        const transform = sampledTipTransform(sourceBounds, center, scale, angle, 100);
        const w = transform.bounds.right - transform.bounds.left;
        const h = transform.bounds.bottom - transform.bounds.top;
        const stride = w + 4;
        const ref = new Uint8Array(stride * h);
        rasterizeSampledTip(levels, transform, ref, {
          offset: 0,
          stride,
          width: w,
          height: h,
          originX: transform.bounds.left,
          originY: transform.bounds.top
        });
        const packed = packAffineTip(transform, levels.length, false)!;
        expect(packed).toBeDefined();
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const rv = ref[y * stride + x]!;
            const sv = evaluatePackedAffineTip(packed, levels, transform.bounds.left + x, transform.bounds.top + y);
            const diff = Math.abs(rv - sv);
            if (diff > maxDiff) {
              maxDiff = diff;
              worst = `w=${width} scale=${scale} angle=${angle.toFixed(1)} (${x},${y}) ref=${rv} sim=${sv}`;
            }
          }
        }
      }

      expect(maxDiff, worst).toBeLessThanOrEqual(1);
    }
  }

  for (const scale of [0.5, 3, 6]) {
    let maxDiff = 0;
    let worst = '';
    for (let i = 0; i < 12; i++) {
      const angle = i * 29.3;
      const transform = secondaryTipTransform({ width: 8, height: 8 }, { x: 100.3, y: 80.7 }, scale, angle);
      const w = transform.bounds.right - transform.bounds.left;
      const h = transform.bounds.bottom - transform.bounds.top;
      const stride = w + 4;
      const ref = new Uint8Array(stride * h);
      rasterizeSampledTip(solid8, transform, ref, {
        offset: 0,
        stride,
        width: w,
        height: h,
        originX: transform.bounds.left,
        originY: transform.bounds.top,
        secondary: true
      });
      const packed = packAffineTip(transform, solid8.length, true)!;
      expect(packed).toBeDefined();
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const rv = ref[y * stride + x]!;
          const sv = evaluatePackedAffineTip(packed, solid8, transform.bounds.left + x, transform.bounds.top + y);
          const diff = Math.abs(rv - sv);
          if (diff > maxDiff) {
            maxDiff = diff;
            worst = `secondary scale=${scale} angle=${angle.toFixed(1)} (${x},${y}) ref=${rv} sim=${sv}`;
          }
        }
      }
    }

    expect(maxDiff, worst).toBeLessThanOrEqual(1);
  }
});
