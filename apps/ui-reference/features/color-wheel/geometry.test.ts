import { describe, expect, it } from 'vitest';
import { hsvToHex, reconcileHsv } from './hsv';
import { hitWheel, pointFromSv, svFromPoint, triangleCorners } from './triangleGeometry';
import {
  clampToPolygon,
  contains,
  fromDisk,
  insertMaskCorner,
  maxMaskCorners,
  moveMaskCorner,
  removeMaskCorner,
  toDisk
} from './wheelGeometry';

const square = [
  { x: -0.5, y: -0.5 },
  { x: 0.5, y: -0.5 },
  { x: 0.5, y: 0.5 },
  { x: -0.5, y: 0.5 }
];

describe('ring and rotating triangle', () => {
  it('round trips saturation/value across hue rotations', () => {
    for (const hue of [0, 37, 120, 270, 359]) {
      for (const s of [0, 0.3, 1]) {
        for (const v of [0.1, 0.5, 1]) {
          const result = svFromPoint(pointFromSv(s, v, hue, 84), hue, 84);
          expect(result.s).toBeCloseTo(s);
          expect(result.v).toBeCloseTo(v);
        }
      }
    }
  });
  it('projects outside picks to the nearest triangle corner', () => {
    const corner = triangleCorners(90, 84).hue;
    expect(svFromPoint({ x: corner.x * 3, y: corner.y * 3 }, 90, 84)).toEqual({ s: 1, v: 1 });
  });
  it('distinguishes ring, triangle, gap and outside', () => {
    expect(hitWheel({ x: 0, y: -99 }, 0)).toBe('ring');
    expect(hitWheel({ x: 0, y: 0 }, 0)).toBe('triangle');
    expect(hitWheel({ x: 80, y: 0 }, 0)).toBeUndefined();
    expect(hitWheel({ x: 0, y: -115 }, 0)).toBeUndefined();
  });
  it('keeps exact hue through grey, and saturation through black', () => {
    const previous = { h: 217.25, s: 0, v: 0.501 };
    expect(reconcileHsv(hsvToHex(previous), previous)).toBe(previous);
    expect(reconcileHsv('#777777', previous).h).toBe(previous.h);
    expect(reconcileHsv('#000000', { ...previous, s: 0.76 }).s).toBe(0.76);
  });
});

describe('polygon mask', () => {
  it('keeps inside picks and projects outside picks onto the nearest segment', () => {
    expect(clampToPolygon({ x: 0.1, y: 0.2 }, square)).toEqual({ x: 0.1, y: 0.2 });
    const nearest = clampToPolygon({ x: 0.9, y: 0.2 }, square);
    expect(nearest.x).toBeCloseTo(0.5);
    expect(nearest.y).toBeCloseTo(0.2);
    expect(clampToPolygon({ x: 2, y: 2 }, square)).toEqual({ x: 0.5, y: 0.5 });
    expect(clampToPolygon({ x: 0.9, y: 0.2 }, [])).toEqual({ x: 0.9, y: 0.2 });
  });
  it('handles concave masks and coincident corners without NaN', () => {
    const concave = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0.2, y: 0.2 },
      { x: 0, y: 1 }
    ];
    expect(contains(concave, { x: 0.6, y: 0.6 })).toBe(false);
    const clamped = clampToPolygon({ x: 2, y: 0 }, [square[0]!, ...square]);
    expect(clamped).toEqual({ x: 0.5, y: 0 });
  });
  it('edits immutably, bounds corners to the disk, and limits corner count', () => {
    const moved = moveMaskCorner(square, 0, { x: 3, y: 4 });
    expect(moved[0]).toEqual({ x: 0.6, y: 0.8 });
    expect(square[0]).toEqual({ x: -0.5, y: -0.5 });
    const added = insertMaskCorner(square, 0, { x: 0, y: -0.9 });
    expect(added[1]).toEqual({ x: 0, y: -0.9 });
    expect(removeMaskCorner(added, 1)).toEqual(square);
    expect(removeMaskCorner(square.slice(0, 3), 0)).toHaveLength(3);
    expect(
      insertMaskCorner(
        Array.from({ length: maxMaskCorners }, () => ({ x: 0, y: 0 })),
        0,
        { x: 1, y: 0 }
      )
    ).toHaveLength(maxMaskCorners);
  });
  it('round trips clockwise disk hue and bounds overshoot saturation', () => {
    for (const h of [0, 90, 180, 270, 359]) {
      expect(fromDisk(toDisk({ h, s: 0.65 })).h).toBeCloseTo(h);
      expect(fromDisk(toDisk({ h, s: 0.65 })).s).toBeCloseTo(0.65);
    }
    expect(fromDisk({ x: 0, y: -8 }).s).toBe(1);
  });
});
