import { expect, it } from 'vitest';
import {
  clampToPolygon,
  contains,
  editableMask,
  fromDisk,
  harmonyColors,
  insertMaskCorner,
  maskPolygon,
  maxMaskCorners,
  moveMaskCorner,
  removeMaskCorner,
  toDisk
} from './wheelGeometry';

it('maps hue clockwise from the top of the disk', () => {
  expect(toDisk({ s: 1, h: 0 }).y).toBeCloseTo(-1);
  expect(toDisk({ s: 1, h: 90 }).x).toBeCloseTo(1);
  expect(fromDisk({ x: 0, y: 0.5 })).toEqual({ s: 0.5, h: 180 });
  expect(fromDisk({ x: 3, y: 0 }).s).toBe(1);
});

it('derives harmonies and keeps picks inside a rotated gamut mask', () => {
  expect(harmonyColors({ l: 0.5, s: 0.5, h: 300 }, 'triad').map(({ h }) => h)).toEqual([60, 180]);

  const triangle = maskPolygon('triangle', 60);
  // Turned by 60°, the triangle's corner points down, away from the top of the wheel.
  expect(contains(triangle, toDisk({ s: 0.9, h: 180 }))).toBe(true);
  expect(contains(triangle, toDisk({ s: 0.9, h: 0 }))).toBe(false);
  const clamped = clampToPolygon(toDisk({ s: 0.9, h: 0 }), triangle);
  expect(contains(triangle, { x: clamped.x * 0.999, y: clamped.y * 0.999 })).toBe(true);
  expect(clampToPolygon({ x: 0.3, y: 0.2 }, [])).toEqual({ x: 0.3, y: 0.2 });
});

it('turns a dragged mask corner into a custom mask kept inside the disk', () => {
  const shown = maskPolygon('triangle', 90);
  const moved = moveMaskCorner(shown, 1, { x: 3, y: 4 });
  expect(moved[1]).toEqual({ x: 0.6, y: 0.8 });
  expect(moved[0]).toEqual(shown[0]);
  // A custom mask at angle 0 shows the moved shape as it is; turned, it turns.
  expect(maskPolygon('custom', 0, moved)).toEqual(moved);
  expect(maskPolygon('custom', 180, moved)[1]!.x).toBeCloseTo(-0.6);
  expect(editableMask('square', [])).toBe(true);
  expect(editableMask('atmosphere', [])).toBe(false);
  expect(editableMask('custom', [])).toBe(false);
});

it('adds corners between two others, up to a limit, and removes them down to a triangle', () => {
  const square = maskPolygon('square', 0);
  const added = insertMaskCorner(square, 3, { x: 0, y: -2 });
  expect(added).toHaveLength(5);
  expect(added[4]).toEqual({ x: 0, y: -1 });
  expect(added.slice(0, 4)).toEqual(square);
  expect(insertMaskCorner(added, 0, { x: 0.1, y: 0.1 })[1]).toEqual({ x: 0.1, y: 0.1 });
  const full = Array.from({ length: maxMaskCorners }, (_, index) => ({ x: index / 100, y: 0 }));
  expect(insertMaskCorner(full, 2, { x: 0, y: 0 })).toEqual(full);

  expect(removeMaskCorner(added, 4)).toEqual(square);
  const triangle = maskPolygon('triangle', 0);
  expect(removeMaskCorner(triangle, 0)).toEqual(triangle);
});
