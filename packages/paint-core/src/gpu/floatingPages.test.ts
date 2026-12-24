import { expect, it, vi } from 'vitest';
import { TILE_BYTES, packTile } from '../tilePixels';
import { PAGE_SIDE } from '../virtualPages';
import { createFloatingPages } from './floatingPages';
import type { FloatingPixels } from './floatingPixels';

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;
const clip = { minX: 30, minY: 30, maxX: 180, maxY: 180 };

it('loads only occupied visible pages, sharing them between passes and reusing them across moves', async () => {
  const far = 2 ** 22;
  const source = layer([0, far]);
  const pages = createFloatingPages(source, 256);
  const upload = vi.fn();
  expect(pages.capacity).toBe(4);
  const initial = await pages.prepare(source, clip, 1, upload);
  expect(initial.cut).toEqual(initial.draw);
  expect(upload).toHaveBeenCalledTimes(1);

  const moved: FloatingPixels = { ...source, matrix: [1, 0, -far * 256, 0, 1, 0, 0, 0, 1] };
  const plan = await pages.prepare(moved, clip, 1, upload);
  expect(plan.cut).toMatchObject([{ level: 0, x: 0 }]);
  expect(plan.draw).toMatchObject([{ level: 0, x: far }]);
  expect(plan.slots.get(plan.draw[0]!)).not.toBe(plan.slots.get(plan.cut[0]!));
  await pages.prepare(source, clip, 1, upload);
  expect(upload).toHaveBeenCalledTimes(2);
  pages.destroy();
});

it('coarsens a dense view without dropping pages, then restores detail for the visible part', async () => {
  const source = layer(Array.from({ length: 16 }, (_, i) => i));
  const pages = createFloatingPages(source, 8);
  const upload = vi.fn();
  const overview = await pages.prepare(source, { ...clip, maxX: 4096 }, 1, upload);
  expect(overview.draw.map(({ x, level }) => [x, level])).toEqual([
    [0, 2],
    [1, 2],
    [2, 2],
    [3, 2]
  ]);
  const detail = await pages.prepare(source, clip, 1, upload);
  expect(detail.draw).toMatchObject([{ level: 0, x: 0 }]);
  const reduced = await pages.prepare(source, clip, 0.5, upload);
  expect(reduced.draw).toMatchObject([{ level: 1, x: 0 }]);
  pages.destroy();
});

it('filters small marks at the camera resolution and keeps pixel-art sampling sharp', async () => {
  const source = layer([0]);
  const pages = createFloatingPages(source, 256);
  const reduced = await pages.prepare(source, clip, 0.125, vi.fn());
  expect(reduced.draw).toMatchObject([{ level: 3 }]);
  const sharp = await pages.prepare({ ...source, interpolation: 'pixels' }, clip, 0.125, vi.fn());
  expect(sharp.draw).toMatchObject([{ level: 0 }]);
  pages.destroy();
});

it('includes curved pages reaching into the clip even if their original corners are outside', async () => {
  const source = layer([0, 1, 2, 3]);
  const pages = createFloatingPages(source, 256);
  const warp = Array.from({ length: 16 }, (_, i) => [
    (1024 * (i % 4)) / 3,
    (256 * Math.floor(i / 4)) / 3 + (i % 4 === 1 ? 800 : 0)
  ]).flat();
  const plan = await pages.prepare({ ...source, warp }, { minX: 340, minY: 400, maxX: 360, maxY: 420 }, 1, vi.fn());
  expect(plan.cut).toHaveLength(0);
  expect(plan.draw).toMatchObject([{ level: 0, x: 1 }]);
  pages.destroy();
});

it('filters across a negative tile boundary for contiguous inputs', async () => {
  const source: FloatingPixels = {
    layerId: 'lift',
    bounds: { left: -1, top: 0, right: 1, bottom: 1 },
    matrix: identity,
    interpolation: 'smooth',
    pixels: new Uint8Array([100, 100, 100, 255, 200, 200, 200, 255])
  };
  const pages = createFloatingPages(source, 256);
  const images = new Map<number, Uint8Array>();
  const plan = await pages.prepare(source, { ...clip, minX: -10, minY: -10 }, 1, (id, pixels) =>
    images.set(id, pixels)
  );
  expect(plan.draw).toHaveLength(2);
  for (const page of plan.draw) {
    const at = (PAGE_SIDE + (page.x === -1 ? 256 : 0)) * 4;
    expect(images.get(plan.slots.get(page)!)!.slice(at, at + 8)).toEqual(source.pixels);
  }
  pages.destroy();
});

function layer(columns: number[]): FloatingPixels {
  const tile = new Uint8Array(TILE_BYTES);
  tile.fill(255, 0, 2048);
  const packed = packTile(tile);
  return {
    layerId: 'lift',
    bounds: { left: 0, top: 0, right: (Math.max(...columns) + 1) * 256, bottom: 256 },
    matrix: identity,
    interpolation: 'smooth',
    tiles: new Map(columns.map((x) => [`${x},0`, packed]))
  };
}
