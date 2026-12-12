import { describe, expect, it } from 'vitest';
import { defaultCamera, worldToScreen } from '../camera';
import { dirtyRegion } from './dirtyRegion';

describe('dirty framebuffer regions', () => {
  it('clips to the framebuffer and omits empty/offscreen changes', () => {
    const size = { width: 512, height: 512 };
    expect(dirtyRegion(new Map(), defaultCamera(), size, size)).toBeUndefined();
    expect(dirtyRegion(new Map([['100,100', undefined]]), defaultCamera(), size, size)).toBeUndefined();
    expect(dirtyRegion(new Map([['0,0', undefined]]), defaultCamera(), size, size)).toEqual({ x: 254, y: 254, width: 258, height: 258 });
  });

  it('covers all transformed tile corners at fractional zoom, rotation, mirror and DPR', () => {
    const camera = { ...defaultCamera(), zoom: 0.23, angle: 0.7, mirrored: true };
    const size = { width: 512, height: 512 },
      pixels = { width: 1024, height: 1024 };
    const region = dirtyRegion(new Map([['-1,0', undefined]]), camera, size, pixels)!;
    for (const x of [-256, 0])
      for (const y of [0, 256]) {
        const point = worldToScreen({ x, y }, camera, size);
        expect(region.x).toBeLessThanOrEqual(point.x * 2 - 2);
        expect(region.y).toBeLessThanOrEqual(point.y * 2 - 2);
        expect(region.x + region.width).toBeGreaterThanOrEqual(point.x * 2 + 2);
        expect(region.y + region.height).toBeGreaterThanOrEqual(point.y * 2 + 2);
      }
  });
});

it('includes the linear filtering fringe at high magnification and fractional DPR', () => {
  const size = { width: 200, height: 200 };
  const pixels = { width: 300, height: 300 };
  const camera = { ...defaultCamera(), x: -8, y: 32, zoom: 16 };
  const writes = new Map([['-1,0', { x: 248, y: 32, width: 1, height: 1 }]]);
  expect(dirtyRegion(writes, camera, size, pixels)).toEqual({ x: 136, y: 136, width: 52, height: 52 });
});

it('rounds a small write to its coarser mip footprint without spilling beyond the tile', () => {
  const size = { width: 512, height: 512 };
  const camera = { ...defaultCamera(), zoom: 0.2 };
  const writes = new Map([['0,0', { x: 255, y: 0, width: 1, height: 1 }]]);
  expect(dirtyRegion(writes, camera, size, size)).toEqual({ x: 302, y: 254, width: 8, height: 7 });
});
